import { toErrorMessage } from "core/errorMessage";
import { validateUnattendedCharterPreflight } from "../../agent-runtime/unattendedCharter";
import { isSupportedDialogId } from "core/dialogKeyIdentity";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { extractConversationLinks, renderConversationLinks } from "./conversationLinks";
import type { ConversationLinksTarget } from "./conversationLinks";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { DEFAULT_NOLO_SERVER_URL } from "../defaultServer";
import {
  parseUserIdFromAuthToken,
  resolveAuthToken,
} from "../cliEnvHelpers";
import {
  DEFAULT_TUI_AGENT_KEY,
  resolveCatalogPlatformAgents,
} from "./agentCatalog";
import { resolveAgentSwitchTarget } from "./agentPicker";
import { detectFileReferences, detectSubmittedImagePaths, summarizeAttachment, fileUriToPath, isWslEnvironment, mapWindowsPathToWsl, resolveImageSource } from "./pasteImage";
import { detectSubmittedMediaPaths, parseTranscribeArgs } from "./mediaAttachment";
import { classifyMediaPath } from "../../ai/transcription/mediaPreprocess";
import { parseCliLocale, setCliLocale, t } from "./i18n";
import { renderRecentDiagnostics } from "./recentDiagnostics";
import {
  getActiveThemeName,
  setActiveThemeName,
  getActiveThemeMode,
  setActiveBrightness,
  THEME_PALETTES,
  themeText,
} from "./theme";
import {
  resolveAgentContextWindow,
  resolveAgentModelIdentity,
} from "../client/tokenUsage";
import { estimateDefaultCliContextTokens } from "../client/estimateCliContext";
import { TUI_RESPONSE_VIEWPORT } from "./responseViewport";
import { getProcessRegistry } from "../../agent-runtime/processRegistry";
import { listRunRecords } from "../agentRunControl";
import { ulid } from "ulid";
import { renderContextPanel, renderCreditsDebug, renderCreditsSummary, renderKnownAgents, renderTuiHelp } from "./sessionRender";
import { isLikelySlashCommand, SLASH_COMMANDS, stripImageTokens } from "./sessionInput";
import { resolveBuiltinSkillEntry } from "ai/skills/builtinSkillRegistry";
import { formatSkillSlashReference } from "../../agent-runtime/skillSlashReference";
import type { WorkingModeSkillSlug } from "ai/skills/workingModeSkills";
import { resolveCliColorEnabled } from "../client/terminalStyles";
import { resolveAuthGuidanceState } from "../client/authGuidance";
import type { TuiState, TuiInputResult, ThinkingDisplayMode } from "./sessionTypes";

export { DEFAULT_TUI_AGENT_KEY };
export const DEFAULT_TUI_SERVER_URL = DEFAULT_NOLO_SERVER_URL;

type EnvLike = Record<string, string | undefined>;

/**
 * Resolve the thinking display from the hidden env fallback.
 * Only an explicit hide/false/0 silences reasoning; anything else
 * (including an unset variable) keeps the built-in default `show`.
 */
export function resolveThinkingDisplayMode(
  env: EnvLike = process.env,
): ThinkingDisplayMode {
  const raw = (env.NOLO_CLI_THINKING ?? "").trim().toLowerCase();
  return raw === "hide" || raw === "false" || raw === "0" ? "hide" : "show";
}

