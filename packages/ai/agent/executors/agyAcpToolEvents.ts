import type { LocalAgentToolEvent } from "../../../agent-runtime/localLoopContract";

export type AgyAcpToolEvent = LocalAgentToolEvent & {
  rawOutput?: string;
  rawInput?: Record<string, unknown>;
};

type AcpLocation = {
  path?: string;
  line?: number;
};

type TrackedAcpToolCall = {
  startedAt: number;
  emittedCall: boolean;
  emittedTerminal: boolean;
  title?: string;
  kind?: string;
  rawInput?: unknown;
  locations?: AcpLocation[];
  lastErrorMessage?: string;
};

export interface AcpPlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: string;
}

export interface AcpRecordedToolCall {
  toolCallId: string;
  toolName: string;
  title: string;
  status: "in_progress" | "completed" | "failed";
  elapsedMs?: number;
  path?: string;
  command?: string;
  query?: string;
  url?: string;
  errorMessage?: string;
}

export function parseAcpPlanUpdate(update: Record<string, unknown>): AcpPlanEntry[] | null {
  const kind = asNonEmptyString(update.sessionUpdate) ?? asNonEmptyString(update.type);
  if (kind !== "plan") return null;
  const rawList = Array.isArray(update.entries)
    ? update.entries
    : Array.isArray(update.steps)
      ? update.steps
      : Array.isArray(update.plan)
        ? update.plan
        : null;
  if (!rawList) return null;
  const entries: AcpPlanEntry[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const content =
      asNonEmptyString(rec.content) ??
      asNonEmptyString(rec.title) ??
      asNonEmptyString(rec.step);
    if (!content) continue;
    const rawStatus = (asNonEmptyString(rec.status) ?? "pending").toLowerCase();
    const status: AcpPlanEntry["status"] =
      rawStatus === "completed" || rawStatus === "done"
        ? "completed"
        : rawStatus === "in_progress" || rawStatus === "active" || rawStatus === "running"
          ? "in_progress"
          : "pending";
    const priority = asNonEmptyString(rec.priority);
    entries.push({
      content,
      status,
      ...(priority ? { priority } : {}),
    });
  }
  return entries;
}

const GENERIC_ACP_TITLES = new Set(["", "tool", "other", "unknown"]);
const DEFAULT_MAX_RAW_OUTPUT_CHARS = 16_384;
const DEFAULT_MAX_RAW_INPUT_VALUE_CHARS = 1_024;
const MAX_RAW_INPUT_KEYS = 32;
const TRUNCATED_SUFFIX = "…[truncated]";
const INLINE_BASE64_DATA_URI_RE = /data:[^;\s"']+;base64,[A-Za-z0-9+/=]{256,}/g;

function scrubInlineBase64(text: string): string {
  return text.replace(INLINE_BASE64_DATA_URI_RE, "data:...;base64,[omitted]");
}

function boundToolText(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  return maxChars > TRUNCATED_SUFFIX.length
    ? `${text.slice(0, maxChars - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`
    : text.slice(0, maxChars);
}

/**
 * 将 ACP 工具的 `rawOutput` / `content` 序列化为有界的纯文本（剥离大段内联 base64 并截断）。
 */
export function serializeBoundedToolOutput(
  rawOutput: unknown,
  maxChars = DEFAULT_MAX_RAW_OUTPUT_CHARS,
): string | undefined {
  if (rawOutput === undefined || rawOutput === null) return undefined;
  if (typeof rawOutput === "string") {
    const scrubbed = scrubInlineBase64(rawOutput).trim();
    if (!scrubbed) return undefined;
    return boundToolText(scrubbed, maxChars);
  }
  if (typeof rawOutput === "number" || typeof rawOutput === "boolean" || typeof rawOutput === "bigint") {
    return boundToolText(String(rawOutput), maxChars);
  }
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(rawOutput);
  } catch {
    serialized = String(rawOutput);
  }
  if (serialized === undefined) return undefined;
  const scrubbed = scrubInlineBase64(serialized).trim();
  if (!scrubbed) return undefined;
  return boundToolText(scrubbed, maxChars);
}

