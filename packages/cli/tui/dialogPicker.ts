import { loadCliDialogHistoryWithSource } from "../client/cliDialogHistoryFallback";
import { resolveLocalUserId } from "../client/cliAgentConfigHelpers";
import { getOrCreateSharedStore } from "../client/localRuntimeDialog";
import type { HybridRecordStore } from "../client/hybridRecordStore";
import type { CliFetchImpl } from "../cliFetch";
import {
  parseUserIdFromAuthToken,
  resolveAuthToken,
  resolveServerCandidates,
  resolveServerUrl,
} from "../cliEnvHelpers";
import { listUserRecordsFromServers } from "../globalRecordOperations";
import {
  isHiddenFromDialogList,
  normalizeDialogRecord,
  readDialogSnapshot,
  sortDialogs,
  type ListedDialog,
} from "../dialogCommands";
import { splitDialogKeyIdentity } from "core/dialogKeyIdentity";
import { serializeMessageContent } from "core/chat/messageContentSerialize";
import { clipCompactText } from "core/clipCompactText";
import { renderCliNotice } from "./completionNoticeDisplay";
import { t } from "./i18n";
import { runSelectDialog, type KeyReader, type SelectDialogItem } from "./selectDialog";
import { MAX_TUI_HISTORY_TURNS } from "./tuiHistory";
import { loadLocalRunChildDialogIds } from "./localRunChildDialogIds";

type EnvLike = Record<string, string | undefined>;

const DEFAULT_PICKER_LIMIT = 20;

