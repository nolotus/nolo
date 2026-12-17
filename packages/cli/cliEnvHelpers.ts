import { getHostRuntimeExecutable } from "./agentRunProtocol";
import { parseAuthTokenUserId } from "core/authToken";
import { asOptionalTrimmedString } from "core/optionalString";
import { normalizeServerOrigin } from "core/serverOrigin";
import { DEFAULT_NOLO_SERVER_URL } from "./defaultServer";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readCliOptionOptional } from "./cliParseArgs";

export type EnvLike = Record<string, string | undefined>;

export function resolveServerUrlFromEnv(env: EnvLike) {
  return normalizeServerOrigin(
    env.NOLO_SERVER || env.BASE_URL || DEFAULT_NOLO_SERVER_URL,
  );
}

type ResolverInput = string[] | EnvLike;

function isCliArgs(value: ResolverInput): value is string[] {
  return Array.isArray(value);
}

function readExplicitServerOption(args: string[]) {
  return readOption(args, "--server-url") || readOption(args, "--server");
}

function pickSingleServerCandidate(values: Array<string | null | undefined>): string[] {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      const normalized = normalizeServerOrigin(value);
      if (normalized) return [normalized];
    }
  }
  return [normalizeServerOrigin(DEFAULT_NOLO_SERVER_URL)];
}

export function resolveServerUrl(env: EnvLike): string;
export function resolveServerUrl(args: string[], env: EnvLike): string;
export function resolveServerUrl(input: ResolverInput, env?: EnvLike) {
  if (isCliArgs(input)) {
    const explicit = readExplicitServerOption(input);
    return normalizeServerOrigin(explicit) || resolveServerUrlFromEnv(env ?? {});
  }
  return resolveServerUrlFromEnv(input);
}

export function resolveServerCandidates(env: EnvLike, preferred?: string | null): string[];
export function resolveServerCandidates(
  args: string[],
  env: EnvLike,
  preferred?: string | null,
): string[];
export function resolveServerCandidates(
  input: ResolverInput,
  envOrPreferred?: EnvLike | string | null,
  preferred?: string | null,
) {
  if (isCliArgs(input)) {
    const env = (envOrPreferred ?? {}) as EnvLike;
    const explicitServer = readExplicitServerOption(input);
    return pickSingleServerCandidate([
      explicitServer,
      preferred?.trim(),
      env.NOLO_SERVER,
      env.BASE_URL,
      env.NOLO_SERVER_URL,
      DEFAULT_NOLO_SERVER_URL,
    ]);
  }

  const env = input;
  return pickSingleServerCandidate([
    asOptionalTrimmedString(envOrPreferred),
    env.NOLO_SERVER,
    env.BASE_URL,
    env.NOLO_SERVER_URL,
    DEFAULT_NOLO_SERVER_URL,
  ]);
}

function resolveDeleteServerCandidatesFromEnv(
  env: EnvLike,
  ...preferredValues: Array<string | null | undefined>
) {
  return pickSingleServerCandidate([
    ...preferredValues,
    env.NOLO_SERVER,
    env.BASE_URL,
    env.NOLO_SERVER_URL,
    env.READ_DIALOG_BASE,
    DEFAULT_NOLO_SERVER_URL,
  ]);
}

export function resolveDeleteServerCandidates(env: EnvLike, preferred?: string | null): string[];
export function resolveDeleteServerCandidates(
  args: string[],
  env: EnvLike,
  preferred?: string | null,
): string[];
export function resolveDeleteServerCandidates(
  input: ResolverInput,
  envOrPreferred?: EnvLike | string | null,
  preferred?: string | null,
) {
  if (isCliArgs(input)) {
    const env = (envOrPreferred ?? {}) as EnvLike;
    const explicitServer = readExplicitServerOption(input);
    return resolveDeleteServerCandidatesFromEnv(env, explicitServer, preferred?.trim());
  }
  const env = input;
  return resolveDeleteServerCandidatesFromEnv(
    env,
    asOptionalTrimmedString(envOrPreferred),
  );
}

