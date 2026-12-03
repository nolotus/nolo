/**
 * `show_interaction` 原生发送动作（sendMessage）在 Web 宿主侧的读取/目标解析。
 *
 * 契约真值不在这里：动作形状、每卡至多一个、与 `choice` 块互斥、字段校验都由
 * `ai/tools/uiCardSchema` 的 `parseUiCard` / `findUiCardSendMessageAction` 负责；
 * 共享提交闸门与落库载荷由 `../askChoiceSubmitCommand` /
 * `../uiInteractionPersistence` 负责。本模块只补宿主必需、且核心不涉及的胶水：
 * 1. 把「点击要发到哪个对话」解析成显式 dialogKey；
 * 2. 判断某张卡上的该动作是否已提交（`phase: "submitted"` + `submittedActionId`）；
 * 3. 把 core 的持久化结果规范成 `{ nextRawData, userMessage }`（发送文案永远读
 *    卡上的动作，不读按钮 label）。
 */

import { asOptionalTrimmedString } from "core/optionalString";
import { splitDialogKeyIdentity } from "core/dialogKeyIdentity";
import {
  findUiCardSendMessageAction,
  parseUiCard,
} from "ai/tools/uiCardSchema";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * 该动作是否已提交（core 落库 `phase: "submitted"` + `submittedActionId`）。
 *
 * 缺 `submittedActionId` 的老 payload 用卡级 `submitted` 兜底判定，避免旧数据
 * 上还能重复点一次发送。
 */
export function isSendMessageActionSubmitted(
  rawData: unknown,
  actionId: string,
): boolean {
  if (!isRecord(rawData)) return false;
  if (rawData.phase !== "submitted") return false;
  const submittedActionId = asOptionalTrimmedString(rawData.submittedActionId);
  if (!submittedActionId) return true;
  return submittedActionId === actionId;
}

/**
 * 从 core 落库后的记录里读出这一趟要发送的用户话语。
 *
 * `buildUiInteractionSendMessagePersistChanges` 返回扁平的 nextRawData（卡保留），
 * 所以文案只能从返回后的卡上读——宿主与按钮都不自带文案，按钮 label 也不参与。
 */
export function readPersistedSendMessageUserMessage(nextRawData: unknown): string {
  if (!isRecord(nextRawData)) throw new Error("Invalid sendMessage persist result");
  const parsed = parseUiCard(nextRawData.card);
  if (!parsed.ok) throw new Error(`Invalid persisted show_interaction card: ${parsed.error}`);
  const action = findUiCardSendMessageAction(parsed.value);
  if (!action) throw new Error("Persisted card has no sendMessage action");
  return action.userMessage;
}

/**
 * 解析消息所属对话的显式 dialogKey。
 *
 * 顺序：消息自带 `dialogKey`（生产写入的权威字段）→ 由消息 dbKey 反解，且只在
 * 无歧义时采用（dbKey 只出现一个 `-msg-` 分隔、且剩余部分能被
 * `splitDialogKeyIdentity` 认成 `dialog-<userId>-<dialogId>`）。
 *
 * 反解必须保守：message id 自身可能含 `-msg-`（见 messageDialogIdentity.ts），
 * 拿错 key 会把用户的话发进另一个对话——比禁用按钮糟得多。剩余任何不可确定的
 * 情形一律返回 `null`，由调用方禁用按钮，绝不回落到 active dialog。
 */
export function resolveSendMessageDialogKey(message: unknown): string | null {
  if (!isRecord(message)) return null;
  const explicit = asOptionalTrimmedString(message.dialogKey);
  if (explicit) return explicit;
  const dbKey = asOptionalTrimmedString(message.dbKey);
  if (!dbKey) return null;
  const marker = "-msg-";
  const sep = dbKey.indexOf(marker);
  if (sep <= 0 || sep !== dbKey.lastIndexOf(marker) || !dbKey.slice(sep + marker.length).trim()) return null;
  const candidate = dbKey.slice(0, sep).trim();
  const identity = splitDialogKeyIdentity(candidate);
  return identity?.userId.trim() && identity.dialogId.trim() ? candidate : null;
}
