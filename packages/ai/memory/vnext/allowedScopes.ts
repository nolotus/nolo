/**
 * Deterministic runtime derivation & validation of `allowedScopes` for Memory vNext.
 *
 * Keeps `localRecall.ts` a pure hard filter while letting Web, CLI, Desktop, and
 * Machine Connector callers automatically supply `project:<slug>` and `machine:<slug>`
 * scopes from verified runtime context (workspace path, machine ID, or explicit
 * bounded project mentions in the user query).
 */

const MAX_ALLOWED_SCOPES = 20;
const MAX_SCOPE_LENGTH = 80;
const MIN_KNOWN_PROJECT_SLUG_LEN = 4;

const SCOPE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const EXPLICIT_SCOPE_MENTION_RE = /\b(project|machine):([a-z0-9][a-z0-9._-]{1,63})\b/gi;
const OWNER_REPO_MENTION_RE = /(?:^|[\s(`"'[{])([a-z0-9][a-z0-9-]{1,38})\/([a-z0-9][a-z0-9._-]{1,62}[a-z0-9])(?=$|[\s)`"',.:;!?\]}])/gi;

const GENERIC_DIR_NAMES = new Set([
  "tmp",
  "temp",
  "home",
  "users",
  "user",
  "root",
  "var",
  "opt",
  "etc",
  "workspace",
  "workspaces",
  "work",
  "projects",
  "project",
  "repos",
  "repo",
  "code",
  "src",
  "app",
  "apps",
  "packages",
  "desktop",
  "documents",
  "downloads",
  "public",
  "private",
]);

const IGNORED_REPO_PREFIXES = new Set([
  "http",
  "https",
  "api",
  "packages",
  "src",
  "docs",
  "scripts",
  "var",
  "tmp",
  "usr",
  "etc",
  "opt",
  "home",
  "users",
]);

export interface RuntimeAllowedMemoryScopesInput {
  explicitScopes?: readonly string[] | null;
  workspacePath?: string | null;
  machineId?: string | null;
  userInput?: string | null;
  knownScopes?: readonly string[] | null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeCandidateScope(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "global" || trimmed.length > MAX_SCOPE_LENGTH) {
    return null;
  }
  return trimmed;
}

function extractProjectSlugFromPath(workspacePath: string): string | null {
  const cleaned = workspacePath.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return null;
  const segments = cleaned.split(/[\\/]/).filter(Boolean);
  const base = segments[segments.length - 1]?.trim().toLowerCase() ?? "";
  if (!base || GENERIC_DIR_NAMES.has(base) || !SCOPE_SLUG_RE.test(base)) {
    return null;
  }
  return base;
}

function normalizeMachineSlug(machineId: string): string | null {
  const slug = machineId.trim().toLowerCase();
  if (!slug || slug.length > 64 || !SCOPE_SLUG_RE.test(slug)) {
    return null;
  }
  return slug;
}

function containsBoundedToken(text: string, token: string): boolean {
  const pattern = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(token)}(?![a-z0-9_-])`, "i");
  return pattern.test(text);
}

export function deriveRuntimeAllowedMemoryScopes(
  input: RuntimeAllowedMemoryScopesInput
): string[] {
  const scopes = new Set<string>();

  if (Array.isArray(input.explicitScopes)) {
    for (const raw of input.explicitScopes) {
      const normalized = normalizeCandidateScope(raw);
      if (normalized) scopes.add(normalized);
    }
  }

  if (typeof input.workspacePath === "string" && input.workspacePath.trim()) {
    const projectSlug = extractProjectSlugFromPath(input.workspacePath);
    if (projectSlug) scopes.add(`project:${projectSlug}`);
  }

  if (typeof input.machineId === "string" && input.machineId.trim()) {
    const machineSlug = normalizeMachineSlug(input.machineId);
    if (machineSlug) scopes.add(`machine:${machineSlug}`);
  }

  const userInput = typeof input.userInput === "string" ? input.userInput : "";
  if (userInput.trim()) {
    for (const match of userInput.matchAll(EXPLICIT_SCOPE_MENTION_RE)) {
      const prefix = match[1]?.toLowerCase();
      const slug = match[2]?.toLowerCase();
      if (prefix && slug) {
        const normalized = normalizeCandidateScope(`${prefix}:${slug}`);
        if (normalized) scopes.add(normalized);
      }
    }

    for (const match of userInput.matchAll(OWNER_REPO_MENTION_RE)) {
      const owner = match[1]?.toLowerCase() ?? "";
      const repo = match[2]?.toLowerCase() ?? "";
      if (
        owner &&
        repo &&
        !IGNORED_REPO_PREFIXES.has(owner) &&
        !GENERIC_DIR_NAMES.has(repo) &&
        SCOPE_SLUG_RE.test(repo)
      ) {
        scopes.add(`project:${repo}`);
      }
    }

    if (Array.isArray(input.knownScopes) && input.knownScopes.length > 0) {
      for (const rawKnown of input.knownScopes) {
        const known = normalizeCandidateScope(rawKnown);
        if (!known || scopes.has(known) || !known.startsWith("project:")) continue;
        const slug = known.slice("project:".length);
        if (slug.length < MIN_KNOWN_PROJECT_SLUG_LEN || !SCOPE_SLUG_RE.test(slug)) {
          continue;
        }
        if (containsBoundedToken(userInput, slug)) {
          scopes.add(known);
        }
      }
    }
  }

  return [...scopes].sort().slice(0, MAX_ALLOWED_SCOPES);
}

export function sanitizeAllowedScopesInput(
  raw: unknown
): { ok: true; scopes: string[] | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, scopes: undefined };
  }
  if (!Array.isArray(raw) || raw.length > MAX_ALLOWED_SCOPES) {
    return {
      ok: false,
      error: `allowedScopes must be an array of up to ${MAX_ALLOWED_SCOPES} strings`,
    };
  }
  const normalized = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      return {
        ok: false,
        error: `allowedScopes must be an array of up to ${MAX_ALLOWED_SCOPES} strings`,
      };
    }
    const trimmed = item.trim().toLowerCase();
    if (!trimmed) continue;
    if (trimmed.length > MAX_SCOPE_LENGTH) {
      return {
        ok: false,
        error: `allowedScopes entries must be at most ${MAX_SCOPE_LENGTH} characters`,
      };
    }
    if (trimmed !== "global") {
      normalized.add(trimmed);
    }
  }
  return { ok: true, scopes: normalized.size > 0 ? [...normalized].sort() : undefined };
}
