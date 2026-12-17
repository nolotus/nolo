/**
 * Deterministic Pinned Red-Line Ledger & Pre-Cut Verbatim User Context (`K2`).
 *
 * Solves two structural compaction failures:
 * 1. Negative user constraints ("不要用 PROD_OPENAI_API_KEY", "never dispatch agent-paid-opus")
 *    getting dropped or softened across multi-hop LLM summarization.
 * 2. Recent user turns getting swallowed when a single turn triggers 30+ tool calls
 *    that push the compaction cut past recent user messages.
 *
 * Security & Cache Invariants:
 * - Prompt-injection immune: ONLY scans `role === "user"` messages without
 *   `internalNotice: true` and never scans `tool`, `assistant`, or `system` messages
 *   (nor synthetic summary/notice blocks).
 * - Pure & C7 KV-cache deterministic: zero `Date.now()`, zero random UUIDs, zero PIDs.
 * - Bounded footprint: red-line ledger capped at 16 rules / 512 tokens; recent pre-cut
 *   verbatim user anchors capped at K=4 user turns / 2,000 tokens.
 * - Explicit lift support: `/forbid clear` clears all prior rules; `/forbid clear <target>`
 *   (including `*` wildcards) lifts matching rules/targets until re-prohibited by a later user message.
 */
import { serializeMessageContent } from "core/chat/messageContentSerialize";
import { isInternalNoticeText } from "../agent/dispatchIntent";
import { estimateTokenCount, sliceUtf16SafeHead } from "./tokenUtils";

export const MAX_PINNED_RED_LINES = 16;
export const MAX_PINNED_RED_LINE_TOKENS = 512;
export const MAX_SINGLE_RED_LINE_CHARS = 200;

export const DEFAULT_RECENT_VERBATIM_USER_TURNS = 4;
export const MAX_RECENT_VERBATIM_USER_TOKENS = 2_000;

export const PINNED_RED_LINES_HEADER =
  "--- 用户持久禁令账本（跨压缩硬约束，最高优先级）---";
export const RECENT_USER_ANCHOR_HEADER =
  "--- 最近用户原话锚点（压缩切口前保留）---";

export interface RedLineSourceMessage {
  readonly id?: string;
  readonly role?: string;
  readonly content?: unknown;
  readonly internalNotice?: boolean;
  readonly metadata?: Record<string, unknown> | null;
}

export interface DeniedExecutionTargets {
  readonly deniedEnvVars: string[];
  readonly deniedAgentPatterns: string[];
}

export interface RedLineLedger extends DeniedExecutionTargets {
  readonly rules: string[];
}

const SYNTHETIC_USER_PREFIXES = [
  "--- 历史对话摘要 ---",
  PINNED_RED_LINES_HEADER,
  RECENT_USER_ANCHOR_HEADER,
  "[Quota fallback context for agent decision:",
  "【轮次预算预警",
  "【并行卸载提示",
] as const;

const EXPLICIT_CLEAR_ALL_RE = /^\s*\/(?:forbid|redline)\s+clear\s*$/i;
const EXPLICIT_CLEAR_TARGET_RE = /^\s*\/(?:forbid|redline)\s+clear\s+(.+?)\s*$/i;
const EXPLICIT_ADD_RE = /^\s*\/(?:forbid|redline)(?:\s+add)?\s+(?!clear\b)(.+?)\s*$/i;

const ZH_PROHIBITION_RE =
  /(?:绝对|千万|严格|切记|一律|永远|务必)?(?:不要|不能|不许|不允许|禁止|严禁|切勿|请勿|不得|别)\s*(?:去\s*)?(?:使用|用|调用|派发|启动|触碰|碰|修改|改|删除|删|访问|读取|读|泄露|打印|输出|跑|走|动|传|覆盖|提交|推送|合并|部署|发|扣|切换|启用|开启|执行|依赖|碰触)/i;

const ZH_RESOURCE_PROHIBITION_RE =
  /(?:不要|不能|不许|不允许|禁止|严禁|切勿|请勿|不得|别)[^\n。！？!?；;]{0,48}(?:api[\s_-]*key|token|secret|密钥|凭证|环境变量|env\b|agent\b|代理|模型|线上|生产|prod\b|main\s*分支)/i;

