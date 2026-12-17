// 路径: ai/agent/agentSlice.ts

import type { Agent, AgentRuntimeBinding, ReferenceItem } from "app/types";
import type { AppThunkApi, RootState } from "app/store";

import { write, upsertSSREntity } from "database/dbSlice";
import { AgentUpdateError, agentRequest, agentUpdateFailure, updateAgentRecord } from "database/agentUpdate";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { resolveRecordAuthority } from "database/authority/recordAuthority";
import { pushServerSyncedCredential } from "../chat/agentCredentialSyncClient";
import { createAgentKey } from "database/keys";
import { readAuthorNameSnapshot, withAuthorNameSnapshot } from "ai/agent/publicAgentAuthorName";
import { DataType } from "create/types";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { sanitizeOptionalModelString } from "core/sanitizeModelString";
import { toTrimmedString } from "core/toTrimmedString";
import { asTrimmedString } from "core/trimmedString";
import { isCliProvider } from "./cliProviders";
import { ulid } from "ulid";
import type { FormData as AgentFormData } from "ai/agent/createAgentSchema";
import {
  createFileCredentialBroker,
  type CreateFileCredentialBrokerOptions,
} from "../../agent-runtime/fileCredentialBroker";
import type { CredentialBroker } from "../../agent-runtime/credentialBroker";
import {
  applyAgentSecretMigrationUpdates,
  buildAgentApiKeyCredentialRef,
  migrateAgentSecrets,
} from "../../agent-runtime/migrateAgentSecrets";
import { normalizeAgentRuntimeToolPolicy } from "../../agent-runtime/runtimeToolPolicy";

type AgentCredentialBrokerFactory = (
  options?: CreateFileCredentialBrokerOptions
) => CredentialBroker;

/** Production default: file-backed broker under `$NOLO_HOME/credentials/keys/` (or `~/.nolo/credentials/keys/` when `NOLO_HOME` is unset). */
let createAgentCredentialBroker: AgentCredentialBrokerFactory =
  createFileCredentialBroker;

/**
 * Test-only override for the credential broker factory.
 * Bun's `os.homedir()` ignores `process.env.HOME`, so tests inject a temp homeDir here.
 */
export function setAgentCredentialBrokerFactoryForTests(
  factory: AgentCredentialBrokerFactory | null
): void {
  createAgentCredentialBroker = factory ?? createFileCredentialBroker;
}

const readNonEmptyApiKey = (value: unknown): string => asTrimmedString(value);

/**
 * Move a raw form/record apiKey into the local credential broker.
 * On success the returned record/changes have apiKey stripped (null deletes on patch).
 * Throws when put fails or the secret is not verified in the broker.
 */
const migrateRawApiKeyForAgent = async <T extends Record<string, unknown>>(args: {
  record: T;
  agentKey: string;
  apiKey: string;
  apiKeyRef?: string | null;
  credentialRef?: string | null;
}): Promise<T> => {
  const broker = createAgentCredentialBroker();
  const result = await migrateAgentSecrets({
    agent: {
      key: args.agentKey,
      apiKey: args.apiKey,
      apiKeyRef: args.apiKeyRef,
      credentialRef: args.credentialRef,
    },
    broker,
  });
  const next = applyAgentSecretMigrationUpdates(args.record, result.updates);
  // Successful migration must not leave a raw secret on the record.
  if (readNonEmptyApiKey((next as any).apiKey)) {
    throw new Error(
      "Failed to migrate agent API key into the local credential broker. The raw key was not stripped."
    );
  }
  return next;
};

/** runLlm 参数（通用 LLM 调用） */
interface RunLlmArgs {
  /** Opt-in compact contract; ordinary callers keep string results/errors. */
  summaryCompletion?: boolean;
  /** 直接传入内置 llmConfig，完全不依赖 Agent 数据 */
  llmConfig?: Partial<Agent> & Pick<Agent, "provider" | "model">;
  agentKey?: string;
  /** 兼容旧调用：直接传入 agentConfig，跳过 DB 读取 */
  agentConfig?: Partial<Agent> & Pick<Agent, "provider" | "model">;
  content: unknown;
  isStreaming?: boolean;
  parentMessageId?: string;
  /** 覆盖 Agent 配置中的 system prompt */
  systemPromptOverride?: string;
  /** 覆盖 Agent 配置中的工具列表（tool id 数组） */
  toolsOverride?: string[];
  billingDialogKey?: string;
}