export function createInitialTuiState(env: EnvLike = process.env): TuiState {
  const agentKey =
    asOptionalTrimmedString(env.NOLO_AGENT) ?? DEFAULT_TUI_AGENT_KEY;
  const agentName = asOptionalTrimmedString(env.NOLO_AGENT_NAME) ?? "nolo";
  const cwd = (
    asOptionalTrimmedString(env.NOLO_CWD) ?? process.cwd()
  ).replace(/\/+$/, "");
  const runtimeMode =
    env.NOLO_RUNTIME_MODE === "local" || env.NOLO_RUNTIME_MODE === "server"
      ? env.NOLO_RUNTIME_MODE
      : "auto";
  const dialogId = asOptionalTrimmedString(env.NOLO_DIALOG_ID);
  const dialogOwnerId =
    parseUserIdFromAuthToken(
      resolveAuthToken(env, ["BENCHMARK_AUTH_TOKEN"])
    ) || undefined;
  const dialogEnvValue = asOptionalTrimmedString(env.NOLO_DIALOG);
  const explicitDialogKey =
    asOptionalTrimmedString(env.NOLO_DIALOG_KEY) ??
    (dialogEnvValue?.startsWith("dialog-") ? dialogEnvValue : undefined);

  const resolvedIdentity = resolveAgentModelIdentity({
    agentKey,
    agentName,
    model: asOptionalTrimmedString(env.NOLO_AGENT_MODEL),
  });

  return {
    agentKey,
    agentName,
    ...(resolvedIdentity.model ? { agentModel: resolvedIdentity.model } : {}),
    dialogId,
    // TUI 会话身份：进程启动 mint 一次，跨轮稳定；owner-required 契约的
    // origin.sessionId 权威来源（dialogId 会随 /new、续聊、picker 变化）。
    sessionId: `session-${ulid()}`,
    dialogKey:
      explicitDialogKey ??
      (dialogId && dialogOwnerId
        ? `dialog-${dialogOwnerId}-${dialogId}`
        : undefined),
    dialogOwnerId,
    dialogLabel: dialogEnvValue ?? "new",
    profileName: asOptionalTrimmedString(env.NOLO_PROFILE) ?? "local",
    showAuthGuidance: resolveAuthGuidanceState(env).guidanceNeeded,
    serverUrl: (env.NOLO_SERVER || env.BASE_URL || DEFAULT_TUI_SERVER_URL).replace(
      /\/+$/,
      ""
    ),
    cliVersion: asOptionalTrimmedString(env.NOLO_CLI_VERSION),
    cwd,
    attachedDocs: [],
    attachedSkills: [],
    attachedImages: [],
    runtimeMode,
    modeLabel:
      asOptionalTrimmedString(env.NOLO_CLI_STATUS_MODE) ?? runtimeMode,
    userLanguage: asOptionalTrimmedString(env.NOLO_LANG),
    gitStatus: undefined,
    thinkingDisplay: resolveThinkingDisplayMode(env),
    // 持久化的授权桶落成 NOLO_PERMISSION_GRANTS（如 "local,remote"）；
    // 缺失即两桶都未授权（逐次询问）。
    permissionGrants: parsePermissionGrants(env.NOLO_PERMISSION_GRANTS),
    contextWindow: resolveAgentContextWindow({ agentKey, agentName }),
    estimatedContextTokens: estimateDefaultCliContextTokens({
      cwd,
      agentKey,
      userLanguage: asOptionalTrimmedString(env.NOLO_LANG),
      responseViewport: TUI_RESPONSE_VIEWPORT,
      // 估算必须看运行时那同一份 env：`NOLO_EXPOSE_MCP_TOOLS=1` 会让 local 装配
      // 多出 3 个 MCP 工具 schema，估算器若只看写死的 wake 开关就会低报。
      env,
      ...resolveAgentModelIdentity({ agentKey, agentName }),
    }),
  };
}


/**
 * 解析 NOLO_PERMISSION_GRANTS（如 "local,remote"）：只有明确列出的桶才算已
 * 授权，未知取值一律忽略——缺失/空串 = 两桶都逐次询问。
 */
function parsePermissionGrants(raw: string | undefined): {
  local?: boolean;
  remote?: boolean;
} {
  const grants: { local?: boolean; remote?: boolean } = {};
  for (const part of (raw ?? "").split(",")) {
    const kind = part.trim().toLowerCase();
    if (kind === "local" || kind === "remote") grants[kind] = true;
  }
  return grants;
}

function applyAgentSwitch(
  state: TuiState,
  target: { name: string; key: string; model?: string },
  historyTurns?: ReadonlyArray<{ role?: string; content?: string }>,
  /**
   * 估算用的宿主 env（只给 estimateDefaultCliContextTokens）。必须等于真实
   * 运行时那一份（`options.env ?? process.env`），不是任务查询用的合并 env：
   * 显式 `{}` 不能被 `process.env` 补回来，否则 MCP/Instabox 开关会多算 token。
   */
  estimateEnv?: EnvLike,
) {
  const contextWindow = resolveAgentContextWindow({
    agentKey: target.key,
    agentName: target.name,
    model: target.model,
  });
  const resolvedModel =
    target.model ??
    resolveAgentModelIdentity({
      agentKey: target.key,
      agentName: target.name,
    }).model;
  return {
    nextState: {
      ...state,
      agentName: target.name,
      agentKey: target.key,
      agentModel: resolvedModel,
      contextWindow,
      estimatedContextTokens: estimateDefaultCliContextTokens({
        cwd: state.cwd,
        agentKey: target.key,
        agentName: target.name,
        model: target.model,
        userLanguage: state.userLanguage,
        responseViewport: TUI_RESPONSE_VIEWPORT,
        messages: historyTurns,
        env: estimateEnv ?? process.env,
      }),
    },
    output: `Switched to ${target.name}. ${
      state.dialogId ? `Dialog kept: ${state.dialogId}` : "Dialog kept: new"
    }`,
  };
}

/**
 * Render `/skill attach` success in the same visual language as the loadSkill
 * compact tool line: a success-colored bullet followed by the skill name.
 */
function formatAttachedSkillLine(skillRef: string): string {
  const colorEnabled = resolveCliColorEnabled();
  if (!colorEnabled) return `● Attached skill: ${skillRef}`;
  const bullet = themeText("●", "success", true);
  const label = themeText("Attached skill:", "muted", true);
  const name = themeText(skillRef, "chrome", true);
  return `${bullet} ${label} ${name}`;
}

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array<number>(n + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= n; j++) dp[0]![j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + cost,
      );
      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        val = Math.min(val, dp[i - 2]![j - 2]! + 1);
      }
      dp[i]![j] = val;
    }
  }
  return dp[m]![n]!;
}

/**
 * Suggest the closest known slash command for an unknown input token.
 * Combines prefix matching and Damerau-Levenshtein edit distance (<= 3).
 */
