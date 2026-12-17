import { MAX_AUTHORITY_BATCH_GET_KEYS } from "database-engine/authorityStoreTypes";
import { iterateIteratorBatched, readIteratorWindow, type NextvCapableIterator } from "database-engine/batchedIterator";
import { getDialogMessageFts5Handle } from "database-engine/dialogMessageFts5";
import {
  getColdDialogReadThroughRuntime,
  type ColdDialogReadThroughRuntime,
} from "database-engine/coldDialogReadThroughBridge";

let coldReadThroughLoadAttempted = false;

async function getColdDialogReadThrough(): Promise<ColdDialogReadThroughRuntime | null> {
  const registered = getColdDialogReadThroughRuntime();
  if (registered) return registered;
  if (
    coldReadThroughLoadAttempted ||
    typeof window !== "undefined" ||
    typeof process === "undefined"
  ) {
    return null;
  }
  coldReadThroughLoadAttempted = true;
  try {
    // eslint-disable-next-line react-doctor/no-eval
    const dynamicImport = new Function("specifier", "return import(specifier)") as (
      specifier: string,
    ) => Promise<unknown>;
    await dynamicImport(["database-engine", "coldDialogReadThrough"].join("/"));
    return getColdDialogReadThroughRuntime();
  } catch {
    return null;
  }
}
import { parseDialogMessageKey } from "core/db/dialogKey";
import { isTombstoneRecord } from "core/db/tombstones";
import { isRecord } from "core/isRecord";
import { extractCustomId } from "core/prefix";
import { selectRuntimeSnapshot } from "app/stateViews/runtime";
import { dialogMessageRange } from "database/keys";
import {
  buildDialogMessageSearchResults,
  buildDialogSearchMatcher,
  clampDialogSearchNumber,
  clipDialogSearchText,
  dialogMessageContentToText,
  formatDialogMessageSearchDisplay,
  normalizeDialogSearchText,
  type DialogMessageSearchRecord,
  type DialogMessageSearchResult,
} from "./dialogMessageSearch";

type SearchDialogMessagesArgs = {
  dialogKey: string;
  query: string;
  limit?: number;
  scanLimit?: number;
  contextMessages?: number;
  role?: "user" | "assistant" | "tool" | "system";
  includeTools?: boolean;
};

const MAX_LIMIT = 10;
const MAX_CONTEXT_MESSAGES = 3;
const MAX_CONTENT_CHARS = 1800;
const CONTEXT_CONTENT_CHARS = 600;
const SERVER_SCAN_LIMIT = 500;
const FTS5_DIALOG_SEARCH_CANDIDATE_LIMIT = 100_000;

function isReadOnlyStorageError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown };
  const code = typeof err.code === "string" ? err.code.toUpperCase() : "";
  if (
    code === "SERVER_DB_READONLY" ||
    code === "SQLITE_READONLY" ||
    code.startsWith("SQLITE_READONLY_") ||
    code === "DISK_SPACE_READ_ONLY" ||
    code === "OVERLAY_BASE_READ_ONLY"
  ) {
    return true;
  }
  const msg = typeof err.message === "string" ? err.message.toLowerCase() : "";
  return msg.includes("readonly") || msg.includes("read-only");
}