/** runAgent 参数（通用 Agent 调用，多轮工具循环） */
interface RunAgentArgs {
  agentKey: string;
  content: unknown;
  parentMessageId?: string;
  billingDialogKey?: string;
}

// A form-scoped retry handle is never written to the Agent record.
const pendingCreateIds = new WeakMap<object, { owner: string; id: string; usesPerAgentRef: boolean }>();

/** createAgent 参数（新建 Agent） */
interface CreateAgentArgs {
  createAttempt?: object;
  userId: string;
  formData: AgentFormData; // 已通过表单或 Tool 构造的完整数据
  spaceId?: string; // 可选的空间 ID，如果提供，则将 Agent 添加到该空间
}

/** updateAgent 参数（更新 Agent，支持部分字段 patch） */
interface UpdateAgentArgs {
  userId: string;
  agentId: string; // 纯 id（不带 db path 前缀）
  formData: Partial<AgentFormData>; // 允许只传需要修改的字段
  previousAgent?: Partial<Agent>; // UI 编辑时可以传，用来保持公共副本同步
}

const normalizeAgentReferences = (references: any[]): ReferenceItem[] => {
  if (!Array.isArray(references)) return [];
  return references.map((ref) => ({
    dbKey: ref.dbKey || "",
    title: ref.title || "",
    type: ref.type === "page" ? "knowledge" : ref.type || "knowledge",
  }));
};

const normalizeRuntimeToolPolicy = (value: unknown) => {
  const policy = normalizeAgentRuntimeToolPolicy(value);
  if (!policy) return undefined;
  const hasPolicyContent = Boolean(
    policy.mode === "read_only" ||
      policy.blockedToolNames?.length ||
      policy.allowedToolNames?.length ||
      policy.agentTools?.length ||
      policy.runtimeTools?.length ||
      policy.workspace ||
      policy.shell ||
      policy.isolation ||
      policy.git ||
      policy.budget ||
      policy.audit
  );
  return hasPolicyContent ? policy : undefined;
};

/**
 * 创建场景：表单数据 -> 持久化数据（全量）
 */
const processAgentCreateForm = (formData: AgentFormData, userId: string) => {
  const isPublic = !!formData.isPublic;
  const machineId = asTrimmedString((formData as any).machineId);

  const result: any = {
    ...formData,
    // tags: "a, b" -> ["a", "b"]
    tags: formData.tags
      ? formData.tags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      : [],
    // 归一化 references
    references: normalizeAgentReferences(formData.references || []),
    // 非公开时，强制清空白名单，避免脏数据
    whitelist: isPublic ? formData.whitelist || [] : [],
    // allowFork 独立于公开：Space 内的私有 agent 也可被空间成员复制
    allowFork: !!formData.allowFork,
  };

  delete result.machineId;
  result.runtimeToolPolicy = normalizeRuntimeToolPolicy(
    (formData as any).runtimeToolPolicy
  );
  if (!result.runtimeToolPolicy) {
    delete result.runtimeToolPolicy;
  }

  if (formData.apiSource === "cli" && machineId) {
    const binding: AgentRuntimeBinding = {
      ...asRecordOrEmpty(result.runtimeBinding),
      machineId,
      ownerUserId: userId,
    };
    result.runtimeBinding = binding;
  }

  // 防御性 sanitize：把可能来自非表单路径的伪字符串 "undefined"/"null"/"NaN" 清为空
  if ("model" in result) {
    result.model = sanitizeOptionalModelString(result.model);
  }
  if ("provider" in result) {
    result.provider = sanitizeOptionalModelString(result.provider);
  }
  // cliProvider 空串 -> null：schema 是 nullish(picklist(...))，空串会被拒。
  // 与 processAgentUpdateChanges 保持一致，堵住创建路径的同一类 bug。
  if ("cliProvider" in result) {
    const cp = (result as any).cliProvider;
    (result as any).cliProvider = cp || null;
  }

  // 上游一致性收口：若明确指定了合法 cliProvider 且未显式声明非 CLI 来源，自动补齐 apiSource="cli"；
  // 若显式为 platform，清掉残留的 cliProvider/customProviderUrl，避免运行时走错端点分支。
  if (
    isCliProvider((result as any).cliProvider) &&
    result.apiSource !== "platform" &&
    result.apiSource !== "custom"
  ) {
    result.apiSource = "cli";
  } else if (result.apiSource === "platform") {
    result.cliProvider = null;
    result.customProviderUrl = "";
  }

  return result;
};