export function suggestClosestSlashCommand(
  inputCmd: string,
  candidates: readonly string[],
): string | null {
  const firstToken = inputCmd.trim().split(/\s+/)[0] ?? "";
  if (!firstToken.startsWith("/")) return null;
  const query = firstToken.slice(1).toLowerCase();
  if (!query) return null;

  let bestPrefix: { cand: string; extra: number } | null = null;
  let bestEdit: {
    cand: string;
    dist: number;
    sameInitial: boolean;
    lenDiff: number;
  } | null = null;

  for (const cand of candidates) {
    const candBody = (cand.startsWith("/") ? cand.slice(1) : cand).toLowerCase();
    if (!candBody) continue;
    if (candBody === query) return cand;

    if (query.length >= 2 && candBody.startsWith(query)) {
      const extra = candBody.length - query.length;
      if (!bestPrefix || extra < bestPrefix.extra) {
        bestPrefix = { cand, extra };
      }
    }

    const dist = editDistance(query, candBody);
    const maxLen = Math.max(query.length, candBody.length);
    const maxAllowed = Math.min(3, Math.floor(maxLen / 2));
    if (dist > 0 && dist <= maxAllowed) {
      const sameInitial = candBody[0] === query[0];
      const lenDiff = Math.abs(candBody.length - query.length);
      if (
        !bestEdit ||
        dist < bestEdit.dist ||
        (dist === bestEdit.dist &&
          ((sameInitial && !bestEdit.sameInitial) ||
            (sameInitial === bestEdit.sameInitial &&
              lenDiff < bestEdit.lenDiff)))
      ) {
        bestEdit = { cand, dist, sameInitial, lenDiff };
      }
    }
  }

  if (bestPrefix) return bestPrefix.cand;
  return bestEdit ? bestEdit.cand : null;
}

function formatUnknownSlashCommand(cmd: string, allowSuggestion = true): string {
  if (allowSuggestion) {
    const suggestion = suggestClosestSlashCommand(cmd, SLASH_COMMANDS);
    if (suggestion && suggestion !== cmd) {
      return t("unknownCommandDidYouMean", cmd, suggestion);
    }
  }
  return t("unknownCommand", cmd);
}

/**
 * Single source of truth for `!` shell passthrough detection across
 * dispatch, composer prompt rendering, and busy-turn submission.
 */
export function isShellPassthroughInput(input: string): boolean {
  return input.trimStart().startsWith("!");
}

interface TuiInputDeps {
  /** 任务查询/持久化用的环境（readlineWorkspace 的 `{ ...process.env, ...options.env }` 合并快照）。 */
  env?: EnvLike;
  /**
   * 上下文估算专用 env：必须与真实运行同一份（`options.env ?? process.env`）。
   * 调用方若显式传 `{}`，估算就被钉在空 env 上；`??` 不会回落到 `deps.env`
   * 或 `process.env`——否则「宿主显式空 env、进程 env 开了 MCP/Instabox」
   * 会多算这些工具 schema 的 token，而运行时不带它们。
   * 缺省时回落 `deps.env`（老调用方语义不变）。
   */
  estimateEnv?: EnvLike;
  /**
   * Where the caller will display command output. `/links` needs it because
   * the copy hint it prints must match the channel: only a transcript turn
   * (interactive history) supports Ctrl+left-click and the built-in
   * selection copy; pipe/script output is plain stdout.
   * Defaults to "pipe" — the answer that is never wrong.
   */
  linksTarget?: ConversationLinksTarget;
}

/** 估算 env 的唯一解析口径：显式 estimateEnv（含 `{}`）→ deps.env（→ process.env 由调用点兜底）。 */
function resolveEstimateEnv(deps?: TuiInputDeps): EnvLike | undefined {
  return deps?.estimateEnv ?? deps?.env;
}

/**
 * `historyTurns` is optional and only /links reads it. It exists because the
 * transcript lives in the workspace-scoped TurnHistory rather than in TuiState,
 * and copying it into state would put transcript data in front of every
 * command. Callers that have a history pass it; the rest are unaffected.
 */
