/**
 * Anthropic-License-Compliant Claude Code Bidirectional `stream-json` Native Client.
 *
 * Legal & Compliance Invariants (Anthropic *Legal and compliance > Authentication and credential use*):
 * 1. Nolo MUST ONLY invoke the end-user's **unmodified official `claude` binary** via documented
 *    public CLI flags (`-p`, `--verbose`, `--input-format stream-json`,
 *    `--output-format stream-json`, `--include-partial-messages`, `--permission-prompt-tool stdio`,
 *    `--resume`, `--mcp-config`, `--add-dir`, `--append-system-prompt`, `--model`, `--effort`).
 * 2. Nolo MUST NEVER read, parse, extract, harvest, or forward `~/.claude*` credential files or
 *    `claude.ai` OAuth tokens (`sk-ant-oat*`). The unmodified `claude` subprocess handles its own
 *    authentication directly with Anthropic.
 * 3. Any temporary `--mcp-config` file containing Nolo's own `/mcp` HTTP header token MUST be
 *    written with mode `0o600` inside an isolated `0o700` temp directory and unlinked/removed on
 *    process exit or session close/dispose.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { AgentRuntimeCompleteOptions } from "../../../agent-runtime/hostAdapter";
import type { LocalAgentToolEvent } from "../../../agent-runtime/localLoopContract";
import type { RawUsage } from "../../token/types";
import {
  attachExecutionStoppedPromise,
  buildCliProcessEnv,
  CliProviderQuotaError,
  detectCliProviderQuotaLimit,
  terminateCliProcessGroupEscalating,
} from "../cliExecutor";
import {
  deletePersistedAcpSession,
  loadPersistedAcpSession,
  savePersistedAcpSession,
} from "./acpSessionStore";
import type { AgyAcpMcpServerConfig } from "./agyAcpClient";
import type { AcpImageInputLike } from "./agyAcpImages";
import { resolveAgyAcpMcpServers, type AutoNoloAcpMcpContext } from "./agyAcpMcpConfig";
import {
  isAcpToolAllowedByFence,
  resolveAcpPermissionDecision,
  resolveAcpSandboxPath,
  type AcpPermissionHandler,
  type AcpToolFencePolicy,
} from "./agyAcpPermission";
import type { AcpResourceInput } from "./agyAcpResources";
import { serializeBoundedToolOutput, type AcpRecordedToolCall } from "./agyAcpToolEvents";

export const CLAUDE_STREAM_JSON_NO_OUTPUT_TIMEOUT_MS = 180_000;
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000;
const CANCEL_GRACE_MS = 800;
const STDERR_TAIL_CHARS = 4_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_PDF_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES = 256 * 1024;

const IMAGE_EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

const TEXT_RESOURCE_EXTS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".xml",
  ".html",
  ".css",
  ".scss",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".py",
  ".rb",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".cpp",
  ".cc",
  ".h",
  ".hpp",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".csv",
  ".tsv",
  ".log",
  ".env",
]);

export type ClaudeStreamJsonTimeoutKind = "no_output" | "total";

export interface ClaudeStreamJsonTimeoutDetail {
  kind: ClaudeStreamJsonTimeoutKind;
  lastEventKind: string;
  idleMs: number;
}

export class ClaudeStreamJsonTimeoutError extends Error {
  readonly kind: ClaudeStreamJsonTimeoutKind | "unspecified";
  readonly lastEventKind: string;
  readonly idleMs: number;

  constructor(detail?: ClaudeStreamJsonTimeoutDetail) {
    super(
      detail === undefined
        ? "Claude stream-json turn timed out"
        : detail.kind === "no_output"
          ? `Claude stream-json turn stalled (no output for ${Math.round(detail.idleMs / 1000)}s, ` +
            `lastEvent=${detail.lastEventKind})`
          : `Claude stream-json turn total timeout (lastEvent=${detail.lastEventKind}, idle=${detail.idleMs}ms)`,
    );
    this.name = "ClaudeStreamJsonTimeoutError";
    this.kind = detail?.kind ?? "unspecified";
    this.lastEventKind = detail?.lastEventKind ?? "unspecified";
    this.idleMs = detail?.idleMs ?? 0;
  }
}

export type ClaudeNormalizedUsage = RawUsage & {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

export interface ClaudeStreamJsonConfig {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Override executable path (or `.ts`/`.js` script path for test mock servers). */
  binPath?: string;
  binArgs?: string[];
  model?: string;
  /** Must be `true` (or `NOLO_CLAUDE_CLI_ALLOW_MODEL=1`) to forward `--model`. */
  allowModel?: boolean;
  reasoningEffort?: string;
  systemPrompt?: string;
  yolo?: boolean;
  interactiveApproval?: boolean;
  onPermissionRequest?: AcpPermissionHandler;
  toolFence?: AcpToolFencePolicy;
  resumeSessionId?: string;
  addDirs?: string[];
  mcpServers?: AgyAcpMcpServerConfig[];
  autoNoloMcp?: AutoNoloAcpMcpContext;
  idleTimeoutMs?: number;
  /** Ephemeral one-shot run: skips reading/writing `acpSessionStore`. */
  ephemeral?: boolean;
}

export interface ClaudeStreamJsonPromptOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  noOutputTimeoutMs?: number;
  imageInputs?: readonly AcpImageInputLike[];
  resourceInputs?: readonly AcpResourceInput[];
  onChunk?: (text: string) => void;
  onThoughtChunk?: (text: string) => void;
  onToolEvent?: AgentRuntimeCompleteOptions["onToolEvent"];
  onPermissionRequest?: AcpPermissionHandler;
  toolEventRound?: number;
}

export interface ClaudeStreamJsonTurnResult {
  text: string;
  raw: string;
  elapsed: number;
  usage?: ClaudeNormalizedUsage;
  warnings?: string[];
  sessionId?: string;
  sessionLoaded?: boolean;
  reasoningText?: string;
  toolTrace?: AcpRecordedToolCall[];
}

type ClaudeContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } | { type: "url"; url: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } };

// ── Feature Flag & Flag/Error Helpers ─────────────────────────────────────────

export function isClaudeStreamJsonEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.NOLO_CLAUDE_STREAM_JSON ?? "").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

export function isUnsupportedClaudeStreamJsonError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (!msg) return false;
  return (
    /unknown option|unrecognized/i.test(msg) ||
    /--input-format|--permission-prompt-tool|--include-partial-messages/i.test(msg)
  );
}

// ── Small Pure Helpers ────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function createAbortError(message = "Claude stream-json execution aborted"): DOMException {
  return new DOMException(message, "AbortError");
}

function mapReasoningEffort(raw: string | undefined): string | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "xhigh" || normalized === "ultra") return "max";
  if (
    normalized === "low" ||
    normalized === "medium" ||
    normalized === "high" ||
    normalized === "max"
  ) {
    return normalized;
  }
  return undefined;
}

function inferToolKind(toolName: string): string {
  const lower = toolName.trim().toLowerCase();
  if (
    lower === "bash" ||
    lower === "shell" ||
    lower === "terminal" ||
    lower === "run_command" ||
    lower === "runcommand" ||
    lower === "execshell" ||
    lower === "exec"
  ) {
    return "execute";
  }
  if (
    lower === "write" ||
    lower === "edit" ||
    lower === "multiedit" ||
    lower === "notebookedit" ||
    lower === "write_file" ||
    lower === "edit_file" ||
    lower === "writefile" ||
    lower === "editfile"
  ) {
    return "edit";
  }
  if (lower === "read" || lower === "view" || lower === "read_file" || lower === "readfile") {
    return "read";
  }
  if (
    lower === "glob" ||
    lower === "grep" ||
    lower === "search" ||
    lower === "websearch" ||
    lower === "searchfiles"
  ) {
    return "search";
  }
  if (lower === "webfetch" || lower === "fetchwebpage") {
    return "fetch";
  }
  if (lower === "delete" || lower === "deletefile" || lower === "remove") {
    return "delete";
  }
  return "other";
}