function dialogTimestampMs(dialog: ListedDialog): number {
  const value = dialog.updatedAt ?? dialog.createdAt;
  if (value == null) return 0;
  const time = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

function hasRealDialogTitle(title: string | null | undefined): title is string {
  return typeof title === "string" && title.trim().length > 0 && title !== "(untitled)";
}

function mergeDialogsById(
  remoteDialogs: ListedDialog[],
  localDialogs: ListedDialog[],
): ListedDialog[] {
  if (localDialogs.length === 0) return sortDialogs(remoteDialogs);
  if (remoteDialogs.length === 0) return sortDialogs(localDialogs);

  const byId = new Map<string, ListedDialog>();
  for (const dialog of remoteDialogs) {
    byId.set(dialog.id, dialog);
  }
  for (const local of localDialogs) {
    const existing = byId.get(local.id);
    if (!existing) {
      byId.set(local.id, local);
      continue;
    }
    const localNewer = dialogTimestampMs(local) > dialogTimestampMs(existing);
    const primary = localNewer ? local : existing;
    const secondary = localNewer ? existing : local;
    byId.set(local.id, {
      ...secondary,
      ...primary,
      title: hasRealDialogTitle(primary.title) ? primary.title : secondary.title,
      status: primary.status ?? secondary.status,
      spaceId: primary.spaceId ?? secondary.spaceId,
      primaryAgentKey: primary.primaryAgentKey ?? secondary.primaryAgentKey,
      agentKeys: primary.agentKeys.length > 0 ? primary.agentKeys : secondary.agentKeys,
    });
  }
  return sortDialogs([...byId.values()]);
}

async function listLocalDialogsFromStore(args: {
  env: EnvLike;
  userId: string;
  cwd?: string;
  store?: HybridRecordStore | null;
  localChildIds: ReadonlySet<string>;
}): Promise<ListedDialog[]> {
  if (args.store === null) return [];
  const store =
    args.store ??
    (await getOrCreateSharedStore({ env: args.env, cwd: args.cwd }).catch(() => undefined));
  if (!store) return [];

  const prefix = `dialog-${args.userId}-`;
  const dialogs: ListedDialog[] = [];
  try {
    // 倒序全量扫描当前用户前缀下的 dialog 元数据（不含消息体），避免 ULID 升序截断或漏掉随机 UUID。
    for await (const [key, raw] of store.iterator({
      gte: prefix,
      lt: `${prefix}\uffff`,
      reverse: true,
    })) {
      if (!key.startsWith(prefix) || key.includes("-msg-")) continue;
      const identity = splitDialogKeyIdentity(key);
      if (!identity || identity.userId !== args.userId) continue;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const obj = raw as Record<string, unknown>;
      if (obj.type != null && obj.type !== "dialog") continue;
      const normalized = normalizeDialogRecord({
        ...obj,
        dbKey: typeof obj.dbKey === "string" && obj.dbKey ? obj.dbKey : key,
      });
      if (!normalized) continue;
      if (isHiddenFromDialogList(normalized, args.localChildIds)) continue;
      dialogs.push(normalized);
    }
  } catch {
    return [];
  }
  return dialogs;
}

/**
 * 服务端 ?limit=N 按原始时间戳返回最近 N 条，但不会排除 scheduled 对话
 * （isScheduledDialog 过滤发生在客户端）。为避免 top-N 里混入 scheduled
 * 导致过滤后显示不足，picker 在服务端按 pickerLimit 的该倍数超采，再在
 * 客户端过滤 scheduled -> 截断，兼顾性能（不全量拉取）与"尽量保留近期
 * 正常对话"（在高 scheduled 占比下为优雅退化，非保证）。
 */
const PICKER_OVERSAMPLE_FACTOR = 5;

/**
 * 子对话（triggerType=api/localhost、本机 run 记录命中、或有效 parentDialogId）同样在客户端过滤。
 * 若最近 N 条里绝大多数是子对话，过滤后可能不足 pickerLimit；此时按倍数放大服务端 limit 继续拉取，
 * 直到凑够、服务端已无更多记录、或到达本上限。上限刻意远低于服务端 QUERY_MAX_LIMIT(10000)，
 * 避免一次性拉取大量记录；到达上限后优雅返回已有结果。
 */
const PICKER_MAX_FETCH_LIMIT = 1_000;

/**
 * 恢复历史时最多显示 MAX_TUI_HISTORY_TURNS 条 user/assistant 消息。服务端
 * getConvMsgs 在 limit<=0 时全量拉取，对超长对话会遍历+反序列化全部消息（实测
 * 大 limit 拉取会显著变慢、甚至超时）。因此按该因子超采一个受限 limit，保证
 * 过滤掉 tool/system 消息后仍能凑够 MAX_TUI_HISTORY_TURNS 条可显示 turn，
 * 同时避免对超长对话全量拉取。
 */
const HISTORY_OVERSAMPLE_FACTOR = 2;

export type DialogPickerItem = SelectDialogItem & {
  dialog: ListedDialog;
};

/** Compact "3m/2h/5d ago" stamp; absolute date once it is over a month old. */
export function formatDialogTimestamp(
  value: string | number | null,
  now = Date.now(),
): string {
  if (value == null) return "";
  const time = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(time) || time <= 0) return "";
  const deltaSeconds = Math.max(0, Math.floor((now - time) / 1000));
  if (deltaSeconds < 60) return t("timeJustNow");
  if (deltaSeconds < 3600) return t("timeMinutesAgo", String(Math.floor(deltaSeconds / 60)));
  if (deltaSeconds < 86400) return t("timeHoursAgo", String(Math.floor(deltaSeconds / 3600)));
  if (deltaSeconds < 30 * 86400) return t("timeDaysAgo", String(Math.floor(deltaSeconds / 86400)));
  const date = new Date(time);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function toDialogPickerItems(dialogs: ListedDialog[]): DialogPickerItem[] {
  return dialogs.map((dialog) => {
    const stamp = formatDialogTimestamp(dialog.updatedAt ?? dialog.createdAt);
    return {
      label: clipCompactText(dialog.title, 48, "…"),
      detail: stamp,
      dialog,
    };
  });
}

export function renderDialogList(dialogs: ListedDialog[]): string {
  if (dialogs.length === 0) return t("noDialogsYet");
  const lines = [t("recentDialogs")];
  for (const [index, dialog] of dialogs.entries()) {
    const stamp = formatDialogTimestamp(dialog.updatedAt ?? dialog.createdAt);
    lines.push(
      `  ${index + 1}  ${clipCompactText(dialog.title, 48, "…")}${stamp ? `  ${stamp}` : ""}`,
      `     id=${dialog.id}`,
    );
  }
  lines.push("", t("dialogListTip"));
  return lines.join("\n");
}

export async function fetchRecentDialogs(args: {
  env: EnvLike;
  fetchImpl?: CliFetchImpl;
  fallbackFetchImpl?: CliFetchImpl;
  limit?: number;
  cwd?: string;
  /** 本地 authority store；传 `null` 禁用本地扫描，缺省时复用共享 store。 */
  store?: HybridRecordStore | null;
  /** 本机 run 子对话 id 集合；缺省时读取真实 ~/.nolo/runs（测试应注入以免触碰真实目录）。 */
  localChildDialogIds?: ReadonlySet<string>;
}): Promise<{ dialogs: ListedDialog[] } | { error: string }> {
  const authToken = resolveAuthToken(args.env);
  if (!authToken) {
    return { error: t("historyNoToken") };
  }
  const userId = parseUserIdFromAuthToken(authToken);
  if (!userId) {
    return { error: t("historyBadToken") };
  }
  const serverUrls = resolveServerCandidates(args.env, resolveServerUrl(args.env));
  const localChildIds = args.localChildDialogIds ?? loadLocalRunChildDialogIds({ env: args.env });
  const pickerLimit = Math.max(1, args.limit ?? DEFAULT_PICKER_LIMIT);
  const initialFetchLimit = pickerLimit * PICKER_OVERSAMPLE_FACTOR;
  // 不会把首次请求缩小到低于既有超采量；扩容上限取两者较大者。
  const maxFetchLimit = Math.max(initialFetchLimit, PICKER_MAX_FETCH_LIMIT);
  const localDialogs = await listLocalDialogsFromStore({
    env: args.env,
    userId,
    cwd: args.cwd,
    store: args.store,
    localChildIds,
  });

  let fetchLimit = initialFetchLimit;
  for (;;) {
    let result: Awaited<ReturnType<typeof listUserRecordsFromServers>>;
    try {
      result = await listUserRecordsFromServers({
        authToken,
        fetchImpl: args.fetchImpl ?? fetch,
        fallbackFetchImpl: args.fallbackFetchImpl,
        label: "dialog query",
        limit: fetchLimit,
        serverUrls,
        type: "dialog",
        userId,
      });
    } catch (error) {
      if (localDialogs.length > 0) {
        return { dialogs: sortDialogs(localDialogs).slice(0, pickerLimit) };
      }
      throw error;
    }
    const remoteVisible = result.records
      .map((record) => normalizeDialogRecord(record))
      .filter((dialog): dialog is ListedDialog => dialog != null)
      .filter((dialog) => !isHiddenFromDialogList(dialog, localChildIds));
    const visible = mergeDialogsById(remoteVisible, localDialogs);
    // 只要任一服务器返回满额 fetchLimit 条，合并后的总数必然 >= fetchLimit；
    // 因此 total < fetchLimit 说明每台服务器都已返回不足额，即已拉完，不会误判提前停止。
    // 注意：提前停止必须看 remoteVisible.length，不能被历史 localDialogs 凑数提前截断远端超采扩容。
    const serverExhausted = result.records.length < fetchLimit;
    if (
      remoteVisible.length >= pickerLimit ||
      serverExhausted ||
      fetchLimit >= maxFetchLimit
    ) {
      return { dialogs: visible.slice(0, pickerLimit) };
    }
    fetchLimit = Math.min(fetchLimit * 2, maxFetchLimit);
  }
}

export type DialogPickerResult =
  | { kind: "selected"; dialog: ListedDialog }
  | { kind: "cancelled" }
  | { kind: "list"; output: string }
  | { kind: "error"; message: string };

export type DialogHistoryTurn = {
  role: "user" | "assistant";
  content: string;
};

export async function loadDialogHistoryForDisplay(args: {
  dialog: ListedDialog;
  env: EnvLike;
  fetchImpl?: CliFetchImpl;
  cwd?: string;
  store?: HybridRecordStore;
  log?: (message: string) => void;
}): Promise<DialogHistoryTurn[]> {
  const authToken = resolveAuthToken(args.env);
  let loaded: Awaited<ReturnType<typeof loadCliDialogHistoryWithSource>> | undefined;
  const userId = resolveLocalUserId(args.env);
  // Avoid attributing another account's dialog to the local account's authority.
  if (args.dialog.dbKey === `dialog-${userId}-${args.dialog.id}`) {
    const store = args.store ?? await getOrCreateSharedStore(args).catch(() => undefined);
    if (store) loaded = await loadCliDialogHistoryWithSource({
      ...args, store, dialogId: args.dialog.id, preferLocalHistory: true,
    });
  }
  let messages: Array<{ role?: unknown; authorRole?: unknown; content?: any }>;
  if (loaded && (loaded.messages.length > 0 || loaded.source === "remote")) {
    messages = loaded.messages;
  } else if (authToken) {
    const read = await readDialogSnapshot({
      authToken,
      base: resolveServerUrl(args.env),
      dialogId: args.dialog.id,
      dialogKey: args.dialog.dbKey,
      fetchImpl: args.fetchImpl ?? fetch,
      limit: MAX_TUI_HISTORY_TURNS * HISTORY_OVERSAMPLE_FACTOR,
      messagesOnly: true,
    });
    messages = Array.isArray(read.msgs) ? [...read.msgs].reverse() : [];
  } else if (loaded) {
    messages = [];
  } else {
    throw new Error(t("historyNoToken"));
  }
  const turns: DialogHistoryTurn[] = [];
  for (const message of messages) {
    const role = message?.role ?? message?.authorRole;
    if (role !== "user" && role !== "assistant") continue;
    const content = serializeMessageContent(message?.content, "[image]");
    if (!content) continue;
    // 系统注入的上下文片段（后台 run / 进程任务终态唤醒等）在实时路径只渲染
    // 紧凑状态行、不进用户气泡（tuiTurnRunner 的 isInternalEvent 分支）。
    // resume 恢复必须复用同一识别与展示模型，否则完整模型正文会被当成用户
    // 发言渲染。识别走共享注册表（renderCliNotice 内部经 describeContextualNotice），
    // 不做文本猜测，避免误伤普通用户消息。
    const notice = role === "user" ? renderCliNotice(content, []) : "";
    if (notice) {
      turns.push({ role: "assistant", content: notice });
      continue;
    }
    turns.push({ role, content });
  }
  return turns;
}

export async function runDialogPicker(args: {
  env?: EnvLike;
  input?: NodeJS.ReadStream;
  output?: NodeJS.WritableStream;
  fetchImpl?: CliFetchImpl;
  fallbackFetchImpl?: CliFetchImpl;
  readKey?: KeyReader;
  interactive?: boolean;
  limit?: number;
  cwd?: string;
  /** 本地 authority store；透传给 fetchRecentDialogs。 */
  store?: HybridRecordStore | null;
  /** 本机 run 子对话 id 集合；透传给 fetchRecentDialogs（测试应注入以免扫描真实 ~/.nolo/runs）。 */
  localChildDialogIds?: ReadonlySet<string>;
  /** Dock the list above the composer; see runSelectDialog.bottomAnchored. */
  bottomAnchored?: boolean;
  bottomRow?: number | (() => number);
  inputPolicy?: import("./dialogHost").DialogInputPolicy;
  onTranscriptScroll?: (action: string) => void;
  registerForegroundRepaint?: (repaint: () => void) => void;
  mouseEnabled?: boolean;
  session?: import("./dialogHost").DialogSession;
}): Promise<DialogPickerResult> {
  const output = args.output ?? process.stdout;
  const input = args.input ?? process.stdin;
  const interactive =
    args.interactive ??
    ("isTTY" in input && Boolean(input.isTTY) && "isTTY" in output && Boolean(output.isTTY));

  const fetched = await fetchRecentDialogs({
    env: args.env ?? process.env,
    fetchImpl: args.fetchImpl,
    fallbackFetchImpl: args.fallbackFetchImpl,
    limit: args.limit,
    cwd: args.cwd,
    store: args.store,
    localChildDialogIds: args.localChildDialogIds,
  });
  if ("error" in fetched) {
    return { kind: "error", message: fetched.error };
  }
  if (!interactive || fetched.dialogs.length === 0) {
    return { kind: "list", output: renderDialogList(fetched.dialogs) };
  }

  const items = toDialogPickerItems(fetched.dialogs);
  const result = await runSelectDialog({
    items,
    title: `${t("historyPickerTitle")}  ${items.length}`,
    filterable: true,
    input,
    output,
    readKey: args.readKey,
    bottomAnchored: args.bottomAnchored,
    bottomRow: args.bottomRow,
    inputPolicy: args.inputPolicy,
    onTranscriptScroll: args.onTranscriptScroll,
    registerForegroundRepaint: args.registerForegroundRepaint,
    mouseEnabled: args.mouseEnabled,
    session: args.session,
  });
  if (result.kind === "cancelled") {
    return { kind: "cancelled" };
  }
  return { kind: "selected", dialog: result.item.dialog };
}