export function handleTuiInput(
  input: string,
  state: TuiState,
  historyTurns?: ReadonlyArray<{ role?: string; content?: string }>,
  deps?: TuiInputDeps,
): TuiInputResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { nextState: state, output: "" };
  }

  if (isShellPassthroughInput(trimmed)) {
    const cmd = trimmed.slice(1).trim();
    return {
      nextState: state,
      output: "",
      action: {
        type: "shell-command",
        command: cmd,
      },
    };
  }

  if (!isLikelySlashCommand(trimmed)) {
    const detected = detectSubmittedImagePaths(trimmed, state.cwd);
    const { hints, unreadableHints, imagePaths } = detected;
    // 音视频路径：剥离可读 token（与图片同思路），路径走 action.mediaPaths
    // 由 router 在 turn 前转写。unreadable 的音视频 token 保留在原文（路径
    // 文本是兜底线索）。pendingTranscripts（/transcribe 产物）此刻 prepend
    // 进发给模型的消息本体并消费掉——用户转写完通常就着内容提问。
    const mediaDetected = detectSubmittedMediaPaths(detected.message, state.cwd);
    const pendingTranscriptBlocks = state.pendingTranscripts ?? [];
    const messageBody =
      pendingTranscriptBlocks.length > 0
        ? [...pendingTranscriptBlocks, mediaDetected.message].join("\n\n")
        : mediaDetected.message;
    const finalMessage = messageBody.trim().length > 0 ? messageBody : detected.message;
    // 轻量文件引用：只做本地存在性确认，**不读内容、不上传**。路径文本原样留在
    // message 里（模型看到的是路径字符串，不是文件内容），我们只回一行明确提示，
    // 避免用户误以为模型已经看过文件。图片已由上面单独处理，这里排除它们。
    const fileRefs = detectFileReferences(trimmed, state.cwd, {
      exclude: hints.map((hint) => hint.resolvedPath),
    });
    const previewLines = [
      // Interactive submissions already stage/strip paths before dispatch and
      // render image cards. Piped submissions keep paths and need a receipt.
      ...[...new Set(hints.filter((hint) => !hint.unreadable).map((hint) => hint.resolvedPath))]
        .map((path) => `found image: ${path}`),
      ...unreadableHints.map((hint) => `image path unreadable: ${hint.resolvedPath}`),
      ...mediaDetected.hints.map((hint) =>
        hint.unreadable
          ? `media path unreadable: ${hint.resolvedPath}`
          : t("mediaFoundHint", hint.resolvedPath),
      ),
      ...fileRefs.map((ref) => t("pasteFilePathHint", ref.resolvedPath)),
    ];

    const nextState =
      pendingTranscriptBlocks.length > 0
        ? { ...state, pendingTranscripts: undefined }
        : state;

    return {
      nextState,
      output: previewLines.join("\n"),
      action: {
        type: "chat",
        message: finalMessage,
        agentKey: state.agentKey,
        runtimeMode: state.runtimeMode,
        ...(state.dialogId ? { continueDialogId: state.dialogId } : {}),
        ...(imagePaths.length > 0 ? { imagePaths } : {}),
        ...(mediaDetected.mediaPaths.length > 0
          ? { mediaPaths: mediaDetected.mediaPaths }
          : {}),
        ...(unreadableHints.length > 0
          ? { unreadableImagePaths: unreadableHints.map((h) => h.resolvedPath) }
          : {}),
      },
    };
  }

  const [command = "", ...rest] = trimmed.split(/\s+/);
  const argText = rest.join(" ").trim();

  switch (command) {
    case "/help":
      return { nextState: state, output: renderTuiHelp() };
    case "/theme": {
      const parts = argText.split(/\s+/);
      const sub = parts[0]?.trim();
      const available = Object.keys(THEME_PALETTES).join(", ");
      if (!sub) {
        const brightness = getActiveThemeMode();
        return {
          nextState: state,
          output: [
            t("themeCurrent", getActiveThemeName(), brightness),
            t("themeUsage"),
            t("themeAvailable", available),
          ].join("\n"),
        };
      }
      // Brightness is a separate axis from the palette family: the same theme
      // has a light and a dark variant, and picking the wrong one is what makes
      // colors look washed out. It was previously reachable only through the
      // NOLO_TUI_THEME env var, which nobody discovers.
      if (sub === "refresh") {
        return { nextState: state, action: { type: "theme-refresh" }, output: "" };
      }
      if (sub === "light" || sub === "dark") {
        setActiveBrightness(sub);
        return { nextState: state, output: t("themeBrightnessSwitched", sub) };
      }
      if (sub === "auto" || sub === "terminal") {
        // Explicit user choice: keeps the documented ANSI-indexed contract so
        // the terminal owns the palette (and can re-theme painted cells).
        setActiveBrightness(null, { explicit: true });
        return {
          nextState: state,
          output: t("themeBrightnessAuto"),
        };
      }
      if (setActiveThemeName(sub)) {
        return {
          nextState: state,
          output: t("themeSwitched", sub),
        };
      } else {
        return {
          nextState: state,
          output: t("themeUnknown", sub, available),
        };
      }
    }
    case "/cd": {
      if (!argText) {
        // 无参数：只显示当前 cwd + 用法，不改状态、不产 action。
        return {
          nextState: state,
          output: `${t("cdCurrent", state.cwd)}\n${t("cdUsage")}`,
        };
      }
      // `-`：回上一个目录。目标就是 prevCwd（必然存在），直接交换；
      // 交换后清空 prevCwd（语义：`-` 只回溯一步，再按 `-` 提示无上一目录）。
      if (argText === "-") {
        if (!state.prevCwd) {
          return { nextState: state, output: t("cdNoPrevious") };
        }
        const previous = state.prevCwd;
        const switchMessage = t("cdSwitchedMessage", state.cwd, previous);
        return {
          nextState: { ...state, cwd: previous, prevCwd: undefined, pendingCwdNotice: switchMessage },
          output: t("cdSwitched", previous),
          action: { type: "cwd-refresh", switchMessage },
        };
      }
      // 引号包裹路径剥离首尾引号；`~` 展开为当前用户 home；其余交给 node:path 按当前 cwd 解析
      // （支持相对/绝对路径）。解析结果必须存在且为目录，否则报错不改状态。
      const unquoted =
        (argText.startsWith('"') && argText.endsWith('"') && argText.length >= 2) ||
        (argText.startsWith("'") && argText.endsWith("'") && argText.length >= 2)
          ? argText.slice(1, -1)
          : argText;
      const expanded =
        unquoted === "~"
          ? homedir()
          : unquoted.startsWith("~/") || unquoted.startsWith("~\\")
            ? resolve(homedir(), unquoted.slice(2))
            : unquoted;
      const target = resolve(state.cwd, expanded);
      try {
        if (!statSync(target).isDirectory()) {
          return { nextState: state, output: t("cdNotDir", target) };
        }
      } catch {
        return { nextState: state, output: t("cdNotFound", target) };
      }
      // 去尾部斜杠，与 createInitialTuiState 的 cwd 初始化行为一致；
      // 根目录 "/" 除外（去掉斜杠会得到空串，破坏后续 resolve/stat）。
      const normalized = target === "/" ? "/" : target.replace(/\/+$/, "");
      if (normalized === state.cwd) {
        // /cd . 或切到当前目录：no-op，不污染 prevCwd、不发切换消息。
        return { nextState: state, output: t("cdCurrent", state.cwd) };
      }
      const switchMessage = t("cdSwitchedMessage", state.cwd, normalized);
      return {
        nextState: { ...state, cwd: normalized, prevCwd: state.cwd, pendingCwdNotice: switchMessage },
        output: t("cdSwitched", normalized),
        action: { type: "cwd-refresh", switchMessage },
      };
    }
    case "/logs":
      return { nextState: state, output: renderRecentDiagnostics(process.env) };
    case "/context":
      return { nextState: state, output: renderContextPanel(state) };
    case "/links": {
      // Output goes through the normal slash channel: the router renders it as
      // a local turn (history) in interactive mode and writes it straight out
      // in pipe mode. Returning it here — rather than writing to the stream in
      // the workspace — is what makes /links work while idle.
      const extracted = extractConversationLinks(historyTurns ?? [], { cwd: state.cwd });
      return {
        nextState: state,
        output: `${renderConversationLinks(extracted, t as never, deps?.linksTarget)}\n`,
      };
    }
    case "/credits": {
      const sub = asTrimmedLowercaseString(argText);
      if (sub === "debug") {
        // 积分链路诊断：断在哪一环一眼可见（见 renderCreditsDebug 注释）。
        return { nextState: state, output: renderCreditsDebug(state) };
      }
      if (!sub) {
        return { nextState: state, output: renderCreditsSummary(state) };
      }
      return { nextState: state, output: t("creditsUsage") };
    }
    case "/runtime": {
      if (argText !== "auto" && argText !== "local" && argText !== "server") {
        return {
          nextState: state,
          output: t("runtimeUsage"),
        };
      }
      return {
        nextState: { ...state, runtimeMode: argText },
        output: t("runtimeSet", argText),
      };
    }
    case "/auto": {
      const words = asTrimmedLowercaseString(argText).split(/\s+/).filter(Boolean);
      const grants: { local?: boolean; remote?: boolean } =
        state.permissionGrants ?? {};
      const stateLine = () => {
        const base = t(
          "autoStateLine",
          grants.local === true ? t("autoStateOnPersisted") : t("autoStateOff"),
          grants.remote === true ? t("autoStateOnPersisted") : t("autoStateOff"),
        );
        return state.unattendedMode === true
          ? `${base}\nUnattended charter: on (/auto unattended off)`
          : base;
      };
      // 两桶独立：off 用 delete 保持「缺省即 ask」的形状，写盘层据此删键。
      const applyKinds = (kinds: ("local" | "remote")[], on: boolean) => {
        const next: { local?: boolean; remote?: boolean } = { ...grants };
        for (const kind of kinds) {
          if (on) next[kind] = true;
          else delete next[kind];
        }
        return { ...state, permissionGrants: next };
      };
      if (words.length === 0) {
        return { nextState: state, output: `${stateLine()}\n${t("autoUsage")}` };
      }
      const [scope, action] = words;
      if (scope === "reset") {
        const cleared = applyKinds(["local", "remote"], false);
        delete cleared.unattendedMode;
        return {
          nextState: cleared,
          output: t("autoReset"),
        };
      }
      if (scope === "unattended" && (action === undefined || action === "on" || action === "off")) {
        const enable = action !== "off";
        if (enable) {
          try {
            validateUnattendedCharterPreflight({
              workspaceRoot: state.cwd || process.cwd(),
            });
          } catch (error) {
            return {
              nextState: state,
              output: toErrorMessage(error),
            };
          }
        }
        const nextState = { ...state };
        if (enable) nextState.unattendedMode = true;
        else delete nextState.unattendedMode;
        return {
          nextState,
          output: enable
            ? "Unattended charter enabled: interactive modals disabled (workspace writes/cleanup auto-approved; cross-boundary actions soft-denied in <50ms). Disable with `/auto unattended off`."
            : "Unattended charter disabled.",
        };
      }
      if (scope === "on" || scope === "off") {
        const on = scope === "on";
        const nextBoth = applyKinds(["local", "remote"], on);
        if (!on) {
          delete nextBoth.unattendedMode;
        }
        return {
          nextState: nextBoth,
          output: t(
            on ? "autoGrantOn" : "autoGrantOff",
            `${t("autoKindLocal")} + ${t("autoKindRemote")}`,
            on ? "/auto off" : "/auto on",
          ),
        };
      }
      if ((scope === "local" || scope === "remote") && (action === "on" || action === "off")) {
        const on = action === "on";
        return {
          nextState: applyKinds([scope], on),
          output: t(
            on ? "autoGrantOn" : "autoGrantOff",
            scope === "local" ? t("autoKindLocal") : t("autoKindRemote"),
            `/auto ${scope} ${on ? "off" : "on"}`,
          ),
        };
      }
      return { nextState: state, output: `${stateLine()}\n${t("autoUsage")}` };
    }
    case "/tasks": {
      const runs = state.dialogId
        ? listRunRecords({ env: deps?.env ?? process.env }).filter(run => run.parentDialogId === state.dialogId)
        : [];
      const processes = getProcessRegistry().listBackground();
      const lines = [
        ...runs.map(run => `agent  ${run.title || run.agentName || run.agentKey}  ${run.status}  ${run.runId}`),
        ...processes.map(p => {
          // A derived label can be a token of the command, including secrets.
          const title = p.label && p.command && !p.command.includes(p.label) ? p.label : "background process";
          return `process  ${title}  ${p.status}  ${p.taskId}`;
        }),
      ];
      return { nextState: state, output: `${lines.length ? lines.join("\n") : t("tasksNone")}\n/tasks show <id> | /tasks stop <id>` };
    }
    case "/stop": {
      const registry = getProcessRegistry();
      if (!argText) {
        return { nextState: state, output: t("stopUsage") };
      }
      if (argText === "all") {
        // /stop is a user-facing background-task action: count and kill only
        // what listBackground() shows. Foreground commands are interrupted via
        // Esc/abort, not via /stop (pre-Phase-0 semantics).
        const before = registry.listBackground().filter(p => p.status === "running").length;
        registry.stopAll(undefined, { includePersist: true, backgroundOnly: true });
        return { nextState: state, output: t("stopAllDone", String(before)) };
      }
      if (/^\d+$/.test(argText)) {
        const pid = parseInt(argText, 10);
        const proc = registry.get(pid);
        // Transient foreground envelopes are not user-stoppable (registry.kill
        // already guards this invariant; this check provides the explicit user error).
        // Report them as unknown pids, matching the pre-Phase-0 visibility.
        if (!proc || proc.status !== "running" || proc.transient) {
          return { nextState: state, output: t("stopNoPid", String(pid)) };
        }
        registry.kill(pid);
        return { nextState: state, output: t("stopPidDone", String(pid), proc.label) };
      }
      // Match by label (background view only — see /stop all above)
      const matches = registry.listBackground().filter(p => p.status === "running" && p.label === argText);
      if (matches.length === 0) {
        return { nextState: state, output: t("stopNoLabel", argText) };
      }
      for (const p of matches) {
        registry.kill(p.pid);
      }
      const stoppedNames = matches.map(p => `pid ${p.pid} (${p.label})`).join(", ");
      return { nextState: state, output: t("stopLabelsDone", stoppedNames) };
    }
    case "/restart":
      return { nextState: state, output: "", action: { type: "exit", restart: true } };
    case "/exit":
      return { nextState: state, output: t("bye"), action: { type: "exit" } };
    case "/clear":
      if (argText) {
        return {
          nextState: state,
          output: t("clearUsage"),
        };
      }
      if (!state.dialogId) {
        return {
          nextState: state,
          output: t("clearNoDialog"),
        };
      }
      return {
        nextState: {
          ...state,
          dialogId: undefined,
          dialogKey: undefined,
          dialogLabel: t("newDialog"),
          attachedDocs: [],
          attachedSkills: [],
          attachedImages: [],
          turnTokens: undefined,
          activeWorkingMode: undefined,
        },
        output: t("clearingDialog"),
        action: { type: "clear", dialogId: state.dialogId },
      };
    case "/new":
      return {
        nextState: {
          ...state,
          dialogId: undefined,
          dialogKey: undefined,
          dialogLabel: t("newDialog"),
          attachedDocs: [],
          attachedSkills: [],
          attachedImages: [],
          turnTokens: undefined,
          activeWorkingMode: undefined,
        },
        output: t("startedFreshDialog"),
        action: { type: "clear" },
      };
    case "/compact":
      if (!state.dialogId) {
        return {
          nextState: state,
          output: t("compactNothing"),
        };
      }
      return {
        nextState: state,
        output: "",
        action: {
          type: "compact",
          dialogId: state.dialogId,
          ...(argText ? { focus: argText } : {}),
        },
      };
    case "/agents": {
      if (!argText) {
        return {
          nextState: state,
          output: "",
          action: { type: "pick-agent" },
        };
      }
      if (argText === "list") {
        return {
          nextState: state,
          output: "",
          action: { type: "list-agents" },
        };
      }
      if (argText === "builtin") {
        return {
          nextState: state,
          output: renderKnownAgents(),
        };
      }
      if (argText === "current" || argText === "show") {
        return {
          nextState: state,
          output: t("agentCurrent", state.agentName, state.agentKey),
        };
      }
      const resolvedTarget = resolveAgentSwitchTarget(argText, resolveCatalogPlatformAgents());
      if (!resolvedTarget) {
        return {
          nextState: state,
          output: t("agentUnknown", argText),
        };
      }
      return applyAgentSwitch(state, resolvedTarget, historyTurns, resolveEstimateEnv(deps) ?? process.env);
    }
    case "/lang": {
      const locale = parseCliLocale(argText);
      if (!locale) {
        return { nextState: state, output: t("langUsage") };
      }
      setCliLocale(locale);
      return {
        nextState: {
          ...state,
          userLanguage: locale,
          turnTokens: undefined,
          lastAuthorityTurnCount: undefined,
          liveTurnEstimatedTokens: undefined,
          estimatedContextTokens: estimateDefaultCliContextTokens({
            cwd: state.cwd,
            agentKey: state.agentKey,
            userLanguage: locale,
            responseViewport: TUI_RESPONSE_VIEWPORT,
            messages: historyTurns,
            env: resolveEstimateEnv(deps) ?? process.env,
            ...resolveAgentModelIdentity({
              agentKey: state.agentKey,
              agentName: state.agentName,
            }),
          }),
        },
        output: t("langSwitched"),
        action: { type: "set-locale", locale },
      };
    }
    case "/history":
      return {
        nextState: state,
        output: "",
        action: { type: "pick-dialog" },
      };
    case "/paste":
      // 显式读剪贴板（fallback 通道）。原生粘贴（终端 bracketed paste / Ctrl+V）
      // 才是主路径；这条命令用于终端不发 paste 事件、或用户想主动取剪贴板的场合。
      // 真正的读取在 readlineWorkspace（与 Ctrl+V 共用同一份剪贴板流程），这里
      // 只出 action，保证「收到文本」与「显式请求剪贴板」是两条可区分的路径。
      if (argText) {
        return { nextState: state, output: t("pasteUsage") };
      }
      return {
        nextState: state,
        output: "",
        action: { type: "paste-clipboard" },
      };
    case "/mouse": {
      if (argText !== "on" && argText !== "off") {
        return { nextState: state, output: t("mouseUsage") };
      }
      return {
        nextState: state,
        output: argText === "on" ? t("mouseOn") : t("mouseOff"),
        action: { type: "set-mouse", enabled: argText === "on" },
      };
    }
    case "/math": {
      if (argText !== "on" && argText !== "off") {
        return { nextState: state, output: t("mathUsage") };
      }
      return {
        nextState: state,
        output: argText === "on" ? t("mathOn") : t("mathOff"),
        action: { type: "set-math", enabled: argText === "on" },
      };
    }
    case "/altscreen": {
      if (argText !== "on" && argText !== "off") {
        return { nextState: state, output: t("altscreenUsage") };
      }
      return {
        nextState: state,
        output: argText === "on" ? t("altscreenOn") : t("altscreenOff"),
        action: { type: "set-altscreen", enabled: argText === "on" },
      };
    }
    case "/resume": {
      if (!argText) {
        return {
          nextState: state,
          output: "",
          action: { type: "pick-dialog" },
        };
      }
      if (!isSupportedDialogId(argText)) {
        return {
          nextState: state,
          output: `"${argText}" ${t("resumeInvalidId")}`,
        };
      }
      return {
        nextState: {
          ...state,
          dialogId: argText,
          dialogKey: state.dialogOwnerId
            ? `dialog-${state.dialogOwnerId}-${argText}`
            : undefined,
          dialogLabel: argText,
          turnTokens: undefined,
        },
        output: `${t("resumedDialogPrefix")}: ${argText}`,
      };
    }
    case "/doc": {
      if (rest[0] === "attach") {
        const docName = rest.slice(1).join(" ").trim();
        if (!docName) {
          return { nextState: state, output: t("docAttachUsage") };
        }
        const attachedDocs = state.attachedDocs.includes(docName)
          ? state.attachedDocs
          : [...state.attachedDocs, docName];
        return {
          nextState: { ...state, attachedDocs },
          output: `Attached doc: ${docName}`,
        };
      }
      return {
        nextState: state,
        output:
          state.attachedDocs.length > 0
            ? t("docList", state.attachedDocs.join(", "))
            : t("docNone"),
      };
    }
    case "/skill": {
      const sub = rest[0]?.trim();
      if (sub === "attach") {
        const skillRef = rest.slice(1).join(" ").trim();
        if (!skillRef) {
          return { nextState: state, output: t("skillAttachUsage") };
        }
        const attachedSkills = state.attachedSkills.includes(skillRef)
          ? state.attachedSkills
          : [...state.attachedSkills, skillRef];
        return {
          nextState: { ...state, attachedSkills },
          output: formatAttachedSkillLine(skillRef),
        };
      }
      if (sub === "detach") {
        const skillRef = rest.slice(1).join(" ").trim();
        if (!skillRef) {
          return { nextState: state, output: t("skillDetachUsage") };
        }
        const attachedSkills = state.attachedSkills.filter((s) => s !== skillRef);
        return {
          nextState: { ...state, attachedSkills },
          output: state.attachedSkills.includes(skillRef)
            ? t("skillDetached", skillRef)
            : t("skillNotAttached", skillRef),
        };
      }
      if (sub === "clear") {
        if (state.attachedSkills.length === 0) {
          return { nextState: state, output: t("skillNone") };
        }
        return {
          nextState: { ...state, attachedSkills: [] },
          output: t("skillCleared", String(state.attachedSkills.length)),
        };
      }
      return {
        nextState: state,
        output:
          state.attachedSkills.length > 0
            ? t("skillList", state.attachedSkills.join(", "))
            : t("skillNoneHint"),
      };
    }
    case "/customize":
      return {
        nextState: state,
        output: t("customizeHint"),
      };
    case "/login": {
      // `/login` (with or without args) now always launches the in-TUI
      // device-code browser flow. No-arg resolves to DEFAULT_NOLO_SERVER_URL
      // inside runTuiLogin/parseTuiLoginArgs, so bare `/login` is the intended
      // "just log me in" path — the old MVP "set AUTH_TOKEN" hint is retired
      // (env auth still works, it's just documented in `nolo login --help`).
      return {
        nextState: state,
        output: "",
        action: { type: "login", args: rest },
      };
    }
    case "/auth": {
      return {
        nextState: state,
        output: "",
        action: { type: "auth", args: rest },
      };
    }
    case "/profile":
      return {
        nextState: state,
        output: t("profileCurrent", state.profileName),
      };
    case "/update": {
      // `/update` 的可见反馈全部由执行层在版本探测之后输出（见 tuiSlashRouter），
      // 这样"正在检查"与"已是最新"不会同时出现在同一屏。
      const arg = argText.trim().toLowerCase();
      if (!arg) {
        return {
          nextState: state,
          output: "",
          action: { type: "self-update", checkFirst: true },
        };
      }
      if (arg === "force" || arg === "--force" || arg === "-f") {
        return {
          nextState: state,
          output: "",
          action: { type: "self-update", checkFirst: false },
        };
      }
      if (arg === "status") {
        return {
          nextState: state,
          output: "",
          action: { type: "self-update-status" },
        };
      }
      if (arg === "help" || arg === "--help" || arg === "-h") {
        return {
          nextState: state,
          output: t("updateTuiUsage"),
        };
      }
      // 未知参数绝不静默升级：`/update status` 曾因此真的开始全局安装。
      return {
        nextState: state,
        output: `${t("updateTuiUnknownArg", argText.trim())}\n${t("updateTuiUsage")}`,
      };
    }
    case "/grill":
    case "/plan":
    case "/boost":
    case "/goal": {
      const modeSlugByCommand: Record<"/grill" | "/plan" | "/boost" | "/goal", WorkingModeSkillSlug> = {
        "/grill": "grill-me",
        "/plan": "plan",
        "/boost": "boost",
        "/goal": "goal",
      };
      const slug = modeSlugByCommand[command];
      if (command === "/goal" && asTrimmedLowercaseString(argText) === "off") {
        return {
          nextState: {
            ...state,
            activeWorkingMode: undefined,
          },
          output:
            state.activeWorkingMode?.mode === "goal"
              ? "已退出目标自治模式（goal）。"
              : "当前未处于目标自治模式。",
        };
      }
      if (!argText) {
        const entry = resolveBuiltinSkillEntry(slug);
        const title = entry?.title ?? slug;
        const desc = entry?.config.description ?? "";
        return {
          nextState: state,
          output: [
            `${command} — ${title}`,
            ...(desc ? [desc] : []),
            `Usage: ${command} <task>  (or /skill attach ${slug})`,
          ].join("\n"),
        };
      }
      return {
        nextState: {
          ...state,
          activeWorkingMode: {
            mode: slug,
            auto: false,
            startedAtMs: Date.now(),
          },
        },
        output: "",
        action: {
          type: "chat",
          message: `${formatSkillSlashReference({ source: "builtin", id: slug })} ${argText}`,
          agentKey: state.agentKey,
          runtimeMode: state.runtimeMode,
          ...(state.dialogId ? { continueDialogId: state.dialogId } : {}),
        },
      };
    }
    case "/transcribe": {
      const parsed = parseTranscribeArgs(argText);
      if (!parsed.ok) {
        return {
          nextState: state,
          output:
            parsed.error === "usage"
              ? t("transcribeUsage")
              : `${t("transcribeArgError", parsed.error)}\n${t("transcribeUsage")}`,
        };
      }
      // 解析 path 为绝对路径（含 ~/相对路径、file://、WSL 映射），把 media
      // 检测那套归一化借过来：路径在 router 执行时才触碰磁盘，这里先做
      // 「看起来是媒体文件」的扩展名把关。
      const resolved = (() => {
        let c = parsed.args.path;
        const u = fileUriToPath(c);
        if (u !== null) c = u;
        if (isWslEnvironment()) c = mapWindowsPathToWsl(c);
        return resolveImageSource(c, state.cwd);
      })();
      if (!classifyMediaPath(resolved)) {
        return {
          nextState: state,
          output: t("transcribeNotMedia", resolved),
        };
      }
      return {
        nextState: state,
        output: "",
        action: {
          type: "transcribe",
          path: resolved,
          ...(parsed.args.fromSec !== undefined
            ? { fromSec: parsed.args.fromSec }
            : {}),
          ...(parsed.args.toSec !== undefined
            ? { toSec: parsed.args.toSec }
            : {}),
          ...(parsed.args.lang ? { lang: parsed.args.lang } : {}),
          ...(parsed.args.denoise ? { denoise: parsed.args.denoise } : {}),
        },
      };
    }
    default:
      return {
        nextState: state,
        output: formatUnknownSlashCommand(command),
      };
  }
}
