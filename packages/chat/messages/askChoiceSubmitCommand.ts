/**
 * ask_user 显式提交 command（Web / RN 共用的事务式发送闸门）。
 *
 * 修复 Luna HIGH finding「持久化未完成时就发送」：
 * - `persist` 必须 await（宿主 await write(dbKey).unwrap()）；pending 期间绝不 send；
 * - persist resolve 后才调用 send（真正的「持久化成功 → 发送」）；
 * - persist reject → 不 send，返回 `persist-failed` 供面板展示错误并保持可重试；
 * - in-flight 去重：提交进行中重复调用 submit 返回同一 Promise（双击只算一次）；
 *   完成后闸门重开，失败重试是合法的新一趟。
 *
 * 纯依赖注入（persist/send 均由面板提供），可用 mock Promise gate 做真实
 * 异步行为测试（见 askChoiceSubmitCommand.test.ts），不依赖 DOM/RN 环境。
 *
 * 选项提交使用组件闸门；卡片的原生发送按钮使用下方独立的共享提交闸门，
 * 保证持久化复核与写入在同一个跨标签锁内完成。
 */

import {
  type AskChoiceResolution,
  buildAskChoiceResolution,
} from "./askChoicePersistence";

/** 与 `ai/tools/askChoiceState` 的 AskChoiceResult 结构对齐（保持本模块无跨包类型依赖）。 */
export type AskChoiceSubmittedResult =
  | { kind: "submitted"; answers: AskChoiceResolution["answers"] }
  | { kind: "cancelled" };

export type AskChoiceSubmitOutcome =
  | { status: "sent" }
  | { status: "persist-failed"; error: unknown }
  | { status: "skipped"; reason: "already-in-flight" | "already-submitted" | "invalid" | "cancelled" };

export interface AskChoiceSubmitDeps {
  /** 持久化 resolution（宿主：await write(dbKey).unwrap() + updateToolMessage）。 */
  persist: (resolution: AskChoiceResolution) => Promise<void>;
  /** 持久化成功后调用一次：发送下一轮 user turn。 */
  send: (userMessage: string) => void;
}

export interface AskChoiceSubmitCommand {
  /**
   * 提交一趟「持久化 → 发送」。in-flight 期间重复调用返回同一 Promise（去重）。
   * 返回 outcome 供面板决定冻结为只读（sent）还是展示错误并可重试（persist-failed）。
   */
  submit<TResult extends AskChoiceSubmittedResult, TQuestions>(input: {
    result: TResult;
    questions: TQuestions[];
    buildUserMessage: (result: TResult, questions: TQuestions[]) => string | null;
  }): Promise<AskChoiceSubmitOutcome>;
  /** 是否有未完成的提交（面板据此禁用重复点击）。 */
  isSubmitting(): boolean;
}

/**
 * 一趟提交的输入：要么是待持久化载荷 + 发送文案，要么显式跳过。
 * `prepare` 在闸门入口同步求值一次，in-flight 期间不会被重算。
 */
export type PersistBeforeSendPlan<TPrepared> =
  | { kind: "ready"; prepared: TPrepared; userMessage: string }
  | { kind: "skipped"; reason: "invalid" | "cancelled" };

export interface PersistBeforeSendGateDeps<TPrepared> {
  /** 持久化载荷（宿主：await write(dbKey).unwrap() 等）；reject 时不发送。 */
  persist: (prepared: TPrepared) => Promise<void>;
  /** 持久化成功后调用一次：发送下一轮 user turn。 */
  send: (userMessage: string) => void;
}

export interface PersistBeforeSendGate<TPrepared> {
  submit(prepare: () => PersistBeforeSendPlan<TPrepared>): Promise<AskChoiceSubmitOutcome>;
  isSubmitting(): boolean;
}

/**
 * 单航班 persist-before-send：persist pending/reject 期间绝不 send；
 * in-flight 重复调用返回同一 Promise（只 persist 一次、只 send 一次）。
 */
export function createPersistBeforeSendGate<TPrepared>(
  deps: PersistBeforeSendGateDeps<TPrepared>,
): PersistBeforeSendGate<TPrepared> {
  let inFlight: Promise<AskChoiceSubmitOutcome> | null = null;

  const run = async (prepare: () => PersistBeforeSendPlan<TPrepared>): Promise<AskChoiceSubmitOutcome> => {
    const plan = prepare();
    if (plan.kind === "skipped") return { status: "skipped", reason: plan.reason };
    try {
      // 关键 gate：persist pending/reject 期间绝不 send。
      await deps.persist(plan.prepared);
    } catch (error) {
      return { status: "persist-failed", error };
    }
    deps.send(plan.userMessage);
    return { status: "sent" };
  };

  return {
    submit(prepare) {
      if (inFlight) return inFlight;
      const current = run(prepare);
      inFlight = current.finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    isSubmitting: () => inFlight !== null,
  };
}

export function createAskChoiceSubmitCommand(
  deps: AskChoiceSubmitDeps,
): AskChoiceSubmitCommand {
  const gate = createPersistBeforeSendGate<AskChoiceResolution>({
    persist: deps.persist,
    send: deps.send,
  });

  return {
    submit(input) {
      return gate.submit((): PersistBeforeSendPlan<AskChoiceResolution> => {
        if (input.result.kind !== "submitted") {
          return { kind: "skipped", reason: "cancelled" };
        }
        const resolution = buildAskChoiceResolution(input.result, input.questions);
        const userMessage = input.buildUserMessage(input.result, input.questions);
        if (!resolution || !userMessage) {
          return { kind: "skipped", reason: "invalid" };
        }
        return { kind: "ready", prepared: resolution, userMessage };
      });
    },
    isSubmitting: gate.isSubmitting,
  };
}

/** Serialize the card's read/check/write across views and same-origin browser tabs. */
const interactionSends = new Map<string, Promise<AskChoiceSubmitOutcome>>();

export function submitInteractionSend(
  sourceMessageKey: string,
  actionId: string,
  submit: () => Promise<AskChoiceSubmitOutcome>,
): Promise<AskChoiceSubmitOutcome> {
  const key = JSON.stringify([sourceMessageKey, actionId]);
  const existing = interactionSends.get(key);
  if (existing) return existing;
  const pending = Promise.resolve().then(async () => {
    const locks = globalThis.navigator?.locks;
    if (!locks) return { status: "persist-failed", error: new Error("Cross-tab Web Locks unavailable") } as const;
    return locks.request(`nolo:interaction-send:${key}`, submit);
  }).catch((error): AskChoiceSubmitOutcome => ({ status: "persist-failed", error }))
    .finally(() => interactionSends.delete(key));
  interactionSends.set(key, pending);
  return pending;
}
