import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { clipMultilineText } from "core/clipMultilineText";
import { toErrorMessage } from "core/errorMessage";
import type { MachineRunPermissionPolicy } from "../ai/agent/machineRunPermissions";
import { readPipeText, spawnProcess } from "./processSpawn";

type EnvLike = Record<string, string | undefined>;

export type ConnectorRunArtifact = {
  cwd: string;
  exitStatus: "completed" | "failed";
  collectedAt: string;
  baseSha?: string | null;
  headSha?: string | null;
  changedFiles?: string[];
  statusShort?: string;
  diffStat?: string;
  patchPreview?: string;
  error?: string;
  artifactError?: string;
};

const MAX_PATCH_PREVIEW_CHARS = 24_000;

function normalizePath(value: string) {
  return resolve(value.trim());
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function resolveConnectorRunCwd(args: {
  env?: EnvLike;
  policy: MachineRunPermissionPolicy;
  fallbackCwd?: string;
  cwd?: () => string;
  homedir?: () => string;
  isDirectory?: (dirPath: string) => boolean;
}) {
  const checkDir = args.isDirectory ?? isExistingDirectory;
  // NOLO_CONNECTOR_WORKDIR is the host-configured boundary; fail closed if set and missing.
  const hostConfigured = typeof args.env?.NOLO_CONNECTOR_WORKDIR === "string"
    ? args.env.NOLO_CONNECTOR_WORKDIR.trim()
    : "";
  if (hostConfigured) {
    const cwd = normalizePath(hostConfigured);
    if (!checkDir(cwd)) {
      throw new Error(`Connector run cwd does not exist: ${cwd}`);
    }
    return cwd;
  }

  const rawCandidates: Array<string | undefined> = [
    args.env?.NOLO_AGENT_WORKDIR,
    ...(args.policy.writableRoots ?? []),
    args.fallbackCwd,
  ];
  try {
    rawCandidates.push((args.cwd ?? process.cwd)());
  } catch {
    // ignore inaccessible process cwd
  }
  rawCandidates.push(args.env?.HOME, args.env?.USERPROFILE);
  try {
    rawCandidates.push((args.homedir ?? homedir)());
  } catch {
    // ignore homedir lookup errors
  }

  const tried: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) continue;
    let candidate: string;
    try {
      candidate = normalizePath(trimmed);
    } catch {
      continue;
    }
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    tried.push(candidate);
    if (checkDir(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Connector run cwd does not exist: ${tried.join(", ") || "(none)"}`);
}

/** runGit 探针的安全上限：超时即 kill 子进程并按「无数据」降级（collect 侧 catch 兜 artifactError）。 */
const RUN_GIT_TIMEOUT_MS = 10_000;

async function runGit(
  args: string[],
  cwd: string,
  options: { trim?: boolean; workspaceOnly?: boolean } = {}
): Promise<string | null> {
  const proc = spawnProcess({
    cmd: options.workspaceOnly
      ? ["git", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=", ...args]
      : ["git", ...args],
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [stdout, , exitCode] = await Promise.all([
    readPipeText(proc.stdout),
    // git 在非仓库目录对 diff 系子命令会向 stderr 打印整段 usage（数十 KB）：
    // 不消费 stderr 会让 git 阻塞在写满的 stderr 管道上永不退出（bun:child_process），
    // proc.exited 随之永不 resolve——connector 收尾整体挂死（2026-09-16 实测）。
    readPipeText(proc.stderr),
    // 超时保险丝：该路径历史上出过「进程不退出」类挂死（见上）；超时 kill 后流关闭、
    // Promise.all 收敛，-1 与真实非零退出一样走「无数据」降级。
    new Promise<number>((resolve) => {
      const timer = setTimeout(() => {
        proc.kill();
        resolve(-1);
      }, RUN_GIT_TIMEOUT_MS);
      void proc.exited.then((code) => {
        clearTimeout(timer);
        resolve(code);
      });
    }),
  ]);
  if (exitCode !== 0) return null;
  return options.trim === false ? stdout.replace(/\r?\n$/, "") : stdout.trim();
}

export function parseStatusChangedFiles(statusShort: string | null): string[] {
  if (!statusShort) return [];
  return [...new Set(statusShort
    .split(/\r?\n/)
    .map((line) => {
      const porcelainMatch = line.match(/^.{2} (.+)$/);
      if (porcelainMatch?.[1]) return porcelainMatch[1].trim();
      const trimmedMatch = line.match(/^[MADRCU?!]{1,2}\s+(.+)$/);
      return trimmedMatch?.[1]?.trim() ?? "";
    })
    .map((line) => line.includes(" -> ") ? line.split(" -> ").at(-1) ?? line : line)
    .filter(Boolean))];
}

export async function readConnectorGitHead(cwd: string, options?: { workspaceOnly?: boolean }): Promise<string | null> {
  return runGit(["rev-parse", "HEAD"], cwd, options);
}

export async function collectConnectorRunArtifact(args: {
  cwd: string;
  baseSha?: string | null;
  exitStatus: "completed" | "failed";
  error?: string;
  workspaceOnly?: boolean;
}): Promise<ConnectorRunArtifact> {
  const collectedAt = new Date().toISOString();
  try {
    const scope = args.workspaceOnly ? ["--", "."] : [];
    const submoduleOptions = args.workspaceOnly ? ["--ignore-submodules=all"] : [];
    const untrackedOptions = args.workspaceOnly ? ["--untracked-files=all"] : [];
    const diffOptions = args.workspaceOnly ? ["--no-ext-diff", "--no-textconv", ...submoduleOptions] : [];
    const options = { workspaceOnly: args.workspaceOnly };
    const [headSha, statusShort, diffStat, patchText] = await Promise.all([
      readConnectorGitHead(args.cwd, options),
      runGit(["status", "--short", ...submoduleOptions, ...untrackedOptions, ...scope], args.cwd, { ...options, trim: false }),
      runGit(["diff", "--stat", ...diffOptions, ...scope], args.cwd, options),
      runGit(["diff", "--no-color", "--unified=3", ...diffOptions, ...scope], args.cwd, options),
    ]);
    const patchPreview = patchText
      ? clipMultilineText(patchText, MAX_PATCH_PREVIEW_CHARS) || undefined
      : undefined;
    return {
      cwd: args.cwd,
      exitStatus: args.exitStatus,
      collectedAt,
      baseSha: args.baseSha ?? null,
      headSha,
      changedFiles: parseStatusChangedFiles(statusShort),
      ...(statusShort ? { statusShort } : {}),
      ...(diffStat ? { diffStat } : {}),
      ...(patchPreview ? { patchPreview } : {}),
      ...(args.error ? { error: args.error } : {}),
    };
  } catch (error) {
    return {
      cwd: args.cwd,
      exitStatus: args.exitStatus,
      collectedAt,
      baseSha: args.baseSha ?? null,
      ...(args.error ? { error: args.error } : {}),
      artifactError: toErrorMessage(error),
    };
  }
}
