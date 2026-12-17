import { formatSkillSlashReference } from "../../agent-runtime/skillSlashReference";

export const FRESH_DIALOG_SLASH_COMMAND = "/new";
export const COMPACT_DIALOG_SLASH_COMMAND = "/compact";

export function isFreshDialogSlashCommand(input: string): boolean {
  return input.trim() === FRESH_DIALOG_SLASH_COMMAND;
}

export function isCompactDialogSlashCommand(input: string): boolean {
  return input.trim() === COMPACT_DIALOG_SLASH_COMMAND;
}

const WORKING_MODE_SLASH_SKILL_SLUGS: Record<string, string> = {
  grill: "grill-me",
  plan: "plan",
  boost: "boost",
  goal: "goal",
};

/**
 * Expands a leading working-mode slash shortcut (`/grill`, `/plan`, `/boost`,
 * `/goal`) into a canonical builtin `/skill@builtin:<slug>` reference so the
 * Web send/queue and server `parseSkillSlashReference` paths preload the
 * corresponding builtin skill. Non-matching inputs are returned unchanged.
 */
export function expandWorkingModeSlashCommand(text: string): string {
  const match = /^\s*\/(grill|plan|boost|goal)(?=\s|$)([\s\S]*)$/i.exec(text);
  if (!match) return text;
  const slug = WORKING_MODE_SLASH_SKILL_SLUGS[match[1]!.toLowerCase()];
  if (!slug) return text;
  const rest = match[2] ?? "";
  return `${formatSkillSlashReference({ source: "builtin", id: slug })}${rest}`;
}

/** Supplied by the caller; the composer never discovers skills or builds tokens. */
export interface SkillCandidate {
  name: string;
  description: string;
  source: string;
  /** Complete, exact slash reference supplied by the upstream skill catalog. */
  token: string;
}

/**
 * Presentation metadata for one completable slash command.
 * Runtime execution semantics stay in useMessageInputSend /
 * resolveChatSendDecision; this only feeds the composer suggestion menu.
 */
export interface SlashCommandSummary {
  command: string;
  name: string;
  /** i18n key resolved in the "chat" namespace with a Chinese fallback. */
  descriptionKey: string;
  descriptionFallback: string;
}

export const SLASH_COMMAND_SUMMARIES: readonly SlashCommandSummary[] = [
  {
    command: FRESH_DIALOG_SLASH_COMMAND,
    name: "new",
    descriptionKey: "slashCommandNewDescription",
    descriptionFallback: "开启新对话",
  },
  {
    command: COMPACT_DIALOG_SLASH_COMMAND,
    name: "compact",
    descriptionKey: "slashCommandCompactDescription",
    descriptionFallback: "压缩当前对话上下文",
  },
  {
    command: "/grill",
    name: "grill",
    descriptionKey: "slashCommandGrillDescription",
    descriptionFallback: "需求追问澄清（grill-me）",
  },
  {
    command: "/plan",
    name: "plan",
    descriptionKey: "slashCommandPlanDescription",
    descriptionFallback: "结构化规划与依赖拆分（plan）",
  },
  {
    command: "/boost",
    name: "boost",
    descriptionKey: "slashCommandBoostDescription",
    descriptionFallback: "高风险深度攻坚与复核（boost）",
  },
  {
    command: "/goal",
    name: "goal",
    descriptionKey: "slashCommandGoalDescription",
    descriptionFallback: "长程目标章程与自治推进（goal）",
  },
];

export interface SlashCommandTriggerState {
  active: boolean;
  kind: "slash-command" | null;
  query: string;
  startIndex: number;
}

export const createInactiveSlashCommandTriggerState =
  (): SlashCommandTriggerState => ({
    active: false,
    kind: null,
    query: "",
    startIndex: -1,
  });

/**
 * Detects an inline slash-command trigger at the cursor.
 * "/" only triggers at the very start of the input or when preceded ONLY by
 * whitespace across the entire prefix (e.g. "   /c", "\n/new", "\t/compact").
 * Text before the slash (e.g. "hello /c", "foo /new", "https://…", "1/2")
 * never triggers. The query must stay whitespace-free until the cursor.
 */
export const resolveSlashCommandTriggerState = (
  value: string,
  cursorIndex: number
): SlashCommandTriggerState => {
  const textValue = value ?? "";
  const cursor = Math.min(Math.max(cursorIndex, 0), textValue.length);

  for (let i = cursor - 1; i >= 0; i -= 1) {
    const ch = textValue[i];

    if (ch === "/") {
      if (textValue.slice(0, i).trim() !== "") {
        break;
      }

      const query = textValue.slice(i + 1, cursor);
      if (/\s/.test(query)) {
        break;
      }

      return {
        active: true,
        kind: "slash-command",
        query,
        startIndex: i,
      };
    }

    if (/\s/.test(ch)) {
      break;
    }
  }

  return createInactiveSlashCommandTriggerState();
};

/** Prefix filter over command names; empty query returns every command. */
export const filterSlashCommandsByQuery = (
  query: string
): SlashCommandSummary[] => {
  const normalizedQuery = (query ?? "").trim().toLowerCase();
  if (!normalizedQuery) return [...SLASH_COMMAND_SUMMARIES];

  return SLASH_COMMAND_SUMMARIES.filter((summary) =>
    summary.name.startsWith(normalizedQuery)
  );
};

/**
 * Builds the fill-only insertion for a selected command: the typed
 * "/query" fragment is replaced by "<command> ". This never executes the
 * command — execution stays on the send path.
 */
export const buildSlashCommandInsertion = ({
  currentValue,
  cursorPos,
  triggerState,
  command,
}: {
  currentValue: string;
  cursorPos: number;
  triggerState: SlashCommandTriggerState;
  command: string;
}): {
  nextText: string;
  nextTriggerState: SlashCommandTriggerState;
  nextHighlightIndex: number;
  command: string;
} | null => {
  if (
    !triggerState.active ||
    triggerState.kind !== "slash-command" ||
    triggerState.startIndex < 0
  ) {
    return null;
  }

  const before = currentValue.slice(0, triggerState.startIndex);
  const after = currentValue.slice(cursorPos);
  const insertText = `${command} `;

  return {
    nextText: `${before}${insertText}${after}`,
    nextTriggerState: createInactiveSlashCommandTriggerState(),
    nextHighlightIndex: 0,
    command,
  };
};
