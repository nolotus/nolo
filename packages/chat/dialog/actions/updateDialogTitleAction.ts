// chat/dialogs/updateDialogTitleAction.ts

import { runLlm } from "ai/agent/agentSlice";
import { isInternalNoticeMessage } from "ai/agent/dispatchIntent";
import type { RootState } from "app/store";
import { selectIdentityUserId } from "identity/selectors";
import {
  updateContentTitle,
} from "create/space/content/contentThunks";
import { normalizeSpaceId } from "create/space/spaceKeys";
import { patch, selectById } from "database/dbSlice";
import { extractCustomId } from "core/prefix";
import { asTrimmedString } from "core/trimmedString";
import { selectAllMsgs } from "../../messages/messageSlice";
import { serializeMessageContent } from "../../messages/messageContent";
import { isAssistantToolStub } from "../../messages/web/assistantReplyPendingState";
import {
  BUILTIN_DIALOG_LLM_FALLBACK_MODEL,
  BUILTIN_TITLE_LLM_CONFIG,
} from "./builtinDialogLlm";
import { redactTextForAuxLlm } from "./redactForAuxLlm";
import {
  shouldUpdateTitle,
} from "./updateDialogTitlePolicy";
import {
  buildDialogFallbackTitleFromMessages,
  normalizeDialogTitle,
  resolveDialogTitle,
} from "../dialogTitle";

// --- 常量 ---
const MAX_MESSAGES_FOR_CONTEXT = 8;
const MAX_MESSAGE_CHARS_FOR_TITLE = 300;