const getMessageSortValue = (message: DialogMessageSearchRecord) => {
  const createdAt = message.createdAt;
  if (typeof createdAt === "number") return createdAt;
  if (typeof createdAt === "string") {
    const parsed = Date.parse(createdAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const id = normalizeDialogSearchText(message.id);
  return id ? id : normalizeDialogSearchText(message.dbKey);
};

const compareDialogMessages = (
  a: DialogMessageSearchRecord,
  b: DialogMessageSearchRecord,
): number => {
  const left = getMessageSortValue(a);
  const right = getMessageSortValue(b);
  if (typeof left === "number" && typeof right === "number") return left - right;
  return String(left).localeCompare(String(right));
};

async function hydrateMessagesByKeys(
  db: any,
  keys: readonly string[],
  fallbackDialogId?: string,
): Promise<Array<DialogMessageSearchRecord | undefined>> {
  if (keys.length === 0) return [];
  const results = new Array<DialogMessageSearchRecord | undefined>(keys.length);
  if (typeof db?.batchGet === "function") {
    for (let offset = 0; offset < keys.length; offset += MAX_AUTHORITY_BATCH_GET_KEYS) {
      const chunk = keys.slice(offset, offset + MAX_AUTHORITY_BATCH_GET_KEYS);
      const items = await db.batchGet(chunk);
      for (let i = 0; i < chunk.length; i += 1) {
        const item = items[i];
        const value = item?.ok ? item.value : undefined;
        if (value && typeof value === "object") {
          results[offset + i] = {
            ...(value as DialogMessageSearchRecord),
            dbKey: (value as DialogMessageSearchRecord).dbKey || chunk[i]!,
          };
        }
      }
    }
  } else if (typeof db?.get === "function") {
    for (let i = 0; i < keys.length; i += 1) {
      try {
        const value = await db.get(keys[i]!);
        if (value && typeof value === "object") {
          results[i] = {
            ...(value as DialogMessageSearchRecord),
            dbKey: (value as DialogMessageSearchRecord).dbKey || keys[i]!,
          };
        }
      } catch {
        results[i] = undefined;
      }
    }
  }

  const coldRt = await getColdDialogReadThrough();
  if (coldRt?.isColdDialogReadThroughEnabled()) {
    const coldCache = new Map<string, Map<string, Record<string, unknown>>>();
    for (let i = 0; i < keys.length; i += 1) {
      if (results[i] !== undefined) continue;
      const key = keys[i]!;
      const dialogId = parseDialogMessageKey(key)?.dialogId ?? fallbackDialogId;
      if (!dialogId) continue;
      let coldMap = coldCache.get(dialogId);
      if (!coldMap) {
        coldMap = coldRt.readColdDialogArchiveRecordMap(dialogId);
        coldCache.set(dialogId, coldMap);
      }
      const coldRec = coldMap.get(key);
      if (coldRec && !isTombstoneRecord(coldRec)) {
        results[i] = {
          ...(coldRec as unknown as DialogMessageSearchRecord),
          dbKey: (coldRec as DialogMessageSearchRecord).dbKey || key,
        };
      }
    }
  }
  return results;
}

async function readBoundedIteratorEntries(
  db: any,
  options: Record<string, unknown>,
): Promise<DialogMessageSearchRecord[]> {
  if (!db?.iterator) return [];
  let iterator = db.iterator(options);
  if (iterator && typeof iterator.then === "function") {
    iterator = await iterator;
  }
  const rows: DialogMessageSearchRecord[] = [];
  await readIteratorWindow(iterator, {
    batchSize: 16,
    onBatch: (entries) => {
      for (const [key, value] of entries) {
        if (!value || typeof value !== "object") continue;
        if (isTombstoneRecord(value)) continue;
        rows.push({
          ...(value as DialogMessageSearchRecord),
          dbKey: (value as DialogMessageSearchRecord).dbKey || String(key),
        });
      }
    },
  });
  return rows;
}

async function loadColdAwareAfterNeighbors(args: {
  db: any;
  afterKey: string;
  end: string;
  coldMap: Map<string, Record<string, unknown>>;
  limit: number;
}): Promise<DialogMessageSearchRecord[]> {
  const coldAfter = Array.from(args.coldMap.entries())
    .filter(([k]) => k > args.afterKey)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  let iterator = args.db.iterator({
    gt: args.afterKey,
    lte: args.end,
    fillCache: false,
  });
  if (iterator && typeof iterator.then === "function") {
    iterator = await iterator;
  }
  const hotGen = iterateIteratorBatched(iterator as NextvCapableIterator, 32);
  const readNextHot = async (): Promise<[string, unknown] | null> => {
    const step = await hotGen.next();
    if (step.done) return null;
    return [String(step.value[0]), step.value[1]];
  };

  const collected: DialogMessageSearchRecord[] = [];
  let coldIdx = 0;
  try {
    let nextHot = await readNextHot();
    while (collected.length < args.limit && (nextHot !== null || coldIdx < coldAfter.length)) {
      const coldEntry = coldIdx < coldAfter.length ? coldAfter[coldIdx]! : null;
      let picked: [string, unknown];
      if (nextHot !== null && (coldEntry === null || nextHot[0] < coldEntry[0])) {
        picked = nextHot;
        nextHot = await readNextHot();
      } else if (nextHot !== null && coldEntry !== null && nextHot[0] === coldEntry[0]) {
        picked = nextHot;
        nextHot = await readNextHot();
        coldIdx += 1;
      } else {
        picked = coldEntry!;
        coldIdx += 1;
      }
      if (!isRecord(picked[1]) || isTombstoneRecord(picked[1])) continue;
      collected.push({
        ...(picked[1] as DialogMessageSearchRecord),
        dbKey: (picked[1] as DialogMessageSearchRecord).dbKey || picked[0],
      });
    }
  } finally {
    await hotGen.return?.();
  }
  return collected;
}

async function loadNeighborContext(args: {
  db: any;
  dialogId: string;
  message: DialogMessageSearchRecord;
  contextMessages: number;
}): Promise<DialogMessageSearchRecord[]> {
  const { db, dialogId, message, contextMessages } = args;
  if (contextMessages <= 0 || !message.dbKey || !db?.iterator) {
    return [message];
  }
  const { start, end } = dialogMessageRange(dialogId);
  const coldRt = await getColdDialogReadThrough();
  const coldMap = coldRt?.isColdDialogReadThroughEnabled()
    ? coldRt.readColdDialogArchiveRecordMap(dialogId)
    : null;
  if (coldRt && coldMap && coldMap.size > 0) {
    const beforeNewestFirst: DialogMessageSearchRecord[] = [];
    for await (const [key, value] of coldRt.iterateDialogMessagesNewestFirstWithColdFallback(
      db,
      dialogId,
      { beforeKey: message.dbKey },
    )) {
      if (!isRecord(value) || isTombstoneRecord(value)) continue;
      beforeNewestFirst.push({
        ...(value as DialogMessageSearchRecord),
        dbKey: (value as DialogMessageSearchRecord).dbKey || key,
      });
      if (beforeNewestFirst.length >= contextMessages) break;
    }
    const after = await loadColdAwareAfterNeighbors({
      db,
      afterKey: message.dbKey,
      end,
      coldMap,
      limit: contextMessages,
    });
    const windowMessages = [...beforeNewestFirst.reverse(), message, ...after];
    windowMessages.sort(compareDialogMessages);
    return windowMessages;
  }

  const [before, after] = await Promise.all([
    readBoundedIteratorEntries(db, {
      gte: start,
      lt: message.dbKey,
      reverse: true,
      limit: contextMessages,
      fillCache: false,
    }),
    readBoundedIteratorEntries(db, {
      gt: message.dbKey,
      lte: end,
      limit: contextMessages,
      fillCache: false,
    }),
  ]);
  const windowMessages = [...before.reverse(), message, ...after];
  windowMessages.sort(compareDialogMessages);
  return windowMessages;
}

async function trySearchDialogMessagesViaFts5(args: {
  db: any;
  dialogId: string;
  query: string;
  limit: number;
  contextMessages: number;
  role?: "user" | "assistant" | "tool" | "system";
  includeTools?: boolean;
}): Promise<{ scannedMessages: number; results: DialogMessageSearchResult[] } | null> {
  const fts5Handle = getDialogMessageFts5Handle(args.db);
  if (!fts5Handle) return null;

  const terms = args.query.toLowerCase().split(/\s+/).filter(Boolean);
  if (args.query.length < 3 || !terms.some((term) => term.length >= 3)) {
    return null;
  }

  let hitKeys: string[];
  try {
    await fts5Handle.projection.ensureBackfilled(fts5Handle.store, {
      prefix: "dialog-",
    });
    const hits = await fts5Handle.projection.search(
      fts5Handle.store,
      args.query,
      {
        scope: args.dialogId,
        limit: FTS5_DIALOG_SEARCH_CANDIDATE_LIMIT,
      },
    );
    hitKeys = hits.map((hit) => hit.key);
  } catch (error) {
    if (isReadOnlyStorageError(error)) {
      return null;
    }
    throw error;
  }

  if (hitKeys.length === 0) {
    return { scannedMessages: 0, results: [] };
  }

  const hydrated = await hydrateMessagesByKeys(args.db, hitKeys, args.dialogId);
  const matchesQuery = buildDialogSearchMatcher(args.query);
  const includeTools = args.includeTools !== false;

  const matched: Array<{ message: DialogMessageSearchRecord; text: string }> = [];
  for (const message of hydrated) {
    if (!message || isTombstoneRecord(message)) continue;
    if (!includeTools && message.role === "tool") continue;
    if (args.role && message.role !== args.role) continue;
    const text = dialogMessageContentToText(message.content);
    if (!matchesQuery(text)) continue;
    matched.push({ message, text });
  }

  matched.sort((a, b) => compareDialogMessages(a.message, b.message));
  const selected = matched.slice(0, args.limit);

  const results: DialogMessageSearchResult[] = await Promise.all(
    selected.map(async ({ message, text }) => {
      const contextWindow = await loadNeighborContext({
        db: args.db,
        dialogId: args.dialogId,
        message,
        contextMessages: args.contextMessages,
      });
      return {
        messageId: message.id ?? null,
        dbKey: message.dbKey ?? null,
        role: message.role ?? null,
        toolName: message.toolName ?? null,
        createdAt: message.createdAt ?? null,
        content: clipDialogSearchText(text, MAX_CONTENT_CHARS),
        context: contextWindow.map((item) => ({
          messageId: item.id ?? null,
          role: item.role ?? null,
          toolName: item.toolName ?? null,
          createdAt: item.createdAt ?? null,
          content: clipDialogSearchText(
            dialogMessageContentToText(item.content),
            CONTEXT_CONTENT_CHARS,
          ),
        })),
      };
    }),
  );

  return {
    scannedMessages: hitKeys.length,
    results,
  };
}

async function collectDialogMessages(db: any, dialogId: string): Promise<DialogMessageSearchRecord[]> {
  if (!db?.iterator) return [];
  const { start, end } = dialogMessageRange(dialogId);
  let iterator = db.iterator({
    gte: start,
    lte: end,
    fillCache: false,
  });
  if (iterator && typeof iterator.then === "function") {
    iterator = await iterator;
  }

  const messages: DialogMessageSearchRecord[] = [];
  const hotSeenKeys = new Set<string>();
  await readIteratorWindow(iterator, {
    batchSize: 256,
    onBatch: (entries) => {
      for (const [key, value] of entries) {
        const keyStr = String(key);
        hotSeenKeys.add(keyStr);
        if (!value || typeof value !== "object") continue;
        if (isTombstoneRecord(value)) continue;
        messages.push({
          ...(value as DialogMessageSearchRecord),
          dbKey: (value as DialogMessageSearchRecord).dbKey || keyStr,
        });
      }
    },
  });

  const coldRt = await getColdDialogReadThrough();
  if (coldRt?.isColdDialogReadThroughEnabled()) {
    const coldMap = coldRt.readColdDialogArchiveRecordMap(dialogId);
    for (const [cKey, cRec] of coldMap.entries()) {
      if (hotSeenKeys.has(cKey)) continue;
      if (isTombstoneRecord(cRec)) continue;
      messages.push({
        ...(cRec as unknown as DialogMessageSearchRecord),
        dbKey: (cRec as DialogMessageSearchRecord).dbKey || cKey,
      });
    }
  }

  return messages.sort(compareDialogMessages);
}

async function fetchDialogMessagesFromServer(args: {
  serverBase: string;
  token?: string;
  dialogId: string;
  /** 调用方已解析的记录 key；带上可让服务端走 O(1) keyed 读，避免全命名空间扫描。 */
  dialogKey?: string;
  limit: number;
}): Promise<DialogMessageSearchRecord[]> {
  const serverBase = args.serverBase.replace(/\/+$/, "");
  if (!serverBase || !args.token) return [];

  const response = await fetch(`${serverBase}/rpc/getConvMsgs`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${args.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      dialogId: args.dialogId,
      ...(args.dialogKey ? { dialogKey: args.dialogKey } : {}),
      limit: args.limit,
    }),
  });
  if (!response.ok) return [];

  const newestFirst = await response.json();
  if (!Array.isArray(newestFirst)) return [];
  return [...newestFirst].reverse().map((message) => ({
    ...(message as DialogMessageSearchRecord),
    dbKey: (message as DialogMessageSearchRecord).dbKey,
  }));
}