function isWriteToolName(toolName: string): boolean {
  const kind = inferToolKind(toolName);
  return kind === "edit" || kind === "delete" || kind === "move";
}

function extractToolTargetPath(input: Record<string, unknown>): string | undefined {
  return (
    asNonEmptyString(input.file_path) ??
    asNonEmptyString(input.path) ??
    asNonEmptyString(input.notebook_path) ??
    asNonEmptyString(input.filePath) ??
    asNonEmptyString(input.Path)
  );
}

function formatToolSummary(toolName: string, input: Record<string, unknown>, prefix: string): string {
  const path = extractToolTargetPath(input);
  const command = asNonEmptyString(input.command) ?? asNonEmptyString(input.cmd);
  const query = asNonEmptyString(input.query) ?? asNonEmptyString(input.pattern);
  const detail = command ?? path ?? query;
  return detail ? `${prefix}: ${toolName} (${detail.slice(0, 120)})` : `${prefix}: ${toolName}`;
}

function toCompactToolSummary(toolName: string, input: Record<string, unknown>, status: string): string {
  const path = extractToolTargetPath(input);
  const command = asNonEmptyString(input.command) ?? asNonEmptyString(input.cmd);
  const query = asNonEmptyString(input.query) ?? asNonEmptyString(input.pattern);
  const target = path ?? command ?? query ?? "";
  const suffix = target ? ` (${target.slice(0, 120)})` : "";
  return `${toolName}${suffix} [${status}]`;
}

export function normalizeClaudeStreamJsonUsage(value: unknown): ClaudeNormalizedUsage | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const inputRaw = asFiniteNumber(rec.input_tokens);
  const outputRaw = asFiniteNumber(rec.output_tokens);
  const cacheReadRaw = asFiniteNumber(rec.cache_read_input_tokens);
  const cacheCreationRaw = asFiniteNumber(rec.cache_creation_input_tokens);
  if (
    inputRaw === undefined &&
    outputRaw === undefined &&
    cacheReadRaw === undefined &&
    cacheCreationRaw === undefined
  ) {
    return undefined;
  }
  const input = Math.max(0, Math.floor(inputRaw ?? 0));
  const output = Math.max(0, Math.floor(outputRaw ?? 0));
  const cacheRead = Math.max(0, Math.floor(cacheReadRaw ?? 0));
  const cacheCreation = Math.max(0, Math.floor(cacheCreationRaw ?? 0));
  const promptTokens = input + cacheRead + cacheCreation;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: output,
    total_tokens: promptTokens + output,
    input_tokens: input,
    output_tokens: output,
    cached_tokens: cacheRead,
    ...(cacheReadRaw !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheCreationRaw !== undefined ? { cache_creation_input_tokens: cacheCreation } : {}),
  };
}

// ── Multimodal Content Block Builders ─────────────────────────────────────────

function sniffImageMime(buf: Buffer, filePath: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString("ascii") === "GIF87a" ||
      buf.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    return "image/gif";
  }
  const ext = extname(filePath).toLowerCase();
  return IMAGE_EXT_TO_MIME[ext] ?? "image/png";
}

function resolveLocalPathFromSource(source: string, cwd: string, materializedPath?: string): string | null {
  if (materializedPath?.trim()) {
    return isAbsolute(materializedPath.trim())
      ? materializedPath.trim()
      : resolve(cwd, materializedPath.trim());
  }
  const trimmed = source.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) {
    return null;
  }
  const fileMatch = /^file:\/\/(.+)$/i.exec(trimmed);
  if (fileMatch) {
    let decoded = fileMatch[1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep raw decoded slice if malformed.
    }
    return isAbsolute(decoded) ? decoded : resolve(cwd, decoded);
  }
  return isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
}

function parseDataUriPayload(
  source: string,
): { mimeType: string; isBase64: boolean; payload: string } | null {
  const match = /^data:([^;,]+)?((?:;[^;,]+)*?)(;base64)?,([\s\S]*)$/i.exec(source.trim());
  if (!match) return null;
  return {
    mimeType: (match[1] || "application/octet-stream").trim().toLowerCase(),
    isBase64: Boolean(match[3]),
    payload: match[4] ?? "",
  };
}

function buildImageBlocks(
  inputs: readonly AcpImageInputLike[] | undefined,
  cwd: string,
): ClaudeContentBlock[] {
  if (!inputs || inputs.length === 0) return [];
  const blocks: ClaudeContentBlock[] = [];
  for (const item of inputs) {
    const src = item.source?.trim() ?? "";
    if (!src) continue;

    if (src.startsWith("data:")) {
      const parsed = parseDataUriPayload(src);
      if (parsed && parsed.isBase64 && parsed.mimeType.startsWith("image/")) {
        const data = parsed.payload.replace(/\s+/g, "");
        if (data) {
          blocks.push({
            type: "image",
            source: { type: "base64", media_type: parsed.mimeType, data },
          });
          continue;
        }
      }
    }

    const localPath = resolveLocalPathFromSource(src, cwd, item.materializedPath);
    if (localPath && existsSync(localPath)) {
      try {
        const stat = statSync(localPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_INLINE_IMAGE_BYTES) {
          const buf = readFileSync(localPath);
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: sniffImageMime(buf, localPath),
              data: buf.toString("base64"),
            },
          });
          continue;
        }
      } catch {
        // Fall through to text fallback below.
      }
    }

    if (/^https?:\/\//i.test(src)) {
      blocks.push({
        type: "image",
        source: { type: "url", url: src },
      });
      continue;
    }

    blocks.push({ type: "text", text: `[Attached image: ${src}]` });
  }
  return blocks;
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isTextResourceCandidate(localPath: string, mimeType?: string): boolean {
  const mime = mimeType?.toLowerCase().split(";")[0]?.trim() ?? "";
  if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml") {
    return true;
  }
  if (mime && mime !== "application/octet-stream") {
    return false;
  }
  return TEXT_RESOURCE_EXTS.has(extname(localPath).toLowerCase());
}