export function resolveAuthTokenFromEnv(env: EnvLike, extraEnvKeys: string[] = []) {
  // Default env key list mirrors resolvePlatformAuthToken so a machine key
  // (NOLO_MACHINE_API_KEY) counts as a valid bearer here too. Callers can
  // still extend via extraEnvKeys for niche keys (e.g. BENCHMARK_AUTH_TOKEN).
  for (const key of ["AUTH_TOKEN", "AUTH", "NOLO_MACHINE_API_KEY", ...extraEnvKeys]) {
    const value = env[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

export function resolveAuthToken(env: EnvLike, extraEnvKeys?: string[]): string;
export function resolveAuthToken(args: string[], env: EnvLike, extraEnvKeys?: string[]): string;
export function resolveAuthToken(
  input: ResolverInput,
  envOrExtraEnvKeys?: EnvLike | string[],
  extraEnvKeys: string[] = [],
) {
  if (isCliArgs(input)) {
    const env = (envOrExtraEnvKeys ?? {}) as EnvLike;
    return (
      readOption(input, "--token") ||
      readOption(input, "--machine-key") ||
      resolveAuthTokenFromEnv(env, extraEnvKeys)
    );
  }
  return resolveAuthTokenFromEnv(input, (envOrExtraEnvKeys as string[] | undefined) ?? []);
}

export function parseUserIdFromAuthToken(token: string) {
  return parseAuthTokenUserId(token);
}

export function requireTokenUser(args: string[], env: EnvLike, dryRun: boolean) {
  const authToken = resolveAuthToken(args, env);
  const userId = parseUserIdFromAuthToken(authToken) || env.USER_ID || "";
  if (!authToken && !dryRun) {
    throw new Error("doc command requires an auth token. Pass --token or set AUTH_TOKEN.");
  }
  if (!userId && !dryRun) {
    throw new Error("auth token does not contain userId. Pass a user-scoped token.");
  }
  return {
    authToken,
    userId: userId || "dry-run",
  };
}

export function readOption(args: string[], flag: string) {
  return readCliOptionOptional(args, flag);
}

/**
 * Detect whether we are running inside a Bun `--compile` standalone binary.
 *
 * In compiled mode `import.meta.url` resolves to a virtual `/$bunfs/root/...`
 * path, while `process.execPath` points at the real binary on disk. Source runs
 * under `bun` have a real `import.meta.url` ending in `.ts`.
 */
export function isBunfsModuleUrl(url: string): boolean {
  return (
    url.startsWith("file:///$bunfs/root/") ||
    url.startsWith("/$bunfs/root/") ||
    /^file:\/\/\/[A-Za-z]:\/(?:~|%7E)BUN\/root\//i.test(url) ||
    /^[A-Za-z]:[\\/](?:~|%7E)BUN[\\/]root[\\/]/i.test(url)
  );
}

export function isCompiledBinary(): boolean {
  try {
    return isBunfsModuleUrl(import.meta.url);
  } catch {
    return false;
  }
}

/**
 * Detect whether we are running from a standalone pre-bundled JS package installed
 * alongside a pinned signed `bun.exe` (Windows cold-start fix).
 *
 * The bundle's sibling `package.json` carries `"noloBundleFormat": "bun-js"` (or
 * legacy `"bun-js-split"`). Unlike `isCompiledBinary()`, `import.meta.url` is a real
 * on-disk `.js` file, so child process spawning via `resolveCliEntrypointPath()`
 * naturally runs `bun.exe <dir>/index.js`.
 */
export function isStandaloneJsBundle(fromModuleUrl = import.meta.url): boolean {
  if (isCompiledBinary()) return false;
  try {
    const modulePath = fileURLToPath(fromModuleUrl);
    const dir = dirname(existsSync(modulePath) ? realpathSync(modulePath) : modulePath);
    const pkgPath = join(dir, "package.json");
    if (!existsSync(pkgPath)) return false;
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { noloBundleFormat?: unknown };
    return parsed.noloBundleFormat === "bun-js" || parsed.noloBundleFormat === "bun-js-split";
  } catch {
    return false;
  }
}

export function isStandaloneBundleInstall(fromModuleUrl = import.meta.url): boolean {
  return isCompiledBinary() || isStandaloneJsBundle(fromModuleUrl);
}

/**
 * Resolve the CLI entrypoint script that should be passed to child processes.
 *
 * - In a Bun `--compile` binary the executable itself is the entrypoint.
 * - In source/installed runs we derive the sibling `index.{ext}` from the
 *   current module's extension, so both repo development (.ts) and published
 *   npm packages (.js) spawn the correct script.
 */
export function resolveCliEntrypointPath(fromModuleUrl = import.meta.url): string {
  if (isCompiledBinary()) {
    return getHostRuntimeExecutable();
  }
  const modulePath = fileURLToPath(fromModuleUrl);
  const sourcePath = existsSync(modulePath) ? realpathSync(modulePath) : modulePath;
  const ext = extname(sourcePath) || ".ts";
  // Source helpers and published chunks both live beside the CLI entrypoint.
  return join(dirname(sourcePath), `index${ext}`);
}