function resolveRemoteServerBases(thunkApi: any): {
  serverBases: string[];
  token?: string;
} {
  const state = thunkApi?.getState?.();
  const runtime = state ? selectRuntimeSnapshot(state) : null;
  const serverBases = Array.from(new Set([
    runtime?.localRuntimeOrigin,
    runtime?.currentServer,
  ].filter((base): base is string => typeof base === "string" && base.trim().length > 0)));
  return { serverBases, token: runtime?.currentToken };
}

async function collectBestAvailableDialogMessages(
  db: any,
  dialogId: string,
  thunkApi: any,
  scanLimit: number,
  dialogKey?: string,
): Promise<DialogMessageSearchRecord[]> {
  const localMessages = await collectDialogMessages(db, dialogId);
  const { serverBases, token } = resolveRemoteServerBases(thunkApi);

  let bestMessages = localMessages;
  const remoteLists = await Promise.all(
    serverBases.map((base) =>
      fetchDialogMessagesFromServer({
        serverBase: base,
        token,
        dialogId,
        ...(dialogKey ? { dialogKey } : {}),
        limit: scanLimit,
      }).catch(() => [] as DialogMessageSearchRecord[]),
    ),
  );
  for (const serverMessages of remoteLists) {
    if (serverMessages.length > bestMessages.length) {
      bestMessages = serverMessages;
    }
  }

  return bestMessages;
}

