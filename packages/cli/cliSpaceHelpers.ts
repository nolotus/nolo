import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";

/**
 * Shared pure CLI space & API envelope helpers.
 *
 * Space list/filter paths (agent list, dialog list, table list) all need to:
 * - normalize free-form space input into a bare space id
 * - derive the LevelDB `space-…` key
 * - collect content keys from a space record's `contents` map
 *
 * Keep one definition so bare-id vs `space-` prefix vs URL handling cannot
 * drift across command modules. Dependency-free so pure unit tests do not
 * pull CLI command / network modules.
 */

const UNSAFE_SPACE_IDS = new Set(["__proto__", "prototype", "constructor", ".", ".."]);

/**
 * Normalize free-form space input to a bare space id (no `space-` prefix).
 *
 * Accepts bare ids (`abc`), prefixed keys (`space-abc`), or space page URLs
 * (`https://host/space/abc`, `https://host/space/space-abc`). Returns `""`
 * for empty input, malformed URLs/percent-encoding, non-`/space/<id>` URLs,
 * path-traversal segments, or prototype-polluting keys.
 */
export function normalizeSpaceIdInput(rawInput: string): string {
  const raw = rawInput.trim();
  if (!raw) return "";

  let candidate = raw;
  if (raw.startsWith("http://") || raw.startsWith("https://")) {
    try {
      const match = new URL(raw).pathname.match(/^\/space\/([^/?#]+)/);
      if (!match?.[1]) return "";
      candidate = decodeURIComponent(match[1]).trim();
    } catch {
      return "";
    }
  }

  const stripped = (
    candidate.startsWith("space-") ? candidate.slice("space-".length) : candidate
  ).trim();
  if (!stripped || UNSAFE_SPACE_IDS.has(stripped) || stripped.includes("/") || stripped.includes("\\")) {
    return "";
  }
  return stripped;
}

export function buildSpaceLookup(rawInput: string) {
  const spaceId = normalizeSpaceIdInput(rawInput);
  return {
    spaceId,
    spaceKey: spaceId ? `space-${spaceId}` : "",
  };
}

/**
 * Extract a human-readable error message from a server JSON error envelope:
 * supports `{ error: string }`, `{ error: { message: string } }`, and `{ message: string }`
 * (when `ok === false` or `includeTopLevelMessage` is enabled).
 */
export function extractCliApiErrorMessage(
  payload: unknown,
  options?: { includeTopLevelMessage?: boolean },
): string | undefined {
  if (!isRecord(payload)) return undefined;
  if (typeof payload.error === "string" && payload.error.trim()) {
    return payload.error.trim();
  }
  if (isRecord(payload.error) && typeof payload.error.message === "string" && payload.error.message.trim()) {
    return payload.error.message.trim();
  }
  if (
    (options?.includeTopLevelMessage || payload.ok === false || payload.error !== undefined) &&
    typeof payload.message === "string" &&
    payload.message.trim()
  ) {
    return payload.message.trim();
  }
  if (payload.error !== undefined && payload.error !== null && payload.error !== false) {
    return String(payload.error);
  }
  return undefined;
}

/**
 * Collect content keys referenced by a space record's `contents` map.
 *
 * Accepts both object-map shapes (entry key is the content key) and values
 * that carry an explicit `contentKey` field. Trims keys so whitespace cannot
 * produce false-negative membership checks.
 */
export function getSpaceContentKeys(spaceRecord: any): Set<string> {
  const keys = new Set<string>();
  const contents = spaceRecord?.contents;
  if (!isRecord(contents)) return keys;

  for (const [entryKey, value] of Object.entries(contents)) {
    if (value === null || value === undefined || value === false) continue;
    const trimmedEntryKey = asOptionalTrimmedString(entryKey);
    if (trimmedEntryKey) {
      keys.add(trimmedEntryKey);
    }
    if (isRecord(value)) {
      const contentKey = asOptionalTrimmedString(value.contentKey);
      if (contentKey) {
        keys.add(contentKey);
      }
    }
  }
  return keys;
}
