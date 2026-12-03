/**
 * Windows Credential Manager-backed CredentialBroker (Desktop host).
 *
 * Uses PowerShell + advapi32 CredWriteW/CredReadW/CredDeleteW/CredFree with an
 * injectable runner so unit tests never touch the real Credential Manager.
 * Secrets never appear in argv, logs, or error messages.
 *
 * Security rules:
 * - One generic credential per ref (target = namespace + hex(ref)).
 * - Fixed username slot under the nolo namespace (isolation is via target).
 * - All ops: static secret-free PowerShell script; op/target/secret via stdin JSON.
 * - get miss (normalized ERROR_NOT_FOUND) → null; delete missing is idempotent.
 * - Hard failures throw only `credential_broker_{op}_failed` (no ref/secret/stderr).
 */

import { spawn } from "node:child_process";

import { asTrimmedString } from "core/trimmedString";
import {
  assertCredentialRef,
  type CredentialBroker,
  type CredentialRef,
} from "./credentialBroker";

/** Stable target prefix for Desktop API-key Credential Manager items. */
export const WINDOWS_CREDENTIAL_TARGET_PREFIX = "nolo.credentials.keys";

/** Fixed username attribute; isolation is via `target`, not username. */
export const WINDOWS_CREDENTIAL_USERNAME = "api-key";

/** Win32 ERROR_NOT_FOUND — CredReadW/CredDeleteW when target is missing. */
export const WIN_ERROR_NOT_FOUND = 1168;

/** Process exit code for a missing credential, safe across 8-bit exit statuses. */
export const WIN_CREDENTIAL_NOT_FOUND_EXIT = 44;

const isNotFoundExit = (code: number) =>
  code === WIN_CREDENTIAL_NOT_FOUND_EXIT || code === WIN_ERROR_NOT_FOUND;

/**
 * Static PowerShell script (no secrets). Reads one JSON object from stdin:
 * `{ "op": "get"|"put"|"delete"|"has", "target": string, "secret"?: string }`.
 * get success stdout is machine JSON: `{"secret":"..."}` only.
 */
