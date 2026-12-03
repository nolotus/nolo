const MAX_LIST_AGENTS_KEYS = 20;

export const LIST_AGENTS_KEYS_SCHEMA = {
  type: "array",
  items: { type: "string" },
  maxItems: MAX_LIST_AGENTS_KEYS,
  description: "Exact agentKeys for rechecking known candidates only (deduplicated; a nonempty list must contain a non-blank key). Not a first full-pool scan: poolComplete is false.",
} as const;

export function normalizeListAgentsKeys(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("agentKeys must be an array of strings.");
  if (value.length > MAX_LIST_AGENTS_KEYS) throw new Error(`agentKeys supports at most ${MAX_LIST_AGENTS_KEYS} entries.`);
  const keys = new Set<string>();
  for (const key of value) {
    if (typeof key !== "string") throw new Error("agentKeys must be an array of strings.");
    if (key.trim()) keys.add(key);
  }
  if (value.length && !keys.size) throw new Error("agentKeys must include at least one non-blank key when provided as a nonempty array.");
  return [...keys];
}

/** Match the canonical runnable key, never a display name, bare id, or substring. */
export function createListAgentsKeyMatcher(keys: readonly string[]): (agent: { agentKey?: string }) => boolean {
  const exact = new Set(keys);
  return agent => !exact.size || (agent.agentKey !== undefined && exact.has(agent.agentKey));
}
