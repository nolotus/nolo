/**
 * Browser-safe runtime bridge for cold-dialog read-through.
 *
 * `packages/ai/tools/searchDialogMessagesTool.ts` is bundled into browser web builds
 * as well as server builds. Importing `coldDialogReadThrough.ts` statically would
 * drag `coldDialogArchive.ts` (`node:fs`, `node:zlib`, `node:crypto`) into the
 * browser bundle. Instead, `coldDialogReadThrough.ts` registers its server
 * implementation here on load, and browser-shared callers read from this pure-JS
 * registry (returning `null` in browser runtimes).
 */

export interface ColdDialogReadThroughRuntime {
  isColdDialogReadThroughEnabled: (
    env?: Record<string, string | undefined>,
  ) => boolean;
  readColdDialogArchiveRecordMap: (
    dialogId: string,
    options?: {
      enabled?: boolean;
      archiveRootDir?: string;
    },
  ) => Map<string, Record<string, unknown>>;
  iterateDialogMessagesNewestFirstWithColdFallback: (
    db: { iterator: (opts: any) => any },
    dialogId: string,
    options?: {
      beforeKey?: string | null;
      enabled?: boolean;
      archiveRootDir?: string;
    },
  ) => AsyncIterableIterator<[string, unknown]>;
}

let registeredRuntime: ColdDialogReadThroughRuntime | null = null;

export function registerColdDialogReadThroughRuntime(
  runtime: ColdDialogReadThroughRuntime,
): void {
  registeredRuntime = runtime;
}

export function getColdDialogReadThroughRuntime(): ColdDialogReadThroughRuntime | null {
  return registeredRuntime;
}
