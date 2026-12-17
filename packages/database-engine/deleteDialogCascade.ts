import { asOptionalTrimmedString } from "core/optionalString";
import { buildDialogAgentListIndexDeleteOps } from "core/db/keys";
import { dialogMessagePrefix, parseDialogKey } from "core/db/dialogKey";
import { readIteratorWindow, type NextvCapableIterator } from "./batchedIterator";
import {
  deleteColdDialogArchiveSegments,
  sanitizeDialogIdForArchive,
} from "./coldDialogArchive";
import { deleteDialogMessageFts5ByScope } from "./dialogMessageFts5";

export type DeleteDialogCascadeDb = {
  batch: {
    (): { del: (key: string) => void; write: () => Promise<void> };
    (ops?: Array<{ type: "del" | "put"; key: string; value?: unknown }>): any;
  };
  iterator: (options: {
    gte: string;
    lte: string;
    values?: boolean;
    fillCache?: boolean;
  }) => AsyncIterable<[string, unknown]> | Promise<AsyncIterable<[string, unknown]>>;
};

export type DeleteDialogMessagesFn = (
  db: DeleteDialogCascadeDb,
  dialogId: string,
) => Promise<{ processingIds?: unknown[] } | void>;

export type DeleteDialogCascadeOptions = {
  previousRecord?: Record<string, unknown> | null;
  userId?: string | null;
  /** auth path: only del into sink, no write */
  accumulate?: { del: (key: string) => void };
  deletePrimary?: boolean;
  /** Optional injected message deleter (e.g. chat/messages/deleteMessages) for immediate write path. */
  deleteMessages?: DeleteDialogMessagesFn;
  /** Optional override for Carrier 5 cold archive root directory. */
  coldArchiveRootDir?: string;
};

function cleanupColdDialogArchiveAfterCommit(
  dialogId: string,
  options: DeleteDialogCascadeOptions,
): void {
  try {
    sanitizeDialogIdForArchive(dialogId);
  } catch {
    return;
  }
  deleteColdDialogArchiveSegments(dialogId, {
    archiveRootDir: options.coldArchiveRootDir,
  });
}

async function collectDialogMessageKeys(
  db: DeleteDialogCascadeDb,
  dialogId: string,
  sink?: { del: (key: string) => void },
): Promise<string[]> {
  const prefix = dialogMessagePrefix(dialogId);
  const messageKeys: string[] = [];
  let iterator = db.iterator({ gte: prefix, lte: prefix + "\uffff", values: false, fillCache: false }) as any;
  if (iterator && typeof iterator.then === "function") iterator = await iterator;
  await readIteratorWindow(iterator as NextvCapableIterator, {
    batchSize: 256,
    onBatch: (chunk) => {
      for (let i = 0; i < chunk.length; i++) {
        const keyStr = String(chunk[i]![0]);
        messageKeys.push(keyStr);
        sink?.del(keyStr);
      }
    },
  });
  return messageKeys;
}

export async function deleteDialogCascade(
  db: DeleteDialogCascadeDb,
  dialogKey: string,
  options: DeleteDialogCascadeOptions = {},
): Promise<{
  parsed: { userId: string; dialogId: string } | null;
  messageKeys: string[];
  agentListIndexKeys: string[];
}> {
  const parsed = parseDialogKey(dialogKey);
  if (!parsed) {
    return { parsed: null, messageKeys: [], agentListIndexKeys: [] };
  }
  const userId =
    asOptionalTrimmedString(options.userId) ?? parsed.userId;
  const { dialogId } = parsed;

  const agentOps = buildDialogAgentListIndexDeleteOps({
    userId,
    dialogKey,
    dialogId,
    previousRecord: options.previousRecord ?? null,
  });
  const agentListIndexKeys = agentOps.map((op) => op.key);

  if (options.accumulate) {
    // Auth batch path: collect message keys + index + optional primary into batch
    const messageKeys = await collectDialogMessageKeys(db, dialogId, options.accumulate);
    for (const k of agentListIndexKeys) options.accumulate.del(k);
    if (options.deletePrimary) options.accumulate.del(dialogKey);
    return { parsed, messageKeys, agentListIndexKeys };
  }

  // Immediate write path: use caller-injected deleteMessages when provided,
  // otherwise collect messages + index + optional primary into a SINGLE atomic db.batch().
  if (options.deleteMessages) {
    const msgResult = await options.deleteMessages(db, dialogId);
    const messageKeys = Array.isArray(msgResult?.processingIds)
      ? msgResult.processingIds.map(String)
      : [];
    if (agentListIndexKeys.length > 0 || options.deletePrimary) {
      const batch = db.batch();
      for (const k of agentListIndexKeys) batch.del(k);
      if (options.deletePrimary) batch.del(dialogKey);
      await batch.write();
    }
    cleanupColdDialogArchiveAfterCommit(dialogId, options);
    await deleteDialogMessageFts5ByScope(db, dialogId);
    return { parsed, messageKeys, agentListIndexKeys };
  }

  const messageKeys = await collectDialogMessageKeys(db, dialogId);
  const totalOps =
    messageKeys.length + agentListIndexKeys.length + (options.deletePrimary ? 1 : 0);
  if (totalOps > 0) {
    const batch = db.batch();
    for (const k of messageKeys) batch.del(k);
    for (const k of agentListIndexKeys) batch.del(k);
    if (options.deletePrimary) batch.del(dialogKey);
    await batch.write();
  }
  cleanupColdDialogArchiveAfterCommit(dialogId, options);
  await deleteDialogMessageFts5ByScope(db, dialogId);

  return { parsed, messageKeys, agentListIndexKeys };
}