export const WINDOWS_CREDENTIAL_MANAGER_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  # Use redirected streams without changing console code pages (no console required).
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8NoBom)
  $raw = $reader.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($raw)) { exit 1 }
  $req = $raw | ConvertFrom-Json
  $op = [string]$req.op
  $target = [string]$req.target
  if ([string]::IsNullOrWhiteSpace($op) -or [string]::IsNullOrWhiteSpace($target)) { exit 1 }

  Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class NoloCredNative {
  public const int CRED_TYPE_GENERIC = 1;
  public const int CRED_PERSIST_LOCAL_MACHINE = 2;
  public const int ERROR_NOT_FOUND = 1168;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags;
    public int Type;
    public string TargetName;
    public string Comment;
    public long LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist;
    public int AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern bool CredWriteW(ref CREDENTIAL userCredential, uint flags);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern bool CredReadW(string target, int type, int reservedFlag, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
  private static extern bool CredDeleteW(string target, int type, int flags);

  [DllImport("advapi32.dll", ExactSpelling = true)]
  private static extern void CredFree(IntPtr buffer);

  // Normalize before the error crosses a process boundary that may retain only 8 bits.
  private static int MapWin32Exit(int error) {
    return error == 0 ? 0 : (error == ERROR_NOT_FOUND ? ${WIN_CREDENTIAL_NOT_FOUND_EXIT} : 1);
  }

  // Capture last error before cleanup or returning through PowerShell's interpreter.
  public static int Read(string target, out string secret) {
    secret = string.Empty;
    IntPtr ptr;
    bool ok = CredReadW(target, CRED_TYPE_GENERIC, 0, out ptr);
    if (!ok) return MapWin32Exit(Marshal.GetLastWin32Error());
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      if (cred.CredentialBlobSize > 0 && cred.CredentialBlob != IntPtr.Zero) {
        byte[] bytes = new byte[cred.CredentialBlobSize];
        Marshal.Copy(cred.CredentialBlob, bytes, 0, bytes.Length);
        secret = Encoding.UTF8.GetString(bytes);
      }
      return MapWin32Exit(0);
    } finally {
      CredFree(ptr);
    }
  }

  public static int Has(string target) {
    IntPtr ptr;
    bool ok = CredReadW(target, CRED_TYPE_GENERIC, 0, out ptr);
    if (!ok) return MapWin32Exit(Marshal.GetLastWin32Error());
    try {
      return MapWin32Exit(0);
    } finally {
      CredFree(ptr);
    }
  }

  public static int Write(string target, string userName, byte[] blob) {
    CREDENTIAL cred = new CREDENTIAL {
      Type = CRED_TYPE_GENERIC,
      TargetName = target,
      UserName = userName,
      Persist = CRED_PERSIST_LOCAL_MACHINE,
      CredentialBlobSize = blob.Length,
      CredentialBlob = Marshal.AllocHGlobal(blob.Length)
    };
    try {
      Marshal.Copy(blob, 0, cred.CredentialBlob, blob.Length);
      return MapWin32Exit(CredWriteW(ref cred, 0) ? 0 : Marshal.GetLastWin32Error());
    } finally {
      Marshal.FreeHGlobal(cred.CredentialBlob);
    }
  }

  public static int Delete(string target) {
    return MapWin32Exit(CredDeleteW(target, CRED_TYPE_GENERIC, 0) ? 0 : Marshal.GetLastWin32Error());
  }
}
"@

  if ($op -eq 'get') {
    $secret = ''
    $code = [NoloCredNative]::Read($target, [ref]$secret)
    if ($code -ne 0) { exit $code }
    $payload = @{ secret = $secret } | ConvertTo-Json -Compress
    $outBytes = $utf8NoBom.GetBytes($payload)
    $stdout = [Console]::OpenStandardOutput()
    $stdout.Write($outBytes, 0, $outBytes.Length)
    $stdout.Flush()
    exit 0
  }

  if ($op -eq 'has') {
    exit ([NoloCredNative]::Has($target))
  }

  if ($op -eq 'put') {
    $secret = [string]$req.secret
    if ([string]::IsNullOrEmpty($secret)) { exit 1 }
    $blob = [Text.Encoding]::UTF8.GetBytes($secret)
    exit ([NoloCredNative]::Write($target, '${WINDOWS_CREDENTIAL_USERNAME}', $blob))
  }

  if ($op -eq 'delete') {
    exit ([NoloCredNative]::Delete($target))
  }

  exit 1
} catch {
  exit 1
}
`.trim();

export type WindowsCredentialRunnerResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

/**
 * Injectable Windows credential process runner.
 * Callers must never put secrets or refs into `args`; use `stdin` JSON only.
 */
export type WindowsCredentialRunner = (input: {
  args: string[];
  stdin?: string;
}) => Promise<WindowsCredentialRunnerResult>;

export type CreateWindowsCredentialManagerBrokerOptions = {
  /** Override PowerShell invocation (tests). Defaults to powershell.exe / pwsh. */
  runner?: WindowsCredentialRunner;
  /** Override shell binary path (production diagnostics only). */
  shellBin?: string;
  /** Override target prefix (tests only). */
  targetPrefix?: string;
};

function safeCredentialRef(ref: CredentialRef): string {
  try {
    return assertCredentialRef(ref);
  } catch {
    throw new Error("invalid_ref");
  }
}

/**
 * Map a credential ref to a single Credential Manager `TargetName`.
 * Hex-encodes the full ref so sanitization cannot collide (`a:b` ≠ `a_b`).
 */
export function credentialRefToWindowsCredentialTarget(
  ref: CredentialRef,
  targetPrefix: string = WINDOWS_CREDENTIAL_TARGET_PREFIX,
): string {
  const safe = safeCredentialRef(ref);
  const hex = Buffer.from(safe, "utf8").toString("hex");
  if (!hex) {
    throw new Error("invalid_ref");
  }
  return `${targetPrefix}.${hex}`;
}

function rethrowBrokerError(op: string, _error?: unknown): never {
  throw new Error(`credential_broker_${op}_failed`);
}

/** Build static PowerShell argv (no op/target/secret/ref). */
export function buildWindowsCredentialPowerShellArgs(
  script: string = WINDOWS_CREDENTIAL_MANAGER_SCRIPT,
): string[] {
  // -EncodedCommand expects UTF-16LE base64; keeps quoting safe and secret-free.
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    encoded,
  ];
}

function requestStdin(payload: {
  op: "get" | "put" | "delete" | "has";
  target: string;
  secret?: string;
}): string {
  // Single JSON object; secret only for put. Never place secret/ref on argv.
  return JSON.stringify(payload);
}

/**
 * Parse get stdout: machine JSON only, shape `{ "secret": string }`.
 * Never concatenates raw stderr into errors or return values.
 */
function parseGetSecretFromStdout(stdout: string): string {
  const trimmed = asTrimmedString(stdout);
  if (!trimmed) {
    rethrowBrokerError("get");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    rethrowBrokerError("get");
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof (parsed as { secret?: unknown }).secret !== "string"
  ) {
    rethrowBrokerError("get");
  }
  return (parsed as { secret: string }).secret;
}

// A timed-out command may have already written a credential. Do not retry it
// with another shell as we would a startup failure.
const SHELL_TIMEOUT = Symbol("shell timeout");
type ShellResult = WindowsCredentialRunnerResult | typeof SHELL_TIMEOUT;

function spawnShell(
  bin: string,
  args: string[],
  stdin: string | undefined,
  timeoutMs: number,
): Promise<ShellResult> {
  return new Promise<ShellResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: ShellResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      finish({ exitCode: -1, stdout: "", stderr: "" });
      return;
    }

    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The child may have already exited.
      } finally {
        finish(SHELL_TIMEOUT);
      }
    }, timeoutMs);

    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", () => {
      finish({ exitCode: -1, stdout: "", stderr: "" });
    });
    child.on("close", (code) => {
      finish({
        exitCode: typeof code === "number" ? code : -1,
        stdout,
        stderr,
      });
    });

    // The process can exit before consuming the pipe (EPIPE).
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin);
  });
}

/**
 * Default runner: spawn powershell.exe (fallback pwsh) without echoing secrets.
 */
export function createDefaultWindowsCredentialRunner(
  shellBin?: string,
  timeoutMs = 15_000,
): WindowsCredentialRunner {
  let resolvedBin: string | null = shellBin ?? null;

  return async function defaultWindowsCredentialRunner(input) {
    // Prefer Windows PowerShell, then PowerShell Core if the first is unavailable.
    const bins = resolvedBin ? [resolvedBin] : ["powershell.exe", "pwsh"];
    let result: WindowsCredentialRunnerResult = { exitCode: -1, stdout: "", stderr: "" };
    for (const bin of bins) {
      const attempt = await spawnShell(bin, input.args, input.stdin, timeoutMs);
      if (attempt === SHELL_TIMEOUT) {
        return { exitCode: -1, stdout: "", stderr: "" };
      }
      result = attempt;
      if (result.exitCode !== -1) {
        resolvedBin = bin;
        break;
      }
    }
    return result;
  };
}

/**
 * Windows Credential Manager CredentialBroker via PowerShell + advapi32.
 * Interface matches CredentialBroker / createFileCredentialBroker.
 */
export function createWindowsCredentialManagerBroker(
  options: CreateWindowsCredentialManagerBrokerOptions = {},
): CredentialBroker {
  const runner =
    options.runner ?? createDefaultWindowsCredentialRunner(options.shellBin);
  const targetPrefix =
    options.targetPrefix ?? WINDOWS_CREDENTIAL_TARGET_PREFIX;

  const targetFor = (ref: CredentialRef): string =>
    credentialRefToWindowsCredentialTarget(ref, targetPrefix);

  const staticArgs = buildWindowsCredentialPowerShellArgs();

  return {
    async get(ref) {
      const safeRef = safeCredentialRef(ref);
      const target = targetFor(safeRef);
      let result: WindowsCredentialRunnerResult;
      try {
        result = await runner({
          args: staticArgs,
          stdin: requestStdin({ op: "get", target }),
        });
      } catch (error) {
        rethrowBrokerError("get", error);
      }
      if (isNotFoundExit(result.exitCode)) {
        return null;
      }
      if (result.exitCode !== 0) {
        rethrowBrokerError("get");
      }
      const secret = parseGetSecretFromStdout(result.stdout);
      return secret.length > 0 ? secret : null;
    },

    async put(ref, secret) {
      const safeRef = safeCredentialRef(ref);
      const value = asTrimmedString(secret);
      if (!value) {
        throw new Error("Cannot store an empty credential secret.");
      }
      const target = targetFor(safeRef);
      let result: WindowsCredentialRunnerResult;
      try {
        result = await runner({
          args: staticArgs,
          stdin: requestStdin({ op: "put", target, secret: value }),
        });
      } catch (error) {
        rethrowBrokerError("put", error);
      }
      if (result.exitCode !== 0) {
        rethrowBrokerError("put");
      }
    },

    async delete(ref) {
      const safeRef = safeCredentialRef(ref);
      const target = targetFor(safeRef);
      let result: WindowsCredentialRunnerResult;
      try {
        result = await runner({
          args: staticArgs,
          stdin: requestStdin({ op: "delete", target }),
        });
      } catch (error) {
        rethrowBrokerError("delete", error);
      }
      // Missing target is idempotent success.
      if (result.exitCode === 0 || isNotFoundExit(result.exitCode)) return;
      rethrowBrokerError("delete");
    },

    async has(ref) {
      const safeRef = safeCredentialRef(ref);
      const target = targetFor(safeRef);
      let result: WindowsCredentialRunnerResult;
      try {
        result = await runner({
          args: staticArgs,
          stdin: requestStdin({ op: "has", target }),
        });
      } catch (error) {
        rethrowBrokerError("has", error);
      }
      if (isNotFoundExit(result.exitCode)) {
        return false;
      }
      if (result.exitCode !== 0) {
        rethrowBrokerError("has");
      }
      return true;
    },
  };
}