export const searchDialogMessagesFunctionSchema = {
  name: "searchDialogMessages",
  description: [
    "Search original messages inside a specific dialog by exact or fuzzy text.",
    "Use this when a user asks for an exact old message, original wording, who said what, why a decision was made, early-history detail, failed attempts, files or tool evidence, or comparison with prior work from an attached conversation.",
    "Prefer this over answering from a lossy dialog summary when the user needs evidence, provenance, or a specific prior detail.",
    "Returns matching message ids, roles, clipped original content, and nearby context without loading the full dialog into the model context.",
  ].join(" "),
  parameters: {
    type: "object",
    properties: {
      dialogKey: {
        type: "string",
        description: "Dialog dbKey, for example dialog-userId-01ABC...",
      },
      query: {
        type: "string",
        description: "Text to search for in original message content.",
      },
      limit: {
        type: "number",
        description: `Maximum matches to return. Capped at ${MAX_LIMIT}.`,
      },
      scanLimit: {
        type: "number",
        description: `Maximum messages to scan when fetching from a server. Capped at ${SERVER_SCAN_LIMIT}.`,
      },
      contextMessages: {
        type: "number",
        description: `Number of neighboring messages before/after each match. Capped at ${MAX_CONTEXT_MESSAGES}.`,
      },
      role: {
        type: "string",
        enum: ["user", "assistant", "tool", "system"],
        description: "Optional role filter.",
      },
      includeTools: {
        type: "boolean",
        description: "Whether tool messages may match. Defaults to true.",
      },
    },
    required: ["dialogKey", "query"],
  },
};

