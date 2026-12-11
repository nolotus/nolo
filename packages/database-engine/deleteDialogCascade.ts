import { asOptionalTrimmedString } from "core/optionalString";
import { buildDialogAgentListIndexDeleteOps } from "core/db/keys";
import { dialogMessagePrefix, parseDialogKey } from "core/db/dialogKey";
import { readIteratorWindow, type NextvCapableIterator } from "./batchedIterator";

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
};

async function deleteDialogMessagesDirectly(
  db: DeleteDialogCascadeDb,
  dialogId: string,
): Promise<string[]> {
  const prefix = dialogMessagePrefix(dialogId);
  const batch = db.batch();
  const deletedKeys: string[] = [];
  let iterator = db.iterator({ gte: prefix, lte: prefix + "\uffff", values: false, fillCache: false }) as any;
  if (iterator && typeof iterator.then === "function") iterator = await iterator;
  await readIteratorWindow(iterator as NextvCapableIterator, {
    batchSize: 256,
    onBatch: (chunk) => {
      for (let i = 0; i < chunk.length; i++) {
        const keyStr = String(chunk[i]![0]);
        batch.del(keyStr);
        deletedKeys.push(keyStr);
      }
    },
  });
  await batch.write();
  return deletedKeys;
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
          options.accumulate!.del(keyStr);
        }
      },
    });
    for (const k of agentListIndexKeys) options.accumulate.del(k);
    if (options.deletePrimary) options.accumulate.del(dialogKey);
    return { parsed, messageKeys, agentListIndexKeys };
  }

  // Immediate write path: use caller-injected deleteMessages when provided,
  // otherwise delete dialog message prefix keys directly without importing chat/*.
  let messageKeys: string[];
  if (options.deleteMessages) {
    const msgResult = await options.deleteMessages(db, dialogId);
    messageKeys = Array.isArray(msgResult?.processingIds)
      ? msgResult.processingIds.map(String)
      : [];
  } else {
    messageKeys = await deleteDialogMessagesDirectly(db, dialogId);
  }

  if (agentListIndexKeys.length > 0 || options.deletePrimary) {
    const batch = db.batch();
    for (const k of agentListIndexKeys) batch.del(k);
    if (options.deletePrimary) batch.del(dialogKey);
    await batch.write();
  }

  return { parsed, messageKeys, agentListIndexKeys };
}