/**
 * 更新场景：部分表单字段 -> patch changes
 * - 只对传进来的字段做转换 / 归一化
 * - 未出现在 formData 里的字段一律不修改
 */
const processAgentUpdateChanges = (
  data: Partial<AgentFormData>,
  userId: string,
  previousAgent?: Partial<Agent>
) => {
  const changes: any = {};

  // 基本字符串字段
  if ("name" in data) {
    changes.name = String(data.name ?? "").trim();
  }
  if ("model" in data) {
    changes.model = sanitizeOptionalModelString(data.model);
  }
  if ("provider" in data) {
    changes.provider = sanitizeOptionalModelString(data.provider);
  }
  if ("prompt" in data) {
    changes.prompt = (data.prompt ?? "").trim();
  }
  if ("introduction" in data) {
    changes.introduction = (data.introduction ?? "").trim();
  }
  if ("customProviderUrl" in data) {
    changes.customProviderUrl = (data.customProviderUrl ?? "").trim();
  }
  if ("apiKey" in data) {
    changes.apiKey = (data.apiKey ?? "").trim();
  }

  // 简单标志位
  if (data.enableThinking !== undefined) {
    changes.enableThinking = data.enableThinking;
  }
  if ("yolo" in data) {
    changes.yolo =
      data.yolo === null || data.yolo === undefined ? null : Boolean(data.yolo);
  }
  if ("interactiveApproval" in data) {
    changes.interactiveApproval =
      data.interactiveApproval === null || data.interactiveApproval === undefined
        ? null
        : Boolean(data.interactiveApproval);
  }
  if ("hasVision" in data && data.hasVision !== undefined) {
    changes.hasVision = !!data.hasVision;
  }
  if ("apiSource" in data && data.apiSource) {
    changes.apiSource = data.apiSource;
  }
  if ("cliProvider" in data) {
    // 空值写 null（schema 是 nullish(picklist(...))，空串 "" 会被拒）；
    // null 在 patch deepMerge 时删除字段，等价于「此 agent 不用 CLI」。
    changes.cliProvider = (data as any).cliProvider || null;
    if (
      isCliProvider(changes.cliProvider) &&
      changes.apiSource !== "platform" &&
      changes.apiSource !== "custom"
    ) {
      changes.apiSource = "cli";
    }
  }
  if (changes.apiSource === "platform") {
    changes.cliProvider = null;
    changes.customProviderUrl = "";
  } else if (changes.apiSource === "custom") {
    changes.cliProvider = null;
  }
  if ("machineId" in data) {
    const machineId = String((data as any).machineId ?? "").trim();
    
    // Determine effective apiSource: prefer data.apiSource, fall back to previousAgent.apiSource
    const effectiveApiSource = data.apiSource ?? previousAgent?.apiSource;
    
    if (machineId) {
      // Persist runtimeBinding when effective apiSource is 'cli' or undefined
      // undefined = tool/legacy partial update without apiSource context → preserve backward compatibility
      if (effectiveApiSource === "cli" || effectiveApiSource === undefined) {
        const binding: AgentRuntimeBinding = {
          ...asRecordOrEmpty(changes.runtimeBinding),
          machineId,
          ownerUserId: userId,
        };
        changes.runtimeBinding = binding;
      }
      // If apiSource is explicitly non-cli and machineId is supplied, do not create binding
    } else {
      // CLEAR branch: clear runtimeBinding when effectiveApiSource is 'cli' or undefined (backward-compatible)
      if (effectiveApiSource === "cli" || effectiveApiSource === undefined) {
        changes.runtimeBinding = null;
      }
    }
  }
  if ("useServerProxy" in data && data.useServerProxy !== undefined) {
    changes.useServerProxy = !!data.useServerProxy;
  }
  if ("sharingLevel" in data) {
    const sharingLevel = (data as any).sharingLevel;
    if (
      sharingLevel === "default" ||
      sharingLevel === "split" ||
      sharingLevel === "full"
    ) {
      changes.sharingLevel = sharingLevel;
    }
  }

  // greeting / tools 直接透传
  if ("greeting" in data) {
    changes.greeting = data.greeting as any;
  }
  if ("tools" in data) {
    changes.tools = Array.isArray(data.tools) ? data.tools.slice() : [];
  }
  if ("runtimeToolPolicy" in data) {
    const rawRuntimeToolPolicy = (data as any).runtimeToolPolicy;
    changes.runtimeToolPolicy =
      rawRuntimeToolPolicy === null
        ? null
        : normalizeRuntimeToolPolicy(rawRuntimeToolPolicy) ?? null;
  }

  // 数值字段
  const numericKeys: (keyof AgentFormData)[] = [
    "inputPrice",
    "outputPrice",
    "temperature",
    "top_p",
    "frequency_penalty",
    "presence_penalty",
    "max_tokens",
  ];
  numericKeys.forEach((key) => {
    if (key in data) {
      const raw = data[key];
      if (raw === undefined || raw === null) {
        changes[key] = raw as any;
      } else {
        const num = Number(raw as any);
        changes[key] = Number.isNaN(num) ? raw : num;
      }
    }
  });

  // ⚠ 唯一实质改动：reasoning_effort 允许传 null，用于“清空该字段”
  // 原来是：if ("reasoning_effort" in data && data.reasoning_effort) { ... }
  // 这样会把 null 吞掉，无法让后端 patch + deepMerge 删除字段。
  if ("reasoning_effort" in data) {
    changes.reasoning_effort = (data as any).reasoning_effort;
  }

  // tags: string 或 string[]
  if ("tags" in data) {
    const raw = (data as any).tags;
    let arr: string[] = [];
    if (Array.isArray(raw)) {
      arr = raw.map((s) => toTrimmedString(s)).filter(Boolean);
    } else if (typeof raw === "string") {
      arr = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
    changes.tags = arr;
  }

  // references
  if ("references" in data) {
    changes.references = normalizeAgentReferences(
      ((data.references as any) || []) as any[]
    );
  }

  // whitelist + isPublic
  if ("whitelist" in data) {
    changes.whitelist = (data.whitelist as string[]) || [];
  }

  if ("allowFork" in data) {
    changes.allowFork = !!data.allowFork;
  }

  if ("avatarFileId" in data) {
    // 头像 file id：空字符串/null 视为清空，否则写入新值
    const raw = (data as any).avatarFileId;
    changes.avatarFileId = raw ? String(raw).trim() : null;
  }

  if ("isPublic" in data) {
    changes.isPublic = !!data.isPublic;
    if (!changes.isPublic) {
      // 一旦改为私有，强制清空白名单
      changes.whitelist = [];
    }
  }

  for (const key of Object.keys(changes)) {
    if ((data as any)[key] === null) changes[key] = null;
  }
  return changes;
};

class RejectedAgentOperation {
  constructor(readonly payload: unknown) {}
}

type AgentOperationContext = AppThunkApi & {
  signal: AbortSignal;
  rejectWithValue: (payload: unknown) => RejectedAgentOperation;
};

type OperationError = Partial<Record<"name" | "message" | "stack" | "code", string>>;

function serializeOperationError(error: unknown): OperationError {
  if (!error || typeof error !== "object") return { message: String(error || "Rejected") };
  const serialized: OperationError = {};
  const record = asRecordOrEmpty(error);
  for (const key of ["name", "message", "stack", "code"] as const) {
    if (typeof record[key] === "string") serialized[key] = record[key];
  }
  return serialized;
}

// Bridge native async operations to the existing thunk dispatch contract. The
// dispatch promise resolves to a lifecycle result; only unwrap() rejects.
function agentOperation<Arg, Result>(
  name: string,
  execute: (arg: Arg, context: AgentOperationContext) => Promise<Result>,
) {
  return (arg: Arg, { signal: externalSignal }: { signal?: AbortSignal } = {}) =>
    (dispatch: any, getState: () => any, extra?: any) => {
      // Middleware can expose unknown state/extra types; keep that boundary
      // broad and give the operation body the app's thunk context.
      const thunkApi: AppThunkApi = { dispatch, getState, extra };
      const controller = new AbortController();
      const { signal } = controller;
      const requestId = ulid();
      const meta = { arg, requestId };
      const type = `agent/${name}`;
      let abortReason: string | undefined;
      const abort = (reason?: string) => { abortReason = reason; controller.abort(); };
      const onExternalAbort = () => abort("External signal was aborted");
      if (externalSignal?.aborted) onExternalAbort();
      else externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

      const promise = (async () => {
        let onAbort: (() => void) | undefined;
        let action;
        try {
          if (signal.aborted) {
            throw { name: "ConditionError", message: "Aborted due to condition callback returning false." };
          }
          const aborted = new Promise<never>((_, reject) => {
            onAbort = () => reject({ name: "AbortError", message: abortReason || "Aborted" });
            signal.addEventListener("abort", onAbort, { once: true });
          });
          dispatch({ type: `${type}/pending`, payload: undefined, meta: { ...meta, requestStatus: "pending" } });
          const payload = await Promise.race([aborted, execute(arg, {
            ...thunkApi, signal,
            rejectWithValue: (value) => new RejectedAgentOperation(value),
          }).then((value) => {
            if (value instanceof RejectedAgentOperation) throw value;
            return value as Exclude<Result, RejectedAgentOperation>;
          })]);
          action = { type: `${type}/fulfilled`, payload, meta: { ...meta, requestStatus: "fulfilled" as const } };
        } catch (failure) {
          const payload = failure instanceof RejectedAgentOperation ? failure.payload : undefined;
          const error = serializeOperationError(failure instanceof RejectedAgentOperation ? "Rejected" : failure);
          action = { type: `${type}/rejected`, payload, error, meta: {
            ...meta, requestStatus: "rejected" as const, rejectedWithValue: Boolean(payload),
            aborted: error.name === "AbortError", condition: error.name === "ConditionError",
          } };
        } finally {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          externalSignal?.removeEventListener("abort", onExternalAbort);
        }
        dispatch(action);
        return action;
      })();
      return Object.assign(promise, {
        arg, requestId, abort,
        unwrap: () => promise.then((action) => {
          if (action.meta.requestStatus === "fulfilled") return action.payload as Exclude<Result, RejectedAgentOperation>;
          if (action.meta.rejectedWithValue) throw action.payload;
          throw action.error;
        }),
      });
    };
}

/**
 * 通用 LLM 调用（不带 Agent 上下文 / 历史）
 */
export const runLlm = agentOperation("runLlm", async (args: RunLlmArgs, thunkApi) => {
  const overrides: Record<string, any> = {};
  if (args.systemPromptOverride !== undefined) overrides.prompt = args.systemPromptOverride;
  if (args.toolsOverride !== undefined) overrides.tools = args.toolsOverride;
  const { _executeModel } = await import("ai/agent/_executeModel");
  return _executeModel(
    {
      isStreaming: args.isStreaming ?? false,
      withAgentContext: false,
      withChatHistory: false,
      agentConfigOverrides: Object.keys(overrides).length ? overrides : undefined,
    },
    args,
    thunkApi
  );
});

/**
 * 通用 Agent 调用（带 Agent 上下文，多轮工具循环）
 *
 * 使用客户端 runAgentClientLoop：
 * - 每轮调用 LLM（非流式）
 * - 遇到 tool_calls 时通过 findToolExecutor 本地执行工具
 * - 循环直到无工具调用或触发其他运行时停止条件
 */
export const runAgent = agentOperation("runAgent", async (args: RunAgentArgs, thunkApi) => {
  const { runAgentClientLoop } = await import("ai/agent/runAgentClientLoop");
  const { content: loopContent, toolCallCount } = await runAgentClientLoop(
    {
      agentKey: args.agentKey,
      content: args.content,
      parentMessageId: args.parentMessageId,
      billingDialogKey: args.billingDialogKey,
    },
    thunkApi
  );
  return loopContent;
});

/**
 * 聊天轮次流式 Agent 调用
 */
export const streamAgentChatTurn = agentOperation("streamAgentChatTurn", async (args: any, thunkApi) => {
  const { streamAgentChatTurnHandler } = await import("ai/agent/streamAgentChatTurn");
  return streamAgentChatTurnHandler(args, thunkApi);
});

/**
 * 创建 Agent：
 * - 写入用户私有路径
 * - 如 isPublic=true，则同时写入公共路径
 * - 返回完整 Agent 对象（包含 id / meta 字段）
 */
export const createAgent = agentOperation(
  "createAgent",
  async ({ userId, formData, spaceId, createAttempt }: CreateAgentArgs, thunkApi) => {
    const effectiveUserId = asOptionalTrimmedString(userId) ?? "local";
    const processed = processAgentCreateForm(formData, effectiveUserId);

    const now = Date.now();
    const previous = createAttempt && pendingCreateIds.get(createAttempt);
    const pending = previous?.owner === effectiveUserId ? previous : {
      owner: effectiveUserId, id: ulid(), usesPerAgentRef: false,
    };
    pending.usesPerAgentRef ||= formData.credentialSynced === true;
    if (createAttempt) pendingCreateIds.set(createAttempt, pending);
    const { id } = pending;

    const privateKey = createAgentKey.private(effectiveUserId, id);
    const publicKey = createAgentKey.public(id);

    let agent: Agent = {
      ...(processed as any),
      id,
      type: DataType.AGENT,
      userId: effectiveUserId,
      createdAt: now,
      updatedAt: now,
      dialogCount: 0,
      messageCount: 0,
      tokenCount: 0,
      spaceId: spaceId, // 记录 spaceId
    };

    // Local agents must stay private and never write a public copy.
    if (effectiveUserId === "local") {
      agent.isPublic = false;
    }

    try {
      const { localFirstLog } = await import("app/localFirst/localFirstLog");
      localFirstLog("agent.create.start", {
        owner: effectiveUserId,
        hasRawApiKey: Boolean(readNonEmptyApiKey((agent as any).apiKey)),
        hasSpace: Boolean(spaceId),
      });
    } catch {
      /* diagnostics best-effort */
    }

    // Local-first: raw apiKey → credential broker before any DB write.
    // OAuth apiKeyRef (chatgpt/xai/antigravity) is preserved by migrate when set.
    const createRawApiKey = readNonEmptyApiKey((agent as any).apiKey);
    if (createRawApiKey) {
      agent = (await migrateRawApiKeyForAgent({
        record: agent as any,
        agentKey: privateKey,
        apiKey: createRawApiKey,
        apiKeyRef: (agent as any).apiKeyRef,
        credentialRef: pending.usesPerAgentRef ? buildAgentApiKeyCredentialRef(privateKey) : agent.credentialRef,
      })) as Agent;
    }

    // Keep the key in the device broker even if the cloud write fails. Do not
    // publish an Agent with a sync marker until the per-Agent copy is confirmed.
    if (agent.credentialSynced === true) {
      const ctx = getRuntimeServerContext(thunkApi.getState() as RootState);
      const ref = agent.credentialRef;
      if (!createRawApiKey || !ctx.currentServer || !ctx.currentToken || !ref?.startsWith("api-key:") ||
          !await pushServerSyncedCredential(
            { currentServer: ctx.currentServer, authToken: ctx.currentToken }, ref, createRawApiKey,
          )) {
        throw new Error("agent_credential_sync_failed");
      }
    }

    // 写入私有副本
    await thunkApi
      .dispatch(
        write({
          data: agent,
          customKey: privateKey,
          userId: effectiveUserId,
        })
      )
      .unwrap();

    // 如需公开，再写入公共副本。
    // 公开副本是 explore 列表/创作者目录的唯一数据源，服务端不做用户资料 join，
    // 所以在这里把作者名快照写进记录（authorName，见 publicAgentAuthorName.ts）。
    if (agent.isPublic) {
      const authorName = await readAuthorNameSnapshot(
        (thunkApi.extra as any)?.db,
        effectiveUserId
      );
      await thunkApi
        .dispatch(
          write({
            data: withAuthorNameSnapshot(agent as any, authorName),
            customKey: publicKey,
            userId: effectiveUserId,
          })
        )
        .unwrap();
    }

    try {
      const { localFirstLog } = await import("app/localFirst/localFirstLog");
      localFirstLog("agent.create.done", {
        owner: effectiveUserId,
        key: privateKey,
        hasCredentialRef: Boolean(
          typeof (agent as any).credentialRef === "string" &&
            (agent as any).credentialRef.trim(),
        ),
        hasRawApiKey: Boolean(readNonEmptyApiKey((agent as any).apiKey)),
        isPublic: Boolean(agent.isPublic),
      });
    } catch {
      /* diagnostics best-effort */
    }

    if (createAttempt) pendingCreateIds.delete(createAttempt);
    return agent;
  }
);

// 旧快照只能辅助凭据迁移，不能作为持久化基底；否则会覆盖服务端较新的模型。
export const updateAgent = agentOperation(
  "updateAgent",
  async (
    { userId, agentId, formData, previousAgent }: UpdateAgentArgs,
    thunkApi
  ) => {
    const effectiveUserId = asOptionalTrimmedString(userId) ?? "local";
    const normalizedAgentId = (() => {
      const raw = agentId.trim();
      if (raw.startsWith("agent-")) {
        const parts = raw.split("-");
        if (parts.length >= 3) return parts.slice(2).join("-");
      }
      return raw;
    })();

    const privateKey = createAgentKey.private(effectiveUserId, normalizedAgentId);
    const publicKey = createAgentKey.public(normalizedAgentId);

    let changes = processAgentUpdateChanges(formData || {}, effectiveUserId, previousAgent);

    // Local-first: raw apiKey in the patch → broker, then strip from changes.
    const updateRawApiKey = readNonEmptyApiKey((changes as any).apiKey);
    if (updateRawApiKey) {
      const formAny = (formData || {}) as any;
      const migrated = await migrateRawApiKeyForAgent({
        record: { ...changes } as Record<string, unknown>,
        agentKey: privateKey,
        apiKey: updateRawApiKey,
        apiKeyRef:
          formAny.apiKeyRef ??
          (previousAgent as any)?.apiKeyRef ??
          (changes as any).apiKeyRef,
        credentialRef:
          formAny.credentialRef ??
          (previousAgent as any)?.credentialRef ??
          (changes as any).credentialRef,
      });
      changes = migrated as typeof changes;
      // Explicit null so patch deepMerge deletes any prior raw apiKey field.
      if (!readNonEmptyApiKey((changes as any).apiKey)) {
        (changes as any).apiKey = null;
      }
    }

    try {
      const state = thunkApi.getState() as RootState;
      const context = getRuntimeServerContext(state);
      const { currentServer } = context;
      const db = (thunkApi.extra as any)?.db;
      const localOnly = effectiveUserId === "local";
      const authority = resolveRecordAuthority({ dbKey: privateKey, currentServer,
        currentUserId: effectiveUserId, userAuthorityRegistry: context.userAuthorityRegistry });
      const server = authority.authorityServer ?? currentServer ?? "";
      if (!server && !localOnly) throw new AgentUpdateError({ kind: "network", code: "missing_server",
        message: "未连接服务端，未确认保存结果" });
      const saved = await updateAgentRecord({ server, state, dbKey: privateKey, changes, localDb: db });
      // 私有成功后立即刷新 UI；公共失败不能把 UI 回滚成旧快照。
      const entity = { ...saved, dbKey: privateKey };
      thunkApi.dispatch(upsertSSREntity(entity));
      try {
        // 本地记录由 updateAgentRecord 唯一持久化；这里只缓存远端结果。
        if (db && !localOnly) await db.put(privateKey, saved);
      } catch (error) {
        throw new AgentUpdateError({ ...agentUpdateFailure(error), kind: "conflict", code: "local_cache_failed",
          privateSaved: true, agent: saved, message: "私有记录已保存，本地缓存更新失败；请勿重新提交整次编辑" });
      }
      try {
        if (!localOnly && saved.isPublic) {
          const authorName = await readAuthorNameSnapshot(db, effectiveUserId);
          const projection = withAuthorNameSnapshot({ ...saved, id: normalizedAgentId,
            type: saved.type || DataType.AGENT, userId: effectiveUserId }, authorName);
          await agentRequest(server, state, "write", "POST", {
            data: projection, customKey: publicKey, userId: effectiveUserId,
          });
        } else if (!localOnly && Object.hasOwn(changes, "isPublic") && changes.isPublic === false) {
          // 仅明确取消公开时撤下公共副本，陈旧 previousAgent.isPublic 不参与判断。
          try {
            await agentRequest(server, state, `delete/${encodeURIComponent(publicKey)}`, "DELETE");
          } catch (error) {
            if (!(error instanceof AgentUpdateError && error.status === 404)) throw error;
          }
        }
      } catch (error) {
        throw new AgentUpdateError({ ...agentUpdateFailure(error), code: "public_sync_failed",
          privateSaved: true, agent: saved, message: "私有记录已保存，公共副本同步失败；请勿重新提交整次编辑" });
      }
      return saved as Agent;
    } catch (error) {
      return thunkApi.rejectWithValue(agentUpdateFailure(error));
    }
  }
);