export async function searchDialogMessagesFunc(
  args: SearchDialogMessagesArgs,
  _thunkApi: any,
  context?: {
    parentMessageId?: string;
    signal?: AbortSignal;
    toolRunId?: string;
    agentKey?: string;
    userInput?: string;
    db?: any;
  }
) {
  const dialogKey = normalizeDialogSearchText(args?.dialogKey);
  const query = normalizeDialogSearchText(args?.query);
  if (!dialogKey.startsWith("dialog-")) {
    throw new Error("searchDialogMessages requires a dialog-* dbKey.");
  }
  if (!query) {
    throw new Error("searchDialogMessages requires a non-empty query.");
  }

  const db = context?.db ?? _thunkApi?.extra?.db;
  if (!db) {
    throw new Error("searchDialogMessages cannot access the local message database.");
  }

  const dialogId = extractCustomId(dialogKey) || dialogKey.split("-").at(-1) || "";
  const limit = clampDialogSearchNumber(args.limit, 5, 1, MAX_LIMIT);
  const contextMessages = clampDialogSearchNumber(args.contextMessages, 1, 0, MAX_CONTEXT_MESSAGES);

  const { serverBases } = resolveRemoteServerBases(_thunkApi);
  if (serverBases.length === 0) {
    const fts5Result = await trySearchDialogMessagesViaFts5({
      db,
      dialogId,
      query,
      limit,
      contextMessages,
      role: args.role,
      includeTools: args.includeTools,
    });
    if (fts5Result !== null) {
      const displayData = formatDialogMessageSearchDisplay({
        dialogKey,
        query,
        results: fts5Result.results,
      });
      return {
        rawData: {
          success: true,
          dialogKey,
          query,
          scannedMessages: fts5Result.scannedMessages,
          matches: fts5Result.results,
        },
        displayData,
      };
    }
  }

  const scanLimit = clampDialogSearchNumber(
    args.scanLimit,
    SERVER_SCAN_LIMIT,
    1,
    SERVER_SCAN_LIMIT,
  );
  const messages = await collectBestAvailableDialogMessages(
    db,
    dialogId,
    _thunkApi,
    scanLimit,
    dialogKey,
  );

  const results = buildDialogMessageSearchResults({
    messages,
    query,
    limit,
    contextMessages,
    role: args.role,
    includeTools: args.includeTools,
    contentClipChars: MAX_CONTENT_CHARS,
    contextClipChars: CONTEXT_CONTENT_CHARS,
  });

  const displayData = formatDialogMessageSearchDisplay({ dialogKey, query, results });

  return {
    rawData: {
      success: true,
      dialogKey,
      query,
      scannedMessages: messages.length,
      matches: results,
    },
    displayData,
  };
}