function sanitizeBoundedRawInput(rawInput: unknown): Record<string, unknown> | undefined {
  const rec = parseRawInputRecord(rawInput);
  if (!rec) return undefined;
  const entries = Object.entries(rec);
  if (entries.length === 0) return undefined;

  const out: Record<string, unknown> = {};
  for (const [key, value] of entries.slice(0, MAX_RAW_INPUT_KEYS)) {
    if (value === undefined) continue;
    if (typeof value === "string") {
      out[key] = boundToolText(scrubInlineBase64(value), DEFAULT_MAX_RAW_INPUT_VALUE_CHARS);
      continue;
    }
    if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
      out[key] = value;
      continue;
    }
    const bounded = serializeBoundedToolOutput(value, DEFAULT_MAX_RAW_INPUT_VALUE_CHARS);
    if (bounded !== undefined) {
      out[key] = bounded;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractBoundedRawOutputFromUpdate(update: Record<string, unknown>): string | undefined {
  const source = update.rawOutput ?? update.raw_output ?? update.content;
  if (source === undefined || source === null) return undefined;
  if (Array.isArray(source) && source.length === 0) return undefined;
  const rec = asRecord(source);
  if (rec && Object.keys(rec).length === 0) return undefined;
  return serializeBoundedToolOutput(source);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function isInformativeTitle(title: string | undefined): title is string {
  return Boolean(title && !GENERIC_ACP_TITLES.has(title.toLowerCase()));
}

function parseRawInputRecord(rawInput: unknown): Record<string, unknown> | null {
  const direct = asRecord(rawInput);
  if (direct) return direct;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        return asRecord(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function parseLocations(value: unknown): AcpLocation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parsed: AcpLocation[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    const path = asNonEmptyString(rec.path);
    const line = asPositiveInt(rec.line);
    if (path || line !== undefined) parsed.push({ ...(path ? { path } : {}), ...(line !== undefined ? { line } : {}) });
  }
  return parsed.length > 0 ? parsed : undefined;
}

function extractFirstString(record: Record<string, unknown> | null, keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = asNonEmptyString(record[key]);
    if (value) return value;
  }
  return undefined;
}

function extractErrorText(update: Record<string, unknown>): string | undefined {
  const direct =
    asNonEmptyString(update.error) ??
    asNonEmptyString(update.message) ??
    asNonEmptyString(asRecord(update.error)?.message);
  if (direct) return direct;

  const rawOutput = asRecord(update.rawOutput) ?? asRecord(update.raw_output);
  const rawErr = asNonEmptyString(rawOutput?.error) ?? asNonEmptyString(rawOutput?.stderr) ?? asNonEmptyString(rawOutput?.message);
  if (rawErr) return rawErr;

  if (Array.isArray(update.content)) {
    for (const item of update.content) {
      const rec = asRecord(item);
      const inner = asRecord(rec?.content);
      const text = asNonEmptyString(inner?.text) ?? asNonEmptyString(rec?.text);
      if (text) return text;
    }
  }
  return undefined;
}

function extractStructuredFields(entry: TrackedAcpToolCall): {
  path?: string;
  startLine?: number;
  endLine?: number;
  command?: string;
  query?: string;
  url?: string;
  acpTitle?: string;
} {
  const input = parseRawInputRecord(entry.rawInput);
  const firstLoc = entry.locations?.find((loc) => loc.path);

  const path =
    extractFirstString(input, [
      "path",
      "Path",
      "filePath",
      "file_path",
      "AbsolutePath",
      "TargetFile",
      "SearchPath",
      "SearchDirectory",
      "DirectoryPath",
    ]) ?? firstLoc?.path;

  const startLine =
    asPositiveInt(input?.startLine) ??
    asPositiveInt(input?.StartLine) ??
    asPositiveInt(input?.start_line) ??
    firstLoc?.line;
  const endLine =
    asPositiveInt(input?.endLine) ??
    asPositiveInt(input?.EndLine) ??
    asPositiveInt(input?.end_line);

  const command = extractFirstString(input, ["command", "Command", "CommandLine", "command_line", "cmd", "Cmd"]);
  const query = extractFirstString(input, ["query", "Query", "pattern", "Pattern", "search_query"]);
  const url = extractFirstString(input, ["url", "Url", "URL"]);

  const role = extractFirstString(input, ["Role", "role"]);
  const toolSummary = extractFirstString(input, ["toolSummary", "description", "Description"]);

  let acpTitle: string | undefined;
  if (isInformativeTitle(entry.title)) {
    acpTitle = entry.title;
  }
  if (toolSummary && (!acpTitle || /^(?:run_command|exec_shell|bash|shell|terminal)$/i.test(acpTitle))) {
    acpTitle = toolSummary;
  } else if (role && (!acpTitle || /^(?:invoke_subagent|subagent|agent|task)$/i.test(acpTitle))) {
    acpTitle = role;
  }

  return {
    ...(path ? { path } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(command ? { command } : {}),
    ...(query ? { query } : {}),
    ...(url ? { url } : {}),
    ...(acpTitle ? { acpTitle } : {}),
  };
}

function resolveCanonicalToolName(
  entry: TrackedAcpToolCall,
  fields: ReturnType<typeof extractStructuredFields>,
): string {
  const kind = entry.kind?.toLowerCase();
  const title = entry.title;

  if (kind === "read") {
    return fields.path ? "readFile" : (isInformativeTitle(title) ? title : "readFile");
  }
  if (kind === "execute") {
    return "runCommand";
  }
  if (kind === "edit" || kind === "move") {
    if (fields.path) {
      return title && /\b(write|create)\b/i.test(title) ? "writeFile" : "editFile";
    }
    return isInformativeTitle(title) ? title : "editFile";
  }
  if (kind === "search") {
    if (fields.query || fields.path) {
      return title && /\bweb\b/i.test(title) ? "exa_search" : "searchFiles";
    }
    return isInformativeTitle(title) ? title : "searchFiles";
  }
  if (kind === "fetch") {
    return fields.url ? "fetchWebpage" : (isInformativeTitle(title) ? title : "fetchWebpage");
  }
  if (kind === "delete") {
    return isInformativeTitle(title) ? title : "deleteFile";
  }

  // When ACP omits `kind` or marks it `other`, infer from structured inputs if available.
  if (fields.command) return "runCommand";
  if (fields.url && (!title || /\b(fetch|url|web)\b/i.test(title))) return "fetchWebpage";
  if (isInformativeTitle(title)) return title;
  if (fields.query) return "searchFiles";
  if (fields.path) return "readFile";
  return kind && kind !== "other" ? kind : "tool";
}

/**
 * Per-turn ACP `tool_call` / `tool_call_update` normalizer shared by
 * `AgyAcpSession` and `AgyAcpSharedDaemon`.
 *
 * ACP streams an initial `tool_call` (with `title`, `kind`, `rawInput`, `locations`)
 * followed by one or more `tool_call_update` frames that often omit earlier fields
 * and only carry `{ toolCallId, status: "completed" }`. Caching per `toolCallId`
 * preserves full context, computes `elapsedMs`, and projects structured metadata
 * (`path`, `command`, `query`, `url`, `acpTitle`, `acpKind`) for TUI rendering.
 */
export class AgyAcpToolEventTracker {
  private readonly calls = new Map<string, TrackedAcpToolCall>();
  private readonly now: () => number;
  private readonly cliProvider: string;

  constructor(now: () => number = () => Date.now(), cliProvider = "agy") {
    this.now = now;
    this.cliProvider = cliProvider;
  }

  /** 返回本轮所有已记录工具调用的结构化轨迹（供持久化入 Dialog trace / 回放摘要）。 */
  getRecordedTrace(): AcpRecordedToolCall[] {
    const out: AcpRecordedToolCall[] = [];
    for (const [toolCallId, entry] of this.calls.entries()) {
      const fields = extractStructuredFields(entry);
      const toolName = resolveCanonicalToolName(entry, fields);
      const title = fields.acpTitle ?? entry.title ?? toolName;
      const status: AcpRecordedToolCall["status"] = entry.emittedTerminal
        ? entry.lastErrorMessage
          ? "failed"
          : "completed"
        : "in_progress";
      out.push({
        toolCallId,
        toolName,
        title,
        status,
        ...(entry.emittedTerminal ? { elapsedMs: Math.max(0, this.now() - entry.startedAt) } : {}),
        ...(fields.path ? { path: fields.path } : {}),
        ...(fields.command ? { command: fields.command } : {}),
        ...(fields.query ? { query: fields.query } : {}),
        ...(fields.url ? { url: fields.url } : {}),
        ...(entry.lastErrorMessage ? { errorMessage: entry.lastErrorMessage } : {}),
      });
    }
    return out;
  }

  /** 生成紧凑的单行工具摘要列表（供进程重建降级重放时提示模型本会话已完成的操作）。 */
  getCompactSummaries(): string[] {
    return this.getRecordedTrace().map((item) => {
      const target = item.path ?? item.command ?? item.query ?? item.url ?? "";
      const suffix = target ? ` (${target.slice(0, 120)})` : "";
      return `${item.toolName}${suffix} [${item.status}]`;
    });
  }

  /** Number of tracked tool calls that have started but not yet reached completed/failed. */
  get inFlightCount(): number {
    let count = 0;
    for (const entry of this.calls.values()) {
      if (!entry.emittedTerminal) count += 1;
    }
    return count;
  }

  handleUpdate(
    update: Record<string, unknown>,
    round: number,
  ): AgyAcpToolEvent | null {
    const kind = asNonEmptyString(update.sessionUpdate) ?? asNonEmptyString(update.type);
    if (kind !== "tool_call" && kind !== "tool_call_update") return null;

    const toolCallId = asNonEmptyString(update.toolCallId) ?? asNonEmptyString(update.tool_call_id);
    if (!toolCallId) return null;

    let entry = this.calls.get(toolCallId);
    if (!entry) {
      entry = {
        startedAt: this.now(),
        emittedCall: false,
        emittedTerminal: false,
      };
      this.calls.set(toolCallId, entry);
    }

    const incomingTitle = asNonEmptyString(update.title);
    if (incomingTitle && (!entry.title || isInformativeTitle(incomingTitle))) {
      entry.title = incomingTitle;
    }

    const incomingKind = asNonEmptyString(update.kind);
    if (incomingKind && (!entry.kind || incomingKind.toLowerCase() !== "other")) {
      entry.kind = incomingKind;
    }

    const incomingRawInput = update.rawInput ?? update.raw_input;
    if (incomingRawInput !== undefined && incomingRawInput !== null) {
      const incomingRec = parseRawInputRecord(incomingRawInput);
      if (incomingRec) {
        if (Object.keys(incomingRec).length > 0) {
          const prevRec = parseRawInputRecord(entry.rawInput);
          entry.rawInput = prevRec ? { ...prevRec, ...incomingRec } : incomingRec;
        }
      } else if (typeof incomingRawInput === "string") {
        if (incomingRawInput.trim().length > 0) entry.rawInput = incomingRawInput;
      } else {
        entry.rawInput = incomingRawInput;
      }
    }

    const incomingLocations = parseLocations(update.locations);
    if (incomingLocations) {
      entry.locations = incomingLocations;
    }

    const errorText = extractErrorText(update);
    if (errorText) {
      entry.lastErrorMessage = errorText;
    }

    const status = (asNonEmptyString(update.status) ?? "").toLowerCase();
    const fields = extractStructuredFields(entry);
    const toolName = resolveCanonicalToolName(entry, fields);
    const displayTitle = fields.acpTitle ?? entry.title ?? toolName;

    const metadata: Record<string, unknown> = {
      source: "cli-external",
      cliProvider: this.cliProvider,
      ...(entry.kind ? { acpKind: entry.kind } : {}),
      ...(fields.acpTitle ? { acpTitle: fields.acpTitle } : {}),
      ...(fields.path ? { path: fields.path } : {}),
      ...(fields.startLine !== undefined ? { startLine: fields.startLine } : {}),
      ...(fields.endLine !== undefined ? { endLine: fields.endLine } : {}),
      ...(fields.command ? { command: fields.command } : {}),
      ...(fields.query ? { query: fields.query } : {}),
      ...(fields.url ? { url: fields.url } : {}),
    };

    if (status === "pending" || status === "in_progress" || status === "") {
      if (entry.emittedCall) return null;
      entry.emittedCall = true;
      const rawInput = sanitizeBoundedRawInput(entry.rawInput);
      return {
        type: "tool-call",
        round,
        toolCallId,
        toolName,
        summary: `Tool call: ${displayTitle}`,
        metadata,
        ...(rawInput ? { rawInput } : {}),
      };
    }

    if (status === "completed") {
      if (entry.emittedTerminal) return null;
      entry.emittedTerminal = true;
      const elapsedMs = Math.max(0, this.now() - entry.startedAt);
      const rawInput = sanitizeBoundedRawInput(entry.rawInput);
      const rawOutput = extractBoundedRawOutputFromUpdate(update);
      return {
        type: "tool-result",
        round,
        toolCallId,
        toolName,
        elapsedMs,
        summary: `Tool completed: ${displayTitle}`,
        metadata,
        ...(rawInput ? { rawInput } : {}),
        ...(rawOutput !== undefined ? { rawOutput } : {}),
      };
    }

    if (status === "failed") {
      if (entry.emittedTerminal) return null;
      entry.emittedTerminal = true;
      const elapsedMs = Math.max(0, this.now() - entry.startedAt);
      const message = entry.lastErrorMessage ?? `Tool failed: ${displayTitle}`;
      const rawInput = sanitizeBoundedRawInput(entry.rawInput);
      const rawOutput = extractBoundedRawOutputFromUpdate(update);
      return {
        type: "tool-error",
        round,
        toolCallId,
        toolName,
        elapsedMs,
        message,
        summary: `Tool error: ${displayTitle}`,
        metadata,
        ...(rawInput ? { rawInput } : {}),
        ...(rawOutput !== undefined ? { rawOutput } : {}),
      };
    }

    return null;
  }
}