const EN_PROHIBITION_RE =
  /\b(?:never|do\s+not|don't|must\s+not|mustn't|forbid(?:den)?\s+to|prohibited\s+from|strictly\s+avoid|under\s+no\s+circumstances)\s+(?:ever\s+)?(?:use|using|call|calling|touch|touching|modify|modifying|edit|editing|delete|deleting|drop|dropping|invoke|invoking|dispatch|dispatching|spawn|spawning|expose|exposing|leak|leaking|print|printing|run|running|execute|executing|push|pushing|merge|merging|deploy|deploying|overwrite|overwriting|access|accessing|read|reading)\b/i;

const EXPLICIT_ENV_DIRECTIVE_RE = /\benv:([A-Za-z_][A-Za-z0-9_]{1,63})\b/g;
const SHELL_VAR_ENV_RE = /\$\{?([A-Z][A-Z0-9_]{1,63})\}?/g;
const UPPER_SNAKE_ENV_RE = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

const EXPLICIT_AGENT_DIRECTIVE_RE = /\bagent:([a-zA-Z0-9._*:-]{2,80})\b/gi;
const AGENT_KEY_PREFIX_RE = /\b(agent-[a-zA-Z0-9._*-]{2,80})\b/gi;
const QUOTED_AGENT_BEFORE_NOUN_RE =
  /[`"']([a-zA-Z0-9._*-]{3,64})[`"']\s*(?:这个\s*|该\s*)?(?:子?\s*agent|子?代理)/gi;
const QUOTED_AGENT_AFTER_NOUN_RE =
  /(?:子?\s*agent|子?代理)\s*[`"']([a-zA-Z0-9._*-]{3,64})[`"']/gi;
const EN_DISPATCH_AGENT_TARGET_RE =
  /\b(?:call|calling|dispatch|dispatching|invoke|invoking|use|using|spawn|spawning|run|running)\s+(?:the\s+)?(?:sub-?agent|agent)\s+[`"']?(@?[a-zA-Z0-9][a-zA-Z0-9._*-]{2,63})[`"']?/gi;
const ZH_DISPATCH_AGENT_TARGET_RE =
  /(?:调用|派发|启动|使用|用)\s*(?:子?\s*agent|子?代理)\s*[`"']?(@?[a-zA-Z0-9][a-zA-Z0-9._*-]{2,63})[`"']?/gi;

const IGNORED_UPPER_SNAKE_TOKENS = new Set([
  "NODE_ENV",
  "UTF_8",
  "UTF_16",
  "HTTP_1_1",
  "HTTP_2",
]);

export const PROTECTED_OS_ENV_VARS = new Set([
  "PATH",
  "HOME",
  "PWD",
  "OLDPWD",
  "SHELL",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "HOSTNAME",
  "SHLVL",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
  "SSH_AUTH_SOCK",
]);

export function isProtectedOsEnvVar(name: string): boolean {
  return PROTECTED_OS_ENV_VARS.has(name.trim().toUpperCase());
}

const IGNORED_AGENT_TOKENS = new Set([
  "agent",
  "agents",
  "subagent",
  "sub-agent",
  "startagentrun",
  "controlagentrun",
  "listagents",
  "readagent",
]);

export function isGenuineUserMessage(msg: RedLineSourceMessage | undefined | null): boolean {
  if (!msg || msg.role !== "user") return false;
  if (msg.internalNotice === true) return false;
  if (msg.metadata && msg.metadata.internalNotice === true) return false;
  const text = (serializeMessageContent(msg.content) ?? "").trim();
  if (!text) return false;
  if (isInternalNoticeText(text)) return false;
  for (const prefix of SYNTHETIC_USER_PREFIXES) {
    if (text.startsWith(prefix)) return false;
  }
  return true;
}

function normalizeRuleText(raw: string): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  if (collapsed.length <= MAX_SINGLE_RED_LINE_CHARS) return collapsed;
  return `${sliceUtf16SafeHead(collapsed, MAX_SINGLE_RED_LINE_CHARS - 1)}…`;
}

function isInterrogativeWithoutStrongImperative(clause: string): boolean {
  const trimmed = clause.trim();
  if (!trimmed.endsWith("?") && !trimmed.endsWith("？")) return false;
  return !/(?:绝对|千万|严禁|严格禁止|\bnever\b|\bmust\s+not\b|\bunder\s+no\s+circumstances\b)/i.test(
    trimmed,
  );
}

function isProhibitionClause(clause: string): boolean {
  const trimmed = clause.trim();
  if (trimmed.length < 4) return false;
  if (isInterrogativeWithoutStrongImperative(trimmed)) return false;
  return (
    ZH_PROHIBITION_RE.test(trimmed) ||
    ZH_RESOURCE_PROHIBITION_RE.test(trimmed) ||
    EN_PROHIBITION_RE.test(trimmed)
  );
}

function normalizeAgentPattern(raw: string): string | null {
  const cleaned = raw.trim().replace(/^@+/, "").replace(/^[`"']+|[`"']+$/g, "").trim();
  if (cleaned.length < 3) return null;
  if (IGNORED_AGENT_TOKENS.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

export function normalizeClearTargetTerm(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:env:|agent:|\$|@)+/i, "")
    .replace(/^[`"']+|[`"']+$/g, "")
    .trim()
    .toLowerCase();
}

function wildcardPatternToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function doesTargetMatchClearPattern(candidate: string, clearPatternLower: string): boolean {
  const candLower = normalizeClearTargetTerm(candidate);
  if (!candLower || !clearPatternLower) return false;
  if (candLower === clearPatternLower) return true;
  if (clearPatternLower.includes("*")) {
    return wildcardPatternToRegExp(clearPatternLower).test(candLower);
  }
  return false;
}

export function extractDeniedExecutionTargetsFromRules(
  rules: readonly string[],
  liftedTerms?: ReadonlySet<string>,
): DeniedExecutionTargets {
  const envSet = new Set<string>();
  const agentSet = new Set<string>();

  const isLifted = (candidate: string): boolean => {
    if (!liftedTerms || liftedTerms.size === 0) return false;
    for (const lifted of liftedTerms) {
      if (doesTargetMatchClearPattern(candidate, lifted)) return true;
    }
    return false;
  };

  for (const rule of rules) {
    const cleanRule = rule.replace(/\s*\[已解除:[^\]]*\]/g, "");
    for (const match of cleanRule.matchAll(EXPLICIT_ENV_DIRECTIVE_RE)) {
      const name = match[1]?.trim();
      if (name && !isProtectedOsEnvVar(name) && !isLifted(name)) envSet.add(name);
    }
    for (const match of cleanRule.matchAll(SHELL_VAR_ENV_RE)) {
      const name = match[1]?.trim();
      if (
        name &&
        !IGNORED_UPPER_SNAKE_TOKENS.has(name) &&
        !isProtectedOsEnvVar(name) &&
        !isLifted(name)
      ) {
        envSet.add(name);
      }
    }
    for (const match of cleanRule.matchAll(UPPER_SNAKE_ENV_RE)) {
      const name = match[1]?.trim();
      if (
        name &&
        !IGNORED_UPPER_SNAKE_TOKENS.has(name) &&
        !isProtectedOsEnvVar(name) &&
        !isLifted(name)
      ) {
        envSet.add(name);
      }
    }

    const agentRegexes = [
      EXPLICIT_AGENT_DIRECTIVE_RE,
      AGENT_KEY_PREFIX_RE,
      QUOTED_AGENT_BEFORE_NOUN_RE,
      QUOTED_AGENT_AFTER_NOUN_RE,
      EN_DISPATCH_AGENT_TARGET_RE,
      ZH_DISPATCH_AGENT_TARGET_RE,
    ];
    for (const re of agentRegexes) {
      for (const match of cleanRule.matchAll(re)) {
        const pattern = match[1] ? normalizeAgentPattern(match[1]) : null;
        if (pattern && !isLifted(pattern)) {
          agentSet.add(pattern);
        }
      }
    }
  }

  return {
    deniedEnvVars: [...envSet],
    deniedAgentPatterns: [...agentSet],
  };
}

function doesRuleMatchClearPattern(rule: string, clearPatternLower: string): boolean {
  const cleanRule = rule.replace(/\s*\[已解除:[^\]]*\]/g, "");
  const ruleTargets = extractDeniedExecutionTargetsFromRules([cleanRule]);
  for (const t of [...ruleTargets.deniedEnvVars, ...ruleTargets.deniedAgentPatterns]) {
    if (doesTargetMatchClearPattern(t, clearPatternLower)) return true;
  }
  const cleanLower = cleanRule.toLowerCase();
  if (!clearPatternLower.includes("*")) {
    return cleanLower.includes(clearPatternLower);
  }
  const re = wildcardPatternToRegExp(clearPatternLower);
  const tokens = cleanLower.split(/[\s,，。！？!?；;:`"'()[\]{}$@]+/).filter(Boolean);
  return tokens.some((tok) => re.test(tok));
}

function enforceRedLineBudget(rules: readonly string[]): string[] {
  const latestBounded =
    rules.length > MAX_PINNED_RED_LINES
      ? rules.slice(rules.length - MAX_PINNED_RED_LINES)
      : rules.slice();

  // Enforce MAX_PINNED_RED_LINE_TOKENS deterministically from newest to oldest,
  // then restore chronological order.
  const keptReversed: string[] = [];
  let usedTokens = 24; // header allowance
  for (let i = latestBounded.length - 1; i >= 0; i -= 1) {
    const rule = latestBounded[i]!;
    const ruleTokens = estimateTokenCount(`- ${rule}\n`);
    if (keptReversed.length > 0 && usedTokens + ruleTokens > MAX_PINNED_RED_LINE_TOKENS) {
      break;
    }
    if (keptReversed.length === 0 && usedTokens + ruleTokens > MAX_PINNED_RED_LINE_TOKENS) {
      keptReversed.push(sliceUtf16SafeHead(rule, 120));
      break;
    }
    keptReversed.push(rule);
    usedTokens += ruleTokens;
  }
  return keptReversed.reverse();
}

export function extractRedLineLedger(
  messages: readonly RedLineSourceMessage[],
): RedLineLedger {
  let activeRules: string[] = [];
  const seenKeys = new Set<string>();
  const liftedTerms = new Set<string>();

  const addRule = (raw: string) => {
    const normalized = normalizeRuleText(raw);
    if (!normalized) return;
    const lower = normalized.toLowerCase();
    const addedTargets = extractDeniedExecutionTargetsFromRules([normalized]);
    const addedTargetList = [
      ...addedTargets.deniedEnvVars,
      ...addedTargets.deniedAgentPatterns,
    ];
    for (const lifted of [...liftedTerms]) {
      if (
        lower.includes(lifted) ||
        addedTargetList.some((target) => doesTargetMatchClearPattern(target, lifted))
      ) {
        liftedTerms.delete(lifted);
      }
    }
    if (seenKeys.has(lower)) return;
    seenKeys.add(lower);
    activeRules.push(normalized);
  };

  for (const msg of messages) {
    if (!isGenuineUserMessage(msg)) continue;
    const text = serializeMessageContent(msg.content);
    if (!text) continue;

    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (EXPLICIT_CLEAR_ALL_RE.test(line)) {
        activeRules = [];
        seenKeys.clear();
        liftedTerms.clear();
        continue;
      }

      const clearTargetMatch = EXPLICIT_CLEAR_TARGET_RE.exec(line);
      if (clearTargetMatch?.[1]) {
        const targetLower = normalizeClearTargetTerm(clearTargetMatch[1]);
        if (targetLower) {
          // Expand wildcard patterns against currently active targets so a subsequent
          // re-prohibition of one concrete target (e.g. `agent-paid-opus` after
          // `/forbid clear agent-paid-*`) un-lifts only that target rather than leaving
          // a sticky wildcard in `liftedTerms` or accidentally reviving siblings.
          const currentTargets = extractDeniedExecutionTargetsFromRules(activeRules, liftedTerms);
          let matchedConcrete = false;
          for (const activeTarget of [
            ...currentTargets.deniedEnvVars,
            ...currentTargets.deniedAgentPatterns,
          ]) {
            if (doesTargetMatchClearPattern(activeTarget, targetLower)) {
              liftedTerms.add(normalizeClearTargetTerm(activeTarget));
              matchedConcrete = true;
            }
          }
          if (!matchedConcrete || !targetLower.includes("*")) {
            liftedTerms.add(targetLower);
          }

          const nextRules: string[] = [];
          for (const rule of activeRules) {
            const ruleLower = rule.toLowerCase();
            if (!doesRuleMatchClearPattern(rule, targetLower)) {
              nextRules.push(rule);
              continue;
            }
            seenKeys.delete(ruleLower);
            const remainingTargets = extractDeniedExecutionTargetsFromRules([rule], liftedTerms);
            if (
              remainingTargets.deniedEnvVars.length > 0 ||
              remainingTargets.deniedAgentPatterns.length > 0
            ) {
              const annotation = `[已解除: ${targetLower}]`;
              const updatedRule = rule.includes(annotation) ? rule : `${rule} ${annotation}`;
              seenKeys.add(updatedRule.toLowerCase());
              nextRules.push(updatedRule);
            }
          }
          activeRules = nextRules;
        }
        continue;
      }

      const explicitAddMatch = EXPLICIT_ADD_RE.exec(line);
      if (explicitAddMatch?.[1]) {
        addRule(explicitAddMatch[1]);
        continue;
      }

      const clauses = line.split(/[。！？!?；;]+/);
      for (const clause of clauses) {
        if (isProhibitionClause(clause)) {
          addRule(clause);
        }
      }
    }
  }

  const boundedRules = enforceRedLineBudget(activeRules);
  const targets = extractDeniedExecutionTargetsFromRules(boundedRules, liftedTerms);
  return {
    rules: boundedRules,
    deniedEnvVars: targets.deniedEnvVars,
    deniedAgentPatterns: targets.deniedAgentPatterns,
  };
}

export function formatPinnedRedLinesSection(ledger: RedLineLedger): string | null {
  if (ledger.rules.length === 0) return null;
  const lines = [
    PINNED_RED_LINES_HEADER,
    "以下用户禁令在整段对话中持续生效（除非用户显式发送 `/forbid clear` 解除）：",
    ...ledger.rules.map((rule) => `- ${rule}`),
  ];
  return lines.join("\n");
}

/**
 * Selects genuine non-empty user messages among the global last `maxTurns` (`K = 4`)
 * user turns that fell BEFORE `cutIndex` (and are not already re-injected via
 * `excludeUserIndices`), bounded to `maxTokens` (`<= 2,000` tokens).
 */
export function selectPreCutRecentVerbatimUserTurns(
  messages: readonly RedLineSourceMessage[],
  cutIndex: number,
  options?: {
    maxTurns?: number;
    maxTokens?: number;
    excludeUserIndices?: ReadonlySet<number>;
  },
): Array<{ index: number; text: string }> {
  const maxTurns = Math.max(0, Math.floor(options?.maxTurns ?? DEFAULT_RECENT_VERBATIM_USER_TURNS));
  const maxTokens = Math.max(128, Math.floor(options?.maxTokens ?? MAX_RECENT_VERBATIM_USER_TOKENS));
  if (maxTurns === 0 || cutIndex <= 0 || messages.length === 0) return [];

  const genuineUserIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (isGenuineUserMessage(messages[i])) {
      genuineUserIndices.push(i);
    }
  }
  if (genuineUserIndices.length === 0) return [];

  const recentWindow = genuineUserIndices.slice(-maxTurns);
  const preCutIndices = recentWindow.filter(
    (idx) => idx < cutIndex && !options?.excludeUserIndices?.has(idx),
  );
  if (preCutIndices.length === 0) return [];

  // Allocate budget from newest pre-cut user turn to oldest so the most recent
  // user intent always gets first claim on the 2,000-token verbatim window.
  const selectedReversed: Array<{ index: number; text: string }> = [];
  let remainingTokens = maxTokens;

  for (let i = preCutIndices.length - 1; i >= 0; i -= 1) {
    if (remainingTokens <= 24) break;
    const idx = preCutIndices[i]!;
    const rawText = (serializeMessageContent(messages[idx]?.content) ?? "").trim();
    if (!rawText) continue;
    const rawTokens = estimateTokenCount(rawText) + 8;
    if (rawTokens <= remainingTokens) {
      selectedReversed.push({ index: idx, text: rawText });
      remainingTokens -= rawTokens;
    } else {
      // Deterministic UTF-16 safe clip to fit remaining budget.
      const approxChars = Math.max(64, Math.floor((remainingTokens - 16) * 2.2));
      const clipped = `${sliceUtf16SafeHead(rawText, approxChars)}…[truncated]`;
      selectedReversed.push({ index: idx, text: clipped });
      break;
    }
  }

  return selectedReversed.reverse();
}

function hasPostCutUserOrClearDirective(
  suffix: readonly RedLineSourceMessage[],
): {
  suffixHasGenuineUser: boolean;
  suffixHasToolActivity: boolean;
  suffixHasClearDirective: boolean;
} {
  let suffixHasGenuineUser = false;
  let suffixHasToolActivity = false;
  let suffixHasClearDirective = false;
  for (const msg of suffix) {
    if (!msg) continue;
    if (
      msg.role === "tool" ||
      (msg.role === "assistant" &&
        Array.isArray((msg as { tool_calls?: unknown }).tool_calls) &&
        ((msg as { tool_calls: unknown[] }).tool_calls.length > 0))
    ) {
      suffixHasToolActivity = true;
    }
    if (isGenuineUserMessage(msg)) {
      suffixHasGenuineUser = true;
      const text = serializeMessageContent(msg.content) ?? "";
      if (/^\s*\/(?:forbid|redline)\s+clear(?:\s+.+)?\s*$/im.test(text)) {
        suffixHasClearDirective = true;
      }
    }
  }
  return { suffixHasGenuineUser, suffixHasToolActivity, suffixHasClearDirective };
}

export function buildCompactionAnchorAddendum(args: {
  messages: readonly RedLineSourceMessage[];
  cutIndex: number;
  excludeUserIndices?: ReadonlySet<number>;
  maxRecentUserTurns?: number;
  maxRecentUserTokens?: number;
}): {
  addendum: string;
  ledger: RedLineLedger;
} {
  const safeCut = Math.max(0, Math.min(args.messages.length, args.cutIndex));
  const prefix = args.messages.slice(0, safeCut);
  const suffix = args.messages.slice(safeCut);
  const { suffixHasClearDirective } = hasPostCutUserOrClearDirective(suffix);
  const { suffixHasToolActivity: prefixHasToolActivity } = hasPostCutUserOrClearDirective(prefix);

  // Evaluate red lines and pre-cut user anchors strictly over `prefix` so
  // `summaryMsg[0]` stays 100% C7 byte-invariant across both subsequent tool
  // rounds AND follow-up user turns (any new prohibition in `suffix` is already
  // verbatim in `suffix` AND enforced at the execution layer), unless the user
  // explicitly issued `/forbid clear` in `suffix` to lift a pre-cut rule.
  const ledgerSource = suffixHasClearDirective
    ? [
        ...prefix,
        ...suffix.filter(
          (m) =>
            isGenuineUserMessage(m) &&
            /^\s*\/(?:forbid|redline)\s+clear(?:\s+.+)?\s*$/im.test(
              serializeMessageContent(m.content) ?? "",
            ),
        ),
      ]
    : prefix;
  const ledger = extractRedLineLedger(ledgerSource);
  const redLineSection = formatPinnedRedLinesSection(ledger);

  // Rescue last K=4 pre-cut user turns verbatim whenever the compacted prefix
  // contains tool activity (`prefixHasToolActivity`). Depending solely on `prefix`
  // guarantees 100% C7 prefix stability across turn boundaries AND ensures pre-cut
  // user instructions do not vanish when a short follow-up turn ("继续") arrives.
  const isMidToolStormCut = prefixHasToolActivity;
  const preCutUsers = isMidToolStormCut
    ? selectPreCutRecentVerbatimUserTurns(prefix, prefix.length, {
        maxTurns: args.maxRecentUserTurns,
        maxTokens: args.maxRecentUserTokens,
        excludeUserIndices: args.excludeUserIndices,
      })
    : [];

  const sections: string[] = [];
  if (redLineSection) {
    sections.push(redLineSection);
  }
  if (preCutUsers.length > 0) {
    const userLines = [
      RECENT_USER_ANCHOR_HEADER,
      ...preCutUsers.map((entry, pos) => `[用户原话 #${pos + 1}]: ${entry.text}`),
    ];
    sections.push(userLines.join("\n"));
  }

  return {
    addendum: sections.join("\n\n"),
    ledger,
  };
}

export function matchesDeniedAgentPattern(
  candidate: { agentKey?: string | null; agentName?: string | null },
  deniedPatterns: readonly string[] | undefined,
): string | null {
  if (!deniedPatterns || deniedPatterns.length === 0) return null;
  const key = typeof candidate.agentKey === "string" ? candidate.agentKey.trim() : "";
  const name = typeof candidate.agentName === "string" ? candidate.agentName.trim() : "";
  if (!key && !name) return null;
  const keyLower = key.toLowerCase();
  const nameLower = name.toLowerCase();

  for (const rawPattern of deniedPatterns) {
    const pattern = rawPattern.trim().replace(/^@+/, "");
    if (pattern.length < 2) continue;
    const patternLower = pattern.toLowerCase();
    if (pattern.includes("*")) {
      const re = wildcardPatternToRegExp(pattern);
      if ((key && re.test(key)) || (name && re.test(name))) {
        return rawPattern;
      }
      continue;
    }
    if (
      (keyLower && (keyLower === patternLower || keyLower.includes(patternLower))) ||
      (nameLower && (nameLower === patternLower || nameLower.includes(patternLower)))
    ) {
      return rawPattern;
    }
  }
  return null;
}

// ── Tenant-Scoped Per-Dialog, Turn-Boundary WeakMap & Pluggable ALS Registry ────
// Kept 100% free of `node:*` imports so browser tool bundles (`startAgentRunTool`)
// compile and run cleanly; Node/Bun runtimes register `AsyncLocalStorage` via
// `agent-runtime/redLineScope.node.ts`.

export interface ActiveRedLineScopeHooks {
  run<T>(targets: DeniedExecutionTargets, fn: () => T): T;
  get(): DeniedExecutionTargets | undefined;
}

const MAX_TRACKED_DIALOG_REDLINES = 512;
const dialogRedLineTargetsMap = new Map<string, DeniedExecutionTargets>();
const turnBoundaryRedLineTargetsMap = new WeakMap<object, DeniedExecutionTargets>();
let activeScopeHooks: ActiveRedLineScopeHooks | null = null;
const syncFallbackScopeStack: DeniedExecutionTargets[] = [];

export function registerActiveRedLineScopeHooks(hooks: ActiveRedLineScopeHooks): void {
  activeScopeHooks = hooks;
}

export function mergeDeniedExecutionTargets(
  ...targetGroups: Array<
    | {
        readonly deniedEnvVars?: readonly string[] | null;
        readonly deniedAgentPatterns?: readonly string[] | null;
      }
    | undefined
    | null
  >
): DeniedExecutionTargets {
  const envSet = new Set<string>();
  const agentSet = new Set<string>();
  for (const group of targetGroups) {
    if (!group) continue;
    for (const envName of group.deniedEnvVars ?? []) {
      const trimmed = typeof envName === "string" ? envName.trim() : "";
      if (trimmed && !isProtectedOsEnvVar(trimmed)) {
        envSet.add(trimmed);
      }
    }
    for (const pattern of group.deniedAgentPatterns ?? []) {
      const trimmed = typeof pattern === "string" ? pattern.trim() : "";
      if (trimmed) {
        agentSet.add(trimmed);
      }
    }
  }
  return {
    deniedEnvVars: [...envSet],
    deniedAgentPatterns: [...agentSet],
  };
}

export function rememberTurnBoundaryRedLineTargets(
  boundary: object | null | undefined,
  targets: DeniedExecutionTargets,
): void {
  if (!boundary || (typeof boundary !== "object" && typeof boundary !== "function")) return;
  turnBoundaryRedLineTargetsMap.set(boundary, mergeDeniedExecutionTargets(targets));
}

export function getTurnBoundaryRedLineTargets(
  boundary: object | null | undefined,
): DeniedExecutionTargets | undefined {
  if (!boundary || (typeof boundary !== "object" && typeof boundary !== "function")) {
    return undefined;
  }
  return turnBoundaryRedLineTargetsMap.get(boundary);
}

function formatDialogRedLineScopeKey(
  dialogId: string | undefined | null,
  scopeUserId?: string | null,
): string {
  const id = typeof dialogId === "string" ? dialogId.trim() : "";
  if (!id) return "";
  const scope =
    typeof scopeUserId === "string" && scopeUserId.trim().length > 0
      ? scopeUserId.trim()
      : "local";
  return `${scope}\u0000${id}`;
}

export function rememberDialogRedLineTargets(
  dialogId: string | undefined | null,
  targets: DeniedExecutionTargets,
  scopeUserId?: string | null,
): void {
  const key = formatDialogRedLineScopeKey(dialogId, scopeUserId);
  if (!key) return;
  if (dialogRedLineTargetsMap.has(key)) {
    dialogRedLineTargetsMap.delete(key);
  }
  if (targets.deniedEnvVars.length === 0 && targets.deniedAgentPatterns.length === 0) {
    return;
  }
  dialogRedLineTargetsMap.set(key, {
    deniedEnvVars: [...new Set(targets.deniedEnvVars).values()].filter(
      (name) => !isProtectedOsEnvVar(name),
    ),
    deniedAgentPatterns: [...new Set(targets.deniedAgentPatterns)],
  });
  while (dialogRedLineTargetsMap.size > MAX_TRACKED_DIALOG_REDLINES) {
    const oldestKey = dialogRedLineTargetsMap.keys().next().value;
    if (oldestKey === undefined) break;
    dialogRedLineTargetsMap.delete(oldestKey);
  }
}

export function getDialogRedLineTargets(
  dialogId: string | undefined | null,
  scopeUserId?: string | null,
): DeniedExecutionTargets | undefined {
  const key = formatDialogRedLineScopeKey(dialogId, scopeUserId);
  if (!key) return undefined;
  return dialogRedLineTargetsMap.get(key);
}

export function withActiveRedLineTargets<T>(
  targets: DeniedExecutionTargets,
  run: () => T,
): T {
  if (activeScopeHooks) {
    return activeScopeHooks.run(targets, run);
  }
  syncFallbackScopeStack.push(targets);
  try {
    return run();
  } finally {
    syncFallbackScopeStack.pop();
  }
}

export function getActiveRedLineTargets(): DeniedExecutionTargets | undefined {
  if (activeScopeHooks) {
    return activeScopeHooks.get();
  }
  return syncFallbackScopeStack[syncFallbackScopeStack.length - 1];
}

/**
 * Evaluates incremental current-turn messages on top of pre-compaction dialog red-line
 * targets so `/forbid clear` or `/forbid clear <target>` in the current turn lifts prior
 * compacted targets cleanly while new prohibitions union monotonically.
 */
export function applyRedLineMessagesOverBaseTargets(
  baseTargets: DeniedExecutionTargets | undefined,
  messages: readonly RedLineSourceMessage[],
): DeniedExecutionTargets {
  const seedMessages: RedLineSourceMessage[] = [
    ...(baseTargets?.deniedEnvVars ?? []).map((envName) => ({
      role: "user",
      content: `/forbid env:${envName}`,
    })),
    ...(baseTargets?.deniedAgentPatterns ?? []).map((pattern) => ({
      role: "user",
      content: `/forbid agent:${pattern}`,
    })),
  ];
  const combined = extractRedLineLedger([...seedMessages, ...messages]);
  return {
    deniedEnvVars: combined.deniedEnvVars,
    deniedAgentPatterns: combined.deniedAgentPatterns,
  };
}

export function clearDialogRedLineTargetsForTests(): void {
  dialogRedLineTargetsMap.clear();
}
