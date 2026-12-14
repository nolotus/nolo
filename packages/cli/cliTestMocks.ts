/**
 * Test-only type helpers for packages/cli.
 * Casts incomplete LevelDB / fetch stubs without changing runtime behavior.
 */
import type { HybridRecordKvDb } from "./agentRuntimeLocal";

const defaultIterator = async function* (): AsyncGenerator<[string, any]> {
  // empty
};

/**
 * Fill missing HybridRecordKvDb methods (especially `del`) on partial test stubs.
 * Contextual typing of method parameters is preserved via Partial<HybridRecordKvDb>.
 */
export function asTestKvDb(
  partial: Partial<HybridRecordKvDb> = {},
): HybridRecordKvDb {
  return {
    get: async () => {
      throw new Error("not found");
    },
    put: async () => undefined,
    del: async () => undefined,
    batch: async () => undefined,
    iterator: () => defaultIterator(),
    ...partial,
  };
}