function buildResourceBlocks(
  inputs: readonly AcpResourceInput[] | undefined,
  cwd: string,
): ClaudeContentBlock[] {
  if (!inputs || inputs.length === 0) return [];
  const blocks: ClaudeContentBlock[] = [];
  for (const item of inputs) {
    const src = item.source?.trim() ?? "";
    if (!src) continue;
    const explicitName = item.name?.trim();
    const explicitMime = item.mimeType?.trim().toLowerCase();

    // 1. PDF data URI
    if (src.startsWith("data:")) {
      const parsed = parseDataUriPayload(src);
      const mime = explicitMime || parsed?.mimeType || "";
      if (parsed && parsed.isBase64 && mime === "application/pdf") {
        const cleanData = parsed.payload.replace(/\s+/g, "");
        if (cleanData && Buffer.byteLength(cleanData, "base64") <= MAX_INLINE_PDF_BYTES) {
          blocks.push({
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: cleanData },
          });
          continue;
        }
      }
      if (item.text !== undefined && Buffer.byteLength(item.text, "utf8") <= MAX_INLINE_TEXT_BYTES) {
        const label = explicitName || "resource";
        blocks.push({
          type: "text",
          text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(label)}">\n${item.text}\n</resource>`,
        });
        continue;
      }
      if (parsed && (mime.startsWith("text/") || mime === "application/json")) {
        try {
          const decoded = parsed.isBase64
            ? Buffer.from(parsed.payload.replace(/\s+/g, ""), "base64").toString("utf8")
            : decodeURIComponent(parsed.payload);
          if (Buffer.byteLength(decoded, "utf8") <= MAX_INLINE_TEXT_BYTES) {
            const label = explicitName || "resource";
            blocks.push({
              type: "text",
              text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(label)}">\n${decoded}\n</resource>`,
            });
            continue;
          }
        } catch {
          // Fall through to attachment fallback.
        }
      }
      blocks.push({ type: "text", text: `[Attached resource: ${explicitName || src}]` });
      continue;
    }

    // 2. Inline text provided explicitly (works for URLs or virtual resources)
    if (item.text !== undefined && Buffer.byteLength(item.text, "utf8") <= MAX_INLINE_TEXT_BYTES) {
      const label = explicitName || basename(src) || "resource";
      blocks.push({
        type: "text",
        text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(label)}">\n${item.text}\n</resource>`,
      });
      continue;
    }

    // 3. Remote URL without inline text
    if (/^https?:\/\//i.test(src)) {
      const label = explicitName ? `${explicitName} (${src})` : src;
      blocks.push({ type: "text", text: `[Attached resource: ${label}]` });
      continue;
    }

    // 4. Local file (PDF <= 10 MB or UTF-8 text/code <= 256 KB)
    const localPath = resolveLocalPathFromSource(src, cwd);
    if (localPath && existsSync(localPath)) {
      try {
        const stat = statSync(localPath);
        if (stat.isFile()) {
          const isPdf =
            explicitMime === "application/pdf" || extname(localPath).toLowerCase() === ".pdf";
          if (isPdf && stat.size > 0 && stat.size <= MAX_INLINE_PDF_BYTES) {
            const buf = readFileSync(localPath);
            blocks.push({
              type: "document",
              source: {
                type: "base64",
                media_type: "application/pdf",
                data: buf.toString("base64"),
              },
            });
            continue;
          }
          if (stat.size <= MAX_INLINE_TEXT_BYTES && isTextResourceCandidate(localPath, explicitMime)) {
            const buf = readFileSync(localPath);
            if (!buf.includes(0)) {
              const label = explicitName || basename(localPath);
              blocks.push({
                type: "text",
                text: `<resource uri="${escapeXmlAttr(src)}" name="${escapeXmlAttr(label)}">\n${buf.toString("utf8")}\n</resource>`,
              });
              continue;
            }
          }
        }
      } catch {
        // Fall through to attachment fallback.
      }
    }

    blocks.push({ type: "text", text: `[Attached resource: ${explicitName || src}]` });
  }
  return blocks;
}

export function buildClaudeStreamJsonUserContent(
  userText: string,
  options: Pick<ClaudeStreamJsonPromptOptions, "imageInputs" | "resourceInputs">,
  cwd: string,
): string | ClaudeContentBlock[] {
  const blocks: ClaudeContentBlock[] = [
    ...buildImageBlocks(options.imageInputs, cwd),
    ...buildResourceBlocks(options.resourceInputs, cwd),
    { type: "text", text: userText },
  ];
  if (blocks.length === 1 && blocks[0]!.type === "text") {
    return userText;
  }
  return blocks;
}

// ── Watchdog ──────────────────────────────────────────────────────────────────

interface TurnWatchdog {
  readonly promise: Promise<never>;
  noteActivity(eventKind: string): void;
  dispose(): void;
}

function createTurnWatchdog(options: { totalMs: number; noOutputMs: number }): TurnWatchdog {
  let lastEventKind = "turn-start";
  let lastActivityAt = Date.now();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let totalTimer: ReturnType<typeof setTimeout> | null = null;
  let settled = false;
  let rejectPromise: (error: Error) => void = () => {};
  const promise = new Promise<never>((_resolve, reject) => {
    rejectPromise = reject;
  });
  promise.catch(() => {});

  const clearIdle = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const clearTotal = () => {
    if (totalTimer) {
      clearTimeout(totalTimer);
      totalTimer = null;
    }
  };
  const dispose = () => {
    clearIdle();
    clearTotal();
  };
  const fire = (kind: ClaudeStreamJsonTimeoutKind) => {
    if (settled) return;
    settled = true;
    dispose();
    rejectPromise(
      new ClaudeStreamJsonTimeoutError({
        kind,
        lastEventKind,
        idleMs: Date.now() - lastActivityAt,
      }),
    );
  };
  const armIdle = () => {
    clearIdle();
    if (options.noOutputMs <= 0) return;
    idleTimer = setTimeout(() => fire("no_output"), Math.min(options.noOutputMs, MAX_TIMER_DELAY_MS));
    (idleTimer as { unref?: () => void }).unref?.();
  };

  armIdle();
  if (options.totalMs > 0) {
    totalTimer = setTimeout(() => fire("total"), Math.min(options.totalMs, MAX_TIMER_DELAY_MS));
    (totalTimer as { unref?: () => void }).unref?.();
  }

  return {
    promise,
    noteActivity(eventKind: string) {
      if (settled) return;
      lastEventKind = eventKind;
      lastActivityAt = Date.now();
      armIdle();
    },
    dispose,
  };
}

// ── Spawn Command & MCP Config Materialization ───────────────────────────────

function serializeMcpServersConfig(
  servers: readonly AgyAcpMcpServerConfig[],
): { mcpServers: Record<string, Record<string, unknown>> } {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const server of servers) {
    if ("url" in server) {
      const headers =
        server.headers && server.headers.length > 0
          ? Object.fromEntries(server.headers.map((h) => [h.name, h.value]))
          : undefined;
      mcpServers[server.name] = {
        type: server.type,
        url: server.url,
        ...(headers ? { headers } : {}),
      };
    } else {
      const env =
        server.env && server.env.length > 0
          ? Object.fromEntries(server.env.map((e) => [e.name, e.value]))
          : undefined;
      mcpServers[server.name] = {
        command: server.command,
        ...(server.args && server.args.length > 0 ? { args: server.args } : {}),
        ...(env ? { env } : {}),
      };
    }
  }
  return { mcpServers };
}

export function buildClaudeStreamJsonSpawnArgs(
  config: ClaudeStreamJsonConfig,
  options: {
    resumeSessionId?: string | null;
    mcpConfigPath?: string | null;
    env?: Record<string, string | undefined>;
  } = {},
): string[] {
  const args = [
    "-p",
    "--verbose",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--permission-prompt-tool",
    "stdio",
  ];

  const systemPrompt = config.systemPrompt?.trim();
  if (systemPrompt) {
    args.push("--append-system-prompt", systemPrompt);
  }

  const model = config.model?.trim();
  const allowModel =
    config.allowModel === true ||
    (options.env?.NOLO_CLAUDE_CLI_ALLOW_MODEL ??
      config.env?.NOLO_CLAUDE_CLI_ALLOW_MODEL ??
      process.env.NOLO_CLAUDE_CLI_ALLOW_MODEL) === "1";
  if (model && allowModel) {
    args.push("--model", model);
  }

  const effort = mapReasoningEffort(config.reasoningEffort);
  if (effort) {
    args.push("--effort", effort);
  }

  for (const dir of config.addDirs ?? []) {
    const trimmed = dir?.trim();
    if (trimmed) {
      args.push("--add-dir", trimmed);
    }
  }

  if (options.mcpConfigPath && config.toolFence?.disallowAllTools !== true) {
    args.push("--mcp-config", options.mcpConfigPath);
  }

  const resumeId = options.resumeSessionId?.trim();
  if (resumeId) {
    args.push("--resume", resumeId);
  }

  return args;
}

function resolveClaudeSpawnExecutable(config: ClaudeStreamJsonConfig): {
  command: string;
  prefixArgs: string[];
} {
  const envBin = config.env?.CLAUDE_BIN?.trim() || process.env.CLAUDE_BIN?.trim();
  const rawBin = config.binPath?.trim() || envBin || "claude";
  if (/\.(ts|tsx|mts|js|mjs|cjs)$/i.test(rawBin)) {
    return {
      command: process.execPath,
      prefixArgs: [...(config.binArgs ?? []), rawBin],
    };
  }
  return {
    command: rawBin,
    prefixArgs: [...(config.binArgs ?? [])],
  };
}