const dedupeById = <T extends { id?: string }>(messages: T[]) => {
  const seen = new Set<string>();
  return messages.filter((message) => {
    const id = typeof message.id === "string" ? message.id : "";
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const getMessageContextForTitle = (
  state: RootState,
  dialogKey: string,
  selectAllMessages: typeof selectAllMsgs = selectAllMsgs
) => {
  const allMsgs = selectAllMessages(state, extractCustomId(dialogKey));

  const flattened = Array.isArray(allMsgs)
    ? typeof (allMsgs as any).flat === "function"
      ? (allMsgs as any).flat()
      : (allMsgs as any).reduce(
        (acc: any[], cur: any) => acc.concat(cur),
        []
      )
    : [];

  const normalized = flattened
    .filter(
      (msg: any) =>
        msg?.role !== "tool" &&
        !isAssistantToolStub(msg) &&
        !(msg?.role === "user" && isInternalNoticeMessage(msg))
    )
    .map((msg: any) => {
      const textContent = serializeMessageContent(msg?.content, "[图片]");
      if (!textContent) return null;

      return {
        ...msg,
        content: textContent as string, // 之后只会用到 role + content
      };
    })
    .filter(Boolean) as Array<{ id?: string; role: any; content: string }>;

  const earlyUserTurns = normalized.filter((msg) => msg.role === "user").slice(0, 2);
  const recentTurns = normalized.slice(-6);

  return dedupeById([...earlyUserTurns, ...recentTurns]).slice(
    0,
    MAX_MESSAGES_FOR_CONTEXT
  );
};

type UpdateDialogTitleDeps = {
  runLlmAction?: typeof runLlm;
  patchAction?: typeof patch;
  selectDialogById?: typeof selectById;
  selectAllMessages?: typeof selectAllMsgs;
  updateSpaceContentTitle?: typeof updateContentTitle;
  selectCurrentUserId?: typeof selectIdentityUserId;
};

type UpdateDialogTitleArgs = {
  dialogKey: string;
  /** Optional agent config from the completing turn (local-first title skip). */
  agentConfig?: {
    userId?: unknown;
    credentialRef?: unknown;
    useServerProxy?: unknown;
  } | null;
};

/**
 * Logged-out local Agent/dialog turns must not call the platform-proxy title LLM
 * (avoids unauthenticated 403). Authenticated platform title path stays intact.
 */
export const shouldSkipPlatformTitleLlm = (args: {
  currentUserId?: string | null;
  dialogKey: string;
  dialogConfig?: { userId?: unknown } | null;
  agentConfig?: UpdateDialogTitleArgs["agentConfig"];
}): boolean => {
  const current = asTrimmedString(args.currentUserId);
  const loggedOut = !current || current === "local";
  if (!loggedOut) return false;

  const dialogUserId = asTrimmedString(args.dialogConfig?.userId);
  const agentUserId = asTrimmedString(args.agentConfig?.userId);
  const hasLocalCredentialRef =
    typeof args.agentConfig?.credentialRef === "string" &&
    args.agentConfig.credentialRef.trim().length > 0;
  const dialogKey = typeof args.dialogKey === "string" ? args.dialogKey : "";

  return (
    dialogUserId === "local" ||
    agentUserId === "local" ||
    hasLocalCredentialRef ||
    dialogKey.startsWith("dialog-local-")
  );
};

// --- 异步 Thunk Action ---
export const updateDialogTitleActionWithDeps = async (
  args: UpdateDialogTitleArgs,
  thunkApi: { dispatch: any; getState: () => any; extra: any },
  deps: UpdateDialogTitleDeps = {}
) => {
  const {
    runLlmAction = runLlm,
    patchAction = patch,
    selectDialogById = selectById,
    selectAllMessages = selectAllMsgs,
    updateSpaceContentTitle = updateContentTitle,
    selectCurrentUserId = selectIdentityUserId,
  } = deps;
  const { dialogKey, agentConfig } = args;
  const { dispatch, getState } = thunkApi;
  const state = getState() as RootState;

  const dialogConfig = selectDialogById(state, dialogKey);
  if (
    !dialogConfig ||
    !shouldUpdateTitle(dialogConfig.createdAt, dialogConfig.updatedAt, new Date(), {
      titleSource: dialogConfig.titleSource,
      titleUpdatedAt: dialogConfig.titleUpdatedAt,
    })
  ) {
    return dialogConfig;
  }

  const messageContext = getMessageContextForTitle(state, dialogKey, selectAllMessages);
  if (messageContext.length === 0) {
    return dialogConfig;
  }

  const fallbackTitle =
    buildDialogFallbackTitleFromMessages(messageContext) ||
    `Conversation on ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date())}`;

  let generatedTitle: unknown = "";
  let generatedByLlm = false;
  const currentUserId = selectCurrentUserId(state as any) as string | null | undefined;
  if (
    !shouldSkipPlatformTitleLlm({
      currentUserId,
      dialogKey,
      dialogConfig,
      agentConfig,
    })
  ) {
    const content = JSON.stringify(
      messageContext.map((msg) => ({
        role: msg.role,
        content: redactTextForAuxLlm(msg.content, MAX_MESSAGE_CHARS_FOR_TITLE),
      }))
    );
    const runTitleLlm = (llmConfig: Parameters<typeof runLlm>[0]["llmConfig"]) =>
      (dispatch as any)(
        runLlmAction({
          llmConfig,
          content,
          billingDialogKey: dialogKey,
          systemPromptOverride: (llmConfig as any).prompt,
        })
      ).unwrap();

    const hasUsableTitle = (value: unknown): value is string =>
      normalizeDialogTitle(value).length > 0;

    // 主模型 mimo-v2.6-flash；请求失败（网络异常 / 非 2xx / 空结果）时用同一份
    // content/prompt 换 deepseek-flash 重试一次。web 路径的请求构造经
    // resolveClientWire 按模型选 wire，deepseek-flash 的 Responses 线可原样复用。
    // 两次都失败保持 generatedTitle 为空 → resolveDialogTitle 落到 fallbackTitle。
    try {
      generatedTitle = await runTitleLlm(BUILTIN_TITLE_LLM_CONFIG);
    } catch {
      generatedTitle = "";
    }
    if (!hasUsableTitle(generatedTitle)) {
      try {
        generatedTitle = await runTitleLlm({
          ...BUILTIN_TITLE_LLM_CONFIG,
          model: BUILTIN_DIALOG_LLM_FALLBACK_MODEL,
        });
      } catch {
        generatedTitle = "";
      }
    }
    if (hasUsableTitle(generatedTitle)) {
      generatedByLlm = true;
    }
  }

  // Re-read latest dialog state after async LLM round-trip to avoid TOCTOU
  // race overwriting a manual rename or a newer turn's title update.
  const latestDialog = selectDialogById(getState() as RootState, dialogKey);
  if (
    latestDialog?.titleSource === "manual" ||
    (latestDialog &&
      latestDialog.titleUpdatedAt !== dialogConfig.titleUpdatedAt)
  ) {
    return latestDialog;
  }

  const title = resolveDialogTitle(generatedTitle, fallbackTitle);

  const spaceId =
    dialogConfig?.spaceId && normalizeSpaceId(dialogConfig.spaceId);
  if (spaceId) {
    (dispatch as any)((updateSpaceContentTitle as any)({ spaceId, contentKey: dialogKey, title }));
  }

  const changes: Record<string, unknown> = generatedByLlm
    ? {
        title,
        titleSource: "auto",
        titleUpdatedAt: new Date().toISOString(),
      }
    : { title };

  return await (dispatch as any)(
    patchAction({ dbKey: dialogKey, changes })
  ).unwrap();
};

export const updateDialogTitleAction = async (
  args: UpdateDialogTitleArgs,
  thunkApi: { dispatch: any; getState: () => any; extra: any }
) =>
  updateDialogTitleActionWithDeps(args, thunkApi);