// ── Active Turn Handler State ─────────────────────────────────────────────────

interface ActiveTurnContext {
  options: ClaudeStreamJsonPromptOptions;
  round: number;
  cwd: string;
  watchdog: TurnWatchdog;
  streamedText: string[];
  stepStreamedText: string[];
  stepStreamedThinking: boolean;
  fallbackAssistantText: string[];
  reasoningText: string[];
  knownToolNames: Map<string, string>;
  toolInputs: Map<string, Record<string, unknown>>;
  toolStartedAt: Map<string, number>;
  emittedToolCalls: Set<string>;
  emittedToolResults: Set<string>;
  recordedTools: Map<string, AcpRecordedToolCall>;
  compactSummaries: string[];
  droppedCallbacks: number;
  interrupted: boolean;
  settled: boolean;
  resolveTurn: (value: {
    text: string;
    rawLines: string[];
    usage?: ClaudeNormalizedUsage;
    reasoningText: string;
    toolTrace: AcpRecordedToolCall[];
    compactSummaries: string[];
    sessionId?: string;
  }) => void;
  rejectTurn: (err: Error) => void;
  rawLines: string[];
}

// ── Client Class ──────────────────────────────────────────────────────────────

export class ClaudeStreamJsonClient {
  private proc: ChildProcess | null = null;
  private stdoutBuffer = "";
  private readonly stdoutDecoder = new StringDecoder("utf8");
  private stderrTail = "";
  private claudeSessionId: string | null = null;
  private state: "idle" | "starting" | "warm" | "closed" = "idle";
  private terminating = false;
  private retired = false;
  private terminatePromise: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private turnQueue: Promise<unknown> = Promise.resolve();
  private history: Array<{ role: "user" | "assistant"; content: string }> = [];
  private toolSummaries: string[] = [];
  private readonly sessionAllowedTools = new Set<string>();
  private activeTurn: ActiveTurnContext | null = null;
  private mcpConfigDir: string | null = null;
  private mcpConfigFile: string | null = null;
  private spawnedWithResume = false;
  private resumedTurnCompleted = false;
  private explicitResumeConsumed = false;
  private sessionResumedInLastSpawn = false;
  private lastEventKind = "none";
  private readonly warnings: string[] = [];

  constructor(
    private key: string,
    private config: ClaudeStreamJsonConfig,
  ) {}

  isWarm(): boolean {
    return this.state === "warm" && this.proc !== null;
  }

  hasHistory(): boolean {
    return this.history.length > 0;
  }

  getSessionId(): string | null {
    return this.claudeSessionId;
  }

  didResumeSession(): boolean {
    return this.sessionResumedInLastSpawn || this.history.length > 0;
  }

  getWarnings(): string[] {
    return [...this.warnings];
  }

  updateConfig(config: ClaudeStreamJsonConfig): void {
    this.config = config;
  }

  adoptKey(newKey: string): void {
    this.key = newKey;
    if (this.claudeSessionId && !this.config.ephemeral && !newKey.includes(":pending:")) {
      savePersistedAcpSession(
        newKey,
        {
          acpSessionId: this.claudeSessionId,
          provider: "claude",
          cwd: this.effectiveCwd(),
          newToolSummaries: this.toolSummaries,
        },
        this.storeEnv(),
      );
    }
  }

  retire(): void {
    this.retired = true;
  }

  private effectiveCwd(): string {
    return this.config.cwd || process.cwd();
  }

  /**
   * When tests use `binPath` without setting `NOLO_ACP_SESSION_STORE_PATH`, isolate away from
   * developer `~/.nolo/cache/acp-sessions.json` unless explicitly configured.
   */
  private storeEnv(): Record<string, string | undefined> | undefined {
    if (this.config.ephemeral) {
      return { ...(this.config.env ?? {}), NOLO_ACP_SESSION_STORE_PATH: "off" };
    }
    const hasExplicitStore = Boolean(
      this.config.env?.NOLO_ACP_SESSION_STORE_PATH ?? process.env.NOLO_ACP_SESSION_STORE_PATH,
    );
    if (this.config.binPath && !hasExplicitStore) {
      return { ...(this.config.env ?? {}), NOLO_ACP_SESSION_STORE_PATH: "off" };
    }
    return this.config.env;
  }

  private assertNotRetired(): void {
    if (this.retired) {
      throw new Error(
        `Claude stream-json session "${this.key}" was closed; refusing to start a new process.`,
      );
    }
  }

  prompt(userText: string, options: ClaudeStreamJsonPromptOptions = {}): Promise<ClaudeStreamJsonTurnResult> {
    const run = () => this.runTurn(userText, options);
    const next = this.turnQueue.then(run, run);
    this.turnQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async runTurn(
    userText: string,
    options: ClaudeStreamJsonPromptOptions,
  ): Promise<ClaudeStreamJsonTurnResult> {
    this.assertNotRetired();
    if (options.signal?.aborted) {
      if (!this.proc) this.state = "closed";
      throw createAbortError("Claude stream-json execution aborted before start");
    }

    this.clearIdleTimer();
    const start = Date.now();
    const warningsBefore = this.warnings.length;
    try {
      return await this.runTurnWithStaleResumeRetry(userText, options, start, warningsBefore, false);
    } finally {
      if (this.proc) this.touchIdleTimer();
    }
  }

  private async runTurnWithStaleResumeRetry(
    userText: string,
    options: ClaudeStreamJsonPromptOptions,
    start: number,
    warningsBefore: number,
    isRetryAfterStaleResume: boolean,
  ): Promise<ClaudeStreamJsonTurnResult> {
    try {
      return await this.runTurnInner(userText, options, start, warningsBefore);
    } catch (error) {
      const shouldRetryWithoutResume =
        !isRetryAfterStaleResume &&
        this.spawnedWithResume &&
        !this.resumedTurnCompleted &&
        !options.signal?.aborted &&
        !(error instanceof CliProviderQuotaError) &&
        !(error instanceof ClaudeStreamJsonTimeoutError) &&
        !isUnsupportedClaudeStreamJsonError(error);

      if (!shouldRetryWithoutResume) {
        throw error;
      }

      deletePersistedAcpSession(this.key, this.storeEnv());
      this.claudeSessionId = null;
      this.explicitResumeConsumed = true;
      this.sessionResumedInLastSpawn = false;
      this.warnings.push(
        "Claude stream-json --resume failed for stale session; deleted persisted entry and retried fresh.",
      );
      await this.terminate("stale-resume-recovery");
      return this.runTurnWithStaleResumeRetry(userText, options, start, warningsBefore, true);
    }
  }

  private async runTurnInner(
    userText: string,
    options: ClaudeStreamJsonPromptOptions,
    start: number,
    warningsBefore: number,
  ): Promise<ClaudeStreamJsonTurnResult> {
    await this.ensureStarted();
    if (options.signal?.aborted) {
      throw createAbortError("Claude stream-json execution aborted during startup");
    }

    const proc = this.proc;
    if (!proc || !proc.stdin || proc.stdin.destroyed) {
      throw new Error("Claude stream-json process stdin is unavailable");
    }

    const cwd = this.effectiveCwd();
    const timeoutMs = options.timeoutMs ?? 0;
    const noOutputTimeoutMs =
      options.noOutputTimeoutMs ?? CLAUDE_STREAM_JSON_NO_OUTPUT_TIMEOUT_MS;
    const watchdog = createTurnWatchdog({ totalMs: timeoutMs, noOutputMs: noOutputTimeoutMs });
    this.lastEventKind = "turn-start";

    let resolveTurn!: ActiveTurnContext["resolveTurn"];
    let rejectTurn!: ActiveTurnContext["rejectTurn"];
    const turnPromise = new Promise<Parameters<ActiveTurnContext["resolveTurn"]>[0]>(
      (res, rej) => {
        resolveTurn = res;
        rejectTurn = rej;
      },
    );
    turnPromise.catch(() => {});

    const ctx: ActiveTurnContext = {
      options,
      round: options.toolEventRound ?? 1,
      cwd,
      watchdog,
      streamedText: [],
      stepStreamedText: [],
      stepStreamedThinking: false,
      fallbackAssistantText: [],
      reasoningText: [],
      knownToolNames: new Map(),
      toolInputs: new Map(),
      toolStartedAt: new Map(),
      emittedToolCalls: new Set(),
      emittedToolResults: new Set(),
      recordedTools: new Map(),
      compactSummaries: [],
      droppedCallbacks: 0,
      interrupted: false,
      settled: false,
      resolveTurn,
      rejectTurn,
      rawLines: [],
    };
    this.activeTurn = ctx;

    let abortHandler: (() => void) | null = null;
    const abortPromise = new Promise<never>((_, rejectPromise) => {
      if (!options.signal) return;
      abortHandler = () => rejectPromise(createAbortError());
      options.signal.addEventListener("abort", abortHandler, { once: true });
    });

    const content = buildClaudeStreamJsonUserContent(userText, options, cwd);
    const payload = JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content,
      },
    });
    this.writeStdinLine(payload);

    let outcome: Parameters<ActiveTurnContext["resolveTurn"]>[0];
    try {
      const races: Array<Promise<unknown>> = [turnPromise, watchdog.promise];
      if (options.signal) races.push(abortPromise);
      outcome = (await Promise.race(races)) as Parameters<ActiveTurnContext["resolveTurn"]>[0];
    } catch (error) {
      ctx.interrupted = true;
      watchdog.dispose();

      if (options.signal?.aborted) {
        const acked = await this.sendInterruptAndWait(turnPromise);
        ctx.settled = true;
        if (this.activeTurn === ctx) this.activeTurn = null;
        if (!acked) {
          throw attachExecutionStoppedPromise(
            createAbortError("Claude stream-json execution aborted (interrupt not acknowledged)"),
            this.terminate("aborted"),
          );
        }
        throw createAbortError("Claude stream-json execution aborted");
      }

      if (error instanceof ClaudeStreamJsonTimeoutError) {
        const acked = await this.sendInterruptAndWait(turnPromise);
        ctx.settled = true;
        if (this.activeTurn === ctx) this.activeTurn = null;
        if (!acked) {
          await this.terminate("timeout");
        }
        throw error;
      }

      ctx.settled = true;
      if (this.activeTurn === ctx) this.activeTurn = null;

      const msg = error instanceof Error ? error.message : String(error);
      const quota = detectCliProviderQuotaLimit("claude", "", `${msg}\n${this.stderrTail}`, null);
      if (quota.limited) {
        throw new CliProviderQuotaError(
          "claude",
          `${quota.message ?? "Claude reported quota/limit"}: ${msg}`,
        );
      }
      throw error;
    } finally {
      if (abortHandler && options.signal) {
        options.signal.removeEventListener("abort", abortHandler);
      }
      if (this.activeTurn === ctx) {
        this.activeTurn = null;
      }
      watchdog.dispose();
    }

    if (options.signal?.aborted) {
      throw createAbortError("Claude stream-json execution aborted");
    }

    if (ctx.droppedCallbacks > 0) {
      this.warnings.push(
        `Claude stream-json dropped ${ctx.droppedCallbacks} stream callback(s): handler threw`,
      );
    }

    if (outcome.sessionId) {
      this.claudeSessionId = outcome.sessionId;
    }
    if (this.spawnedWithResume) {
      this.resumedTurnCompleted = true;
    }

    if (outcome.compactSummaries.length > 0) {
      this.toolSummaries = [...this.toolSummaries, ...outcome.compactSummaries].slice(-40);
    }

    this.history.push(
      { role: "user", content: userText },
      { role: "assistant", content: outcome.text },
    );

    const activeSid = this.claudeSessionId;
    if (activeSid && !this.config.ephemeral) {
      savePersistedAcpSession(
        this.key,
        {
          acpSessionId: activeSid,
          provider: "claude",
          cwd,
          newToolSummaries: outcome.compactSummaries,
        },
        this.storeEnv(),
      );
    }

    const sessionLoaded = this.sessionResumedInLastSpawn;
    this.sessionResumedInLastSpawn = false;
    const turnWarnings = this.warnings.slice(warningsBefore);

    return {
      text: outcome.text,
      raw: outcome.rawLines.join("\n"),
      elapsed: Date.now() - start,
      ...(outcome.usage ? { usage: outcome.usage } : {}),
      ...(turnWarnings.length > 0 ? { warnings: turnWarnings } : {}),
      ...(activeSid ? { sessionId: activeSid } : {}),
      ...(sessionLoaded ? { sessionLoaded: true } : {}),
      ...(outcome.reasoningText ? { reasoningText: outcome.reasoningText } : {}),
      ...(outcome.toolTrace.length > 0 ? { toolTrace: outcome.toolTrace } : {}),
    };
  }

  private async ensureStarted(): Promise<void> {
    this.assertNotRetired();
    if (this.terminatePromise) {
      await this.terminatePromise;
    }
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) {
      return;
    }
    if (this.proc) {
      await this.terminate("restart");
    }
    this.start();
  }

  private resolveResumeSessionId(cwd: string): string | null {
    if (!this.explicitResumeConsumed && this.config.resumeSessionId?.trim()) {
      return this.config.resumeSessionId.trim();
    }
    if (this.claudeSessionId) {
      return this.claudeSessionId;
    }
    if (this.config.ephemeral) {
      return null;
    }
    const persisted = loadPersistedAcpSession(this.key, this.storeEnv());
    if (
      persisted &&
      persisted.provider === "claude" &&
      persisted.acpSessionId &&
      resolve(persisted.cwd) === resolve(cwd)
    ) {
      if (persisted.toolSummaryHistory && this.toolSummaries.length === 0) {
        this.toolSummaries = [...persisted.toolSummaryHistory];
      }
      return persisted.acpSessionId;
    }
    return null;
  }

  private prepareMcpConfigFile(): string | null {
    this.cleanupMcpConfig();
    if (this.config.toolFence?.disallowAllTools === true) {
      return null;
    }
    const servers = resolveAgyAcpMcpServers(
      this.config.mcpServers,
      this.config.env,
      this.config.autoNoloMcp,
    );
    if (servers.length === 0) {
      return null;
    }
    const dir = mkdtempSync(join(tmpdir(), "nolo-claude-mcp-"));
    try {
      chmodSync(dir, 0o700);
      const filePath = join(dir, "mcp-config.json");
      writeFileSync(filePath, JSON.stringify(serializeMcpServersConfig(servers), null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      chmodSync(filePath, 0o600);
      this.mcpConfigDir = dir;
      this.mcpConfigFile = filePath;
      return filePath;
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  private cleanupMcpConfig(): void {
    const dir = this.mcpConfigDir;
    this.mcpConfigDir = null;
    this.mcpConfigFile = null;
    if (!dir) return;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }

  private start(): void {
    this.assertNotRetired();
    const cwd = this.effectiveCwd();
    const resumeId = this.resolveResumeSessionId(cwd);
    const mcpConfigPath = this.prepareMcpConfigFile();
    const { command, prefixArgs } = resolveClaudeSpawnExecutable(this.config);
    const cliArgs = buildClaudeStreamJsonSpawnArgs(this.config, {
      resumeSessionId: resumeId,
      mcpConfigPath,
      env: this.config.env,
    });
    const args = [...prefixArgs, ...cliArgs];

    this.state = "starting";
    this.stderrTail = "";
    this.stdoutBuffer = "";
    this.spawnedWithResume = Boolean(resumeId);
    this.resumedTurnCompleted = false;
    this.sessionResumedInLastSpawn = Boolean(resumeId);

    let proc: ChildProcess;
    try {
      proc = spawn(command, args, {
        cwd,
        env: buildCliProcessEnv(this.config.env),
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (error) {
      this.state = "closed";
      this.cleanupMcpConfig();
      throw error;
    }

    this.proc = proc;
    this.state = "warm";

    const stderrDecoder = new StringDecoder("utf8");
    let settledExit = false;
    const handleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settledExit) return;
      settledExit = true;
      this.handleProcessGone(code, signal);
    };

    proc.on("exit", handleExit);
    proc.on("error", (error) => {
      this.stderrTail = (this.stderrTail + `\n${error.message}`).slice(-STDERR_TAIL_CHARS);
      handleExit(null, null);
    });
    proc.stdout?.on("data", (chunk: Buffer) => this.feedStdout(chunk));
    proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + stderrDecoder.write(chunk)).slice(-STDERR_TAIL_CHARS);
    });
  }

  private writeStdinLine(line: string): void {
    const proc = this.proc;
    if (!proc || !proc.stdin || proc.stdin.destroyed) return;
    try {
      proc.stdin.write(`${line}\n`);
    } catch {
      // Closed pipe will be reported by process exit.
    }
  }

  private feedStdout(chunk: Buffer): void {
    this.stdoutBuffer += this.stdoutDecoder.write(chunk);
    while (true) {
      const idx = this.stdoutBuffer.indexOf("\n");
      if (idx < 0) return;
      const line = this.stdoutBuffer.slice(0, idx).replace(/\r$/, "").trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1);
      if (line) this.handleStdoutLine(line);
    }
  }

  private handleStdoutLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // Ignore non-JSON diagnostic lines gracefully.
      return;
    }
    const frame = asRecord(parsed);
    if (!frame) return;

    const ctx = this.activeTurn;
    if (ctx) {
      ctx.rawLines.push(line);
    }

    const type = asString(frame.type);
    const subtype = asString(frame.subtype);
    this.noteActivity(subtype ? `${type ?? "frame"}:${subtype}` : (type ?? "frame"));

    if (type === "system" && subtype === "init") {
      const sid = asNonEmptyString(frame.session_id);
      if (sid) {
        this.claudeSessionId = sid;
        if (!this.config.ephemeral) {
          savePersistedAcpSession(
            this.key,
            {
              acpSessionId: sid,
              provider: "claude",
              cwd: this.effectiveCwd(),
            },
            this.storeEnv(),
          );
        }
      }
      return;
    }

    if (type === "stream_event") {
      this.handleStreamEvent(frame, ctx);
      return;
    }

    if (type === "assistant") {
      this.handleAssistantFrame(frame, ctx);
      return;
    }

    if (type === "user") {
      this.handleUserEchoFrame(frame, ctx);
      return;
    }

    if (type === "control_request") {
      void this.handleControlRequest(frame);
      return;
    }

    if (type === "result") {
      this.handleResultFrame(frame, ctx);
    }
  }

  private noteActivity(eventKind: string): void {
    this.lastEventKind = eventKind;
    this.activeTurn?.watchdog.noteActivity(eventKind);
  }

  private handleStreamEvent(frame: Record<string, unknown>, ctx: ActiveTurnContext | null): void {
    if (!ctx || ctx.settled || ctx.interrupted) return;
    const event = asRecord(frame.event);
    if (!event) return;
    const eventType = asString(event.type);
    if (eventType === "message_start") {
      ctx.stepStreamedText = [];
      ctx.stepStreamedThinking = false;
      return;
    }
    if (eventType !== "content_block_delta") return;
    const delta = asRecord(event.delta);
    if (!delta) return;
    const deltaType = asString(delta.type);
    if (deltaType === "text_delta" && typeof delta.text === "string" && delta.text.length > 0) {
      ctx.streamedText.push(delta.text);
      ctx.stepStreamedText.push(delta.text);
      this.noteActivity("stream_event:text_delta");
      try {
        ctx.options.onChunk?.(delta.text);
      } catch {
        ctx.droppedCallbacks += 1;
      }
      return;
    }
    if (
      deltaType === "thinking_delta" &&
      typeof delta.thinking === "string" &&
      delta.thinking.length > 0
    ) {
      ctx.reasoningText.push(delta.thinking);
      ctx.stepStreamedThinking = true;
      this.noteActivity("stream_event:thinking_delta");
      try {
        ctx.options.onThoughtChunk?.(delta.thinking);
      } catch {
        ctx.droppedCallbacks += 1;
      }
    }
  }

  private handleAssistantFrame(frame: Record<string, unknown>, ctx: ActiveTurnContext | null): void {
    if (!ctx || ctx.settled || ctx.interrupted) return;
    const message = asRecord(frame.message);
    const content = Array.isArray(message?.content) ? message.content : [];
    const stepTextParts: string[] = [];

    for (const rawBlock of content) {
      const block = asRecord(rawBlock);
      if (!block) continue;
      const blockType = asString(block.type);

      if (blockType === "tool_use") {
        const toolCallId = asNonEmptyString(block.id) ?? `tool-${ctx.emittedToolCalls.size + 1}`;
        const toolName = asNonEmptyString(block.name) ?? "tool";
        const rawInput = asRecord(block.input) ?? undefined;
        const inputObj = rawInput ?? {};

        ctx.knownToolNames.set(toolCallId, toolName);
        ctx.toolInputs.set(toolCallId, inputObj);
        if (!ctx.toolStartedAt.has(toolCallId)) {
          ctx.toolStartedAt.set(toolCallId, Date.now());
        }

        if (!ctx.emittedToolCalls.has(toolCallId)) {
          ctx.emittedToolCalls.add(toolCallId);
          const path = extractToolTargetPath(inputObj);
          const command = asNonEmptyString(inputObj.command) ?? asNonEmptyString(inputObj.cmd);
          const query = asNonEmptyString(inputObj.query) ?? asNonEmptyString(inputObj.pattern);
          const url = asNonEmptyString(inputObj.url);
          ctx.recordedTools.set(toolCallId, {
            toolCallId,
            toolName,
            title: toolName,
            status: "in_progress",
            ...(path ? { path } : {}),
            ...(command ? { command } : {}),
            ...(query ? { query } : {}),
            ...(url ? { url } : {}),
          });

          const event: LocalAgentToolEvent & { rawInput?: Record<string, unknown> } = {
            type: "tool-call",
            round: ctx.round,
            toolCallId,
            toolName,
            summary: formatToolSummary(toolName, inputObj, "Tool call"),
            metadata: {
              source: "cli-external",
              cliProvider: "claude",
              ...(path ? { path } : {}),
              ...(command ? { command } : {}),
              ...(query ? { query } : {}),
              ...(url ? { url } : {}),
            },
            ...(rawInput ? { rawInput } : {}),
          };
          try {
            ctx.options.onToolEvent?.(event);
          } catch {
            ctx.droppedCallbacks += 1;
          }
        }
        continue;
      }

      if (blockType === "thinking" && typeof block.thinking === "string" && block.thinking.length > 0) {
        if (!ctx.stepStreamedThinking) {
          ctx.reasoningText.push(block.thinking);
          try {
            ctx.options.onThoughtChunk?.(block.thinking);
          } catch {
            ctx.droppedCallbacks += 1;
          }
        }
        continue;
      }

      if (blockType === "text" && typeof block.text === "string" && block.text.length > 0) {
        stepTextParts.push(block.text);
      }
    }

    const stepAssistantText = stepTextParts.join("");
    if (ctx.stepStreamedText.length === 0 && stepAssistantText.length > 0) {
      ctx.fallbackAssistantText.push(stepAssistantText);
      try {
        ctx.options.onChunk?.(stepAssistantText);
      } catch {
        ctx.droppedCallbacks += 1;
      }
    }
    ctx.stepStreamedText = [];
    ctx.stepStreamedThinking = false;
  }

  private handleUserEchoFrame(frame: Record<string, unknown>, ctx: ActiveTurnContext | null): void {
    if (!ctx || ctx.settled || ctx.interrupted) return;
    const message = asRecord(frame.message);
    const content = Array.isArray(message?.content) ? message.content : [];

    for (const rawBlock of content) {
      const block = asRecord(rawBlock);
      if (!block || asString(block.type) !== "tool_result") continue;

      const toolCallId = asNonEmptyString(block.tool_use_id) ?? `tool-result-${ctx.emittedToolResults.size + 1}`;
      if (ctx.emittedToolResults.has(toolCallId)) continue;
      ctx.emittedToolResults.add(toolCallId);

      const toolName = ctx.knownToolNames.get(toolCallId) ?? "tool";
      const isError = block.is_error === true;
      const startedAt = ctx.toolStartedAt.get(toolCallId);
      const elapsedMs = startedAt !== undefined ? Math.max(0, Date.now() - startedAt) : undefined;
      const rawOutput = serializeBoundedToolOutput(block.content);
      const inputObj = ctx.toolInputs.get(toolCallId) ?? {};

      const recorded = ctx.recordedTools.get(toolCallId);
      if (recorded) {
        recorded.status = isError ? "failed" : "completed";
        if (elapsedMs !== undefined) recorded.elapsedMs = elapsedMs;
        if (isError && rawOutput) recorded.errorMessage = rawOutput;
      }
      ctx.compactSummaries.push(
        toCompactToolSummary(toolName, inputObj, isError ? "failed" : "completed"),
      );

      const event: LocalAgentToolEvent & { rawOutput?: string } = {
        type: isError ? "tool-error" : "tool-result",
        round: ctx.round,
        toolCallId,
        toolName,
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        summary: formatToolSummary(toolName, inputObj, isError ? "Tool error" : "Tool completed"),
        ...(isError ? { message: rawOutput ?? `Tool failed: ${toolName}` } : {}),
        metadata: {
          source: "cli-external",
          cliProvider: "claude",
        },
        ...(rawOutput !== undefined ? { rawOutput } : {}),
      };
      try {
        ctx.options.onToolEvent?.(event);
      } catch {
        ctx.droppedCallbacks += 1;
      }
    }
  }

  private async handleControlRequest(frame: Record<string, unknown>): Promise<void> {
    const requestId = asNonEmptyString(frame.request_id);
    const request = asRecord(frame.request);
    if (!requestId || !request) return;

    const subtype = asString(request.subtype);
    if (subtype !== "can_use_tool") {
      this.writeStdinLine(
        JSON.stringify({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: requestId,
            error: `Unsupported control_request subtype: ${subtype ?? "unknown"}`,
          },
        }),
      );
      return;
    }

    const toolName = String(request.tool_name ?? "tool");
    const toolInput = asRecord(request.input) ?? {};
    const decision = await this.evaluateCanUseTool(requestId, toolName, toolInput);

    this.writeStdinLine(
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          response: decision,
        },
      }),
    );
  }

  private async evaluateCanUseTool(
    requestId: string,
    toolName: string,
    toolInput: Record<string, unknown>,
  ): Promise<
    | { behavior: "allow"; updatedInput: Record<string, unknown> }
    | { behavior: "deny"; message: string }
  > {
    const cwd = this.effectiveCwd();
    const kind = inferToolKind(toolName);

    // 1. Sandbox path check FIRST (applies even when yolo=true).
    const targetPath = extractToolTargetPath(toolInput);
    if (targetPath) {
      try {
        resolveAcpSandboxPath(targetPath, cwd, this.config.addDirs, isWriteToolName(toolName));
      } catch (error) {
        const reason =
          error instanceof Error
            ? error.message
            : `Path "${targetPath}" is outside the allowed sandbox.`;
        return {
          behavior: "deny",
          message: `Tool "${toolName}" denied by sandbox policy: ${reason}`,
        };
      }
    }

    // 2. Direct toolFence check on raw Claude tool name AND canonical alias family.
    const fenceVerdict = isAcpToolAllowedByFence(toolName, this.config.toolFence, kind);
    if (!fenceVerdict.allowed) {
      return {
        behavior: "deny",
        message: fenceVerdict.reason ?? `Tool "${toolName}" denied by host tool fence policy.`,
      };
    }

    // 3. Evaluate through shared ACP permission decision engine (pauses watchdog while waiting).
    const handler = this.activeTurn?.options.onPermissionRequest ?? this.config.onPermissionRequest;
    const outcome = asRecord(
      await resolveAcpPermissionDecision({
        params: {
          sessionId: this.claudeSessionId || this.key,
          toolCall: {
            toolCallId: requestId,
            title: toolName,
            kind,
            rawInput: toolInput,
          },
          options: [
            { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
            { optionId: "allow_always", kind: "allow_always", name: "Always allow" },
            { optionId: "reject_once", kind: "reject_once", name: "Reject" },
          ],
        },
        yolo: this.config.yolo ?? false,
        interactiveApproval: this.config.interactiveApproval,
        fence: this.config.toolFence,
        sessionApprovedTools: this.sessionAllowedTools,
        onPermissionRequest: handler,
        touchWatchdog: () => this.noteActivity("permission-wait"),
      }),
    );

    const innerOutcome = asRecord(outcome?.outcome);
    const selectedId =
      innerOutcome?.outcome === "selected" ? asString(innerOutcome.optionId) : undefined;
    if (selectedId === "allow_once" || selectedId === "allow_always") {
      return {
        behavior: "allow",
        updatedInput: toolInput,
      };
    }

    return {
      behavior: "deny",
      message: "Tool execution denied by host permission policy.",
    };
  }

  private handleResultFrame(frame: Record<string, unknown>, ctx: ActiveTurnContext | null): void {
    const sid = asNonEmptyString(frame.session_id);
    if (sid) {
      this.claudeSessionId = sid;
    }

    if (!ctx || ctx.settled) return;
    ctx.settled = true;
    if (ctx.interrupted) {
      ctx.rejectTurn(createAbortError());
      return;
    }

    const isError = frame.is_error === true;
    const resultField = asString(frame.result) ?? "";
    const errorsField = Array.isArray(frame.errors)
      ? frame.errors.filter((e): e is string => typeof e === "string" && e.trim().length > 0)
      : [];

    if (isError) {
      const detail = errorsField.join("; ") || resultField || "Claude stream-json returned an error result";
      const quota = detectCliProviderQuotaLimit("claude", detail, `${detail}\n${this.stderrTail}`, 1);
      if (quota.limited) {
        ctx.rejectTurn(
          new CliProviderQuotaError("claude", `${quota.message ?? "Claude reported quota/limit"}: ${detail}`),
        );
        return;
      }
      ctx.rejectTurn(new Error(`Claude CLI error: ${detail}`));
      return;
    }

    const streamed = ctx.streamedText.join("") + ctx.fallbackAssistantText.join("");
    if (streamed.length === 0 && resultField.length > 0) {
      try {
        ctx.options.onChunk?.(resultField);
      } catch {
        ctx.droppedCallbacks += 1;
      }
    }

    const finalText = streamed.length > 0 ? streamed : resultField;
    const usage = normalizeClaudeStreamJsonUsage(frame.usage);

    ctx.resolveTurn({
      text: finalText,
      rawLines: ctx.rawLines,
      ...(usage ? { usage } : {}),
      reasoningText: ctx.reasoningText.join(""),
      toolTrace: [...ctx.recordedTools.values()],
      compactSummaries: ctx.compactSummaries,
      ...(sid ? { sessionId: sid } : {}),
    });
  }

  private async sendInterruptAndWait(turnPromise: Promise<unknown>): Promise<boolean> {
    this.writeStdinLine(
      JSON.stringify({
        type: "control_request",
        request_id: `interrupt-${Date.now()}`,
        request: { subtype: "interrupt" },
      }),
    );
    return Promise.race([
      turnPromise.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise(false), CANCEL_GRACE_MS);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
  }

  private handleProcessGone(code: number | null, signal: NodeJS.Signals | null): void {
    const trailing = this.stdoutDecoder.end();
    if (trailing) {
      this.stdoutBuffer += trailing;
    }
    const leftover = this.stdoutBuffer.replace(/\r$/, "").trim();
    if (leftover) {
      this.stdoutBuffer = "";
      this.handleStdoutLine(leftover);
    }

    const ctx = this.activeTurn;
    this.proc = null;
    this.state = "closed";
    this.clearIdleTimer();
    this.cleanupMcpConfig();

    if (ctx && !ctx.settled) {
      ctx.settled = true;
      this.activeTurn = null;
      const stderrText = this.stderrTail.trim();
      const quota = detectCliProviderQuotaLimit("claude", "", stderrText, code);
      if (quota.limited) {
        ctx.rejectTurn(
          new CliProviderQuotaError("claude", quota.message ?? "Claude CLI reported quota/limit"),
        );
        return;
      }
      ctx.rejectTurn(
        new Error(
          `Claude stream-json process exited before result (code: ${code ?? "null"}, signal: ${signal ?? "none"}, lastEvent=${this.lastEventKind})` +
            (stderrText ? `\nstderr: ${stderrText}` : ""),
        ),
      );
    }
  }

  private touchIdleTimer(): void {
    this.clearIdleTimer();
    const idleMs = this.config.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    if (idleMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.terminate("idle");
    }, Math.min(idleMs, MAX_TIMER_DELAY_MS));
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  async close(reason = "closed"): Promise<void> {
    this.retire();
    await this.terminate(reason);
  }

  async terminate(reason: string): Promise<void> {
    const inFlight = this.terminatePromise;
    if (inFlight) return inFlight;
    const running = this.doTerminate(reason).finally(() => {
      this.terminatePromise = null;
    });
    this.terminatePromise = running;
    return running;
  }

  private async doTerminate(reason: string): Promise<void> {
    this.terminating = true;
    try {
      await this.terminateProcess(reason);
    } finally {
      this.terminating = false;
    }
  }

  private async terminateProcess(reason: string): Promise<void> {
    this.clearIdleTimer();
    const proc = this.proc;
    this.proc = null;
    this.state = "closed";
    this.stdoutBuffer = "";
    this.cleanupMcpConfig();

    const ctx = this.activeTurn;
    if (ctx && !ctx.settled) {
      ctx.settled = true;
      this.activeTurn = null;
      ctx.rejectTurn(new Error(`Claude stream-json session closed (${reason})`));
    }

    if (proc) {
      proc.removeAllListeners("exit");
      proc.removeAllListeners("error");
      proc.stdout?.removeAllListeners("data");
      proc.stderr?.removeAllListeners("data");
      proc.on("error", () => {});
      try {
        if (proc.stdin && !proc.stdin.destroyed) {
          proc.stdin.end();
        }
      } catch {
        // Best-effort close.
      }
      const stopped = terminateCliProcessGroupEscalating(proc).catch(() => undefined);
      await Promise.race([
        stopped,
        new Promise<void>((resolvePromise) => {
          const timer = setTimeout(resolvePromise, 12_000);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
    }
  }
}

// ── Session Pool Registry & One-Shot Helpers ──────────────────────────────────

const claudeStreamJsonSessions = new Map<string, ClaudeStreamJsonClient>();

export function getClaudeStreamJsonSession(
  sessionKey: string,
  config: ClaudeStreamJsonConfig,
): ClaudeStreamJsonClient {
  const existing = claudeStreamJsonSessions.get(sessionKey);
  if (existing) {
    existing.updateConfig(config);
    return existing;
  }
  const created = new ClaudeStreamJsonClient(sessionKey, config);
  claudeStreamJsonSessions.set(sessionKey, created);
  return created;
}

export async function tryResumeClaudeStreamJsonSession(
  sessionKey: string,
  config: ClaudeStreamJsonConfig,
): Promise<boolean> {
  if (!isClaudeStreamJsonEnabled(config.env)) return false;
  const existing = claudeStreamJsonSessions.get(sessionKey);
  if (existing?.hasHistory()) return true;

  const cwd = config.cwd || process.cwd();
  const explicit = config.resumeSessionId?.trim();
  const hasExplicitStore = Boolean(
    config.env?.NOLO_ACP_SESSION_STORE_PATH ?? process.env.NOLO_ACP_SESSION_STORE_PATH,
  );
  const storeEnv =
    config.binPath && !hasExplicitStore
      ? { ...(config.env ?? {}), NOLO_ACP_SESSION_STORE_PATH: "off" }
      : config.env;
  const persisted = explicit ? null : loadPersistedAcpSession(sessionKey, storeEnv);
  const resumeId =
    explicit ||
    (persisted &&
    persisted.provider === "claude" &&
    persisted.acpSessionId &&
    resolve(persisted.cwd) === resolve(cwd)
      ? persisted.acpSessionId
      : "");
  if (!resumeId) return false;

  getClaudeStreamJsonSession(sessionKey, { ...config, resumeSessionId: resumeId });
  return true;
}

export function adoptClaudeStreamJsonSession(fromKey: string, toKey: string): boolean {
  if (!fromKey || !toKey || fromKey === toKey) return false;
  if (claudeStreamJsonSessions.has(toKey)) return false;
  const existing = claudeStreamJsonSessions.get(fromKey);
  if (!existing) return false;
  claudeStreamJsonSessions.delete(fromKey);
  existing.adoptKey(toKey);
  claudeStreamJsonSessions.set(toKey, existing);
  return true;
}

export function hasClaudeStreamJsonSessionHistory(sessionKey: string): boolean {
  return claudeStreamJsonSessions.get(sessionKey)?.hasHistory() ?? false;
}

export async function closeClaudeStreamJsonSession(sessionKey: string): Promise<void> {
  const session = claudeStreamJsonSessions.get(sessionKey);
  if (!session) return;
  session.retire();
  try {
    await session.terminate("registry-close");
  } finally {
    if (claudeStreamJsonSessions.get(sessionKey) === session) {
      claudeStreamJsonSessions.delete(sessionKey);
    }
  }
}

export async function closeAllClaudeStreamJsonSessions(): Promise<void> {
  const entries = [...claudeStreamJsonSessions];
  await Promise.all(
    entries.map(async ([sessionKey, session]) => {
      session.retire();
      try {
        await session.terminate("registry-close-all");
      } finally {
        if (claudeStreamJsonSessions.get(sessionKey) === session) {
          claudeStreamJsonSessions.delete(sessionKey);
        }
      }
    }),
  );
}

export async function runOneShotClaudeStreamJsonPrompt(
  userText: string,
  config: ClaudeStreamJsonConfig,
  options: ClaudeStreamJsonPromptOptions = {},
): Promise<ClaudeStreamJsonTurnResult> {
  const client = new ClaudeStreamJsonClient(`claude-oneshot:${randomUUID()}`, {
    ...config,
    ephemeral: true,
  });
  try {
    return await client.prompt(userText, options);
  } finally {
    await client.close("one-shot-done").catch(() => {});
  }
}
