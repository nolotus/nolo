/**
 * 本地 ACP 会话索引持久化（`sessionKey -> acpSessionId`）。
 *
 * 用途：
 * 当常驻 `agy acp` / `gemini --experimental-acp` 守护进程因空闲超时被回收，或用户重启了 Nolo TUI / CLI 后
 * 续聊同一 `dialogId` 时，客户端可凭持久化的 `acpSessionId` 优先调用 ACP `session/load` 原生无损接回
 * 服务端持久会话（保留完整的内部工具调用记忆与思维链），仅在服务端已清理或不支持 `loadSession` 时
 * 才降级为 `session/new` + 历史文本重放。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

export type PersistedAcpProvider =
  | "agy"
  | "gemini"
  | "opencode"
  | "kimi"
  | "copilot"
  | "qoder"
  | "grok"
  | "claude"
  | "codex";

export interface PersistedAcpSessionRecord {
  acpSessionId: string;
  provider: PersistedAcpProvider;
  cwd: string;
  updatedAt: number;
  /** 最近落盘的归一化工具执行摘要（降级重放时用于防止模型遗忘此前改过的文件/跑过的命令）。 */
  toolSummaryHistory?: string[];
  /** 已同步到该常驻 ACP 会话的非 system 消息游标（用于跨模型切换时只补齐中间差额轮次）。 */
  syncedNonSystemCount?: number;
}

export type PersistedAcpSessionEntry = PersistedAcpSessionRecord;

interface PersistedAcpSessionFile {
  version: 1;
  sessions: Record<string, PersistedAcpSessionRecord>;
}

const MAX_PERSISTED_SESSIONS = 300;
const MAX_TOOL_SUMMARIES_PER_SESSION = 40;

const MOCK_CLI_BIN_ENV_VARS = [
  "AGY_BIN",
  "GEMINI_BIN",
  "OPENCODE_BIN",
  "KIMI_BIN",
  "COPILOT_BIN",
  "QODER_BIN",
  "GROK_BIN",
  "CLAUDE_BIN",
  "CODEX_BIN",
] as const;

function getMockCliBinSignature(
  env?: Record<string, string | undefined>,
): string | null {
  const active: string[] = [];
  for (const key of MOCK_CLI_BIN_ENV_VARS) {
    const value = env?.[key]?.trim() || process.env[key]?.trim();
    if (value) active.push(`${key}=${value}`);
  }
  if (active.length === 0) return null;
  return createHash("sha256").update(active.join("\0")).digest("hex").slice(0, 12);
}

export function resolveAcpSessionStorePath(
  env?: Record<string, string | undefined>,
): string | null {
  const explicit = (
    env?.NOLO_ACP_SESSION_STORE_PATH ?? process.env.NOLO_ACP_SESSION_STORE_PATH
  )?.trim();
  if (explicit === "off" || explicit === "0" || explicit === "false") return null;
  if (explicit) return explicit;
  // 测试用 *_BIN mock 且未显式指定 store 路径时，隔离到系统临时目录，不读写开发者宿主机真实 ~/.nolo 目录。
  const mockSig = getMockCliBinSignature(env);
  if (mockSig) {
    return join(tmpdir(), `nolo-acp-mock-${process.pid}-${mockSig}`, "acp-sessions.json");
  }
  const noloHome = env?.NOLO_HOME?.trim() || process.env.NOLO_HOME?.trim() || join(homedir(), ".nolo");
  return join(noloHome, "cache", "acp-sessions.json");
}

function readStoreFile(storePath: string): PersistedAcpSessionFile {
  if (!existsSync(storePath)) {
    return { version: 1, sessions: {} };
  }
  try {
    const raw = JSON.parse(readFileSync(storePath, "utf8")) as Partial<PersistedAcpSessionFile>;
    if (raw && raw.version === 1 && raw.sessions && typeof raw.sessions === "object") {
      return { version: 1, sessions: { ...raw.sessions } };
    }
  } catch {
    // 损坏的缓存文件静默重置，绝不阻塞对话。
  }
  return { version: 1, sessions: {} };
}

function writeStoreFileAtomically(storePath: string, data: PersistedAcpSessionFile): void {
  try {
    mkdirSync(dirname(storePath), { recursive: true });
    const entries = Object.entries(data.sessions);
    if (entries.length > MAX_PERSISTED_SESSIONS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      data.sessions = Object.fromEntries(entries.slice(0, MAX_PERSISTED_SESSIONS));
    }
    const tmpPath = `${storePath}.${process.pid}.${Date.now().toString(36)}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(data), "utf8");
    renameSync(tmpPath, storePath);
  } catch {
    // 缓存写失败不影响对话主流程。
  }
}

export function loadPersistedAcpSession(
  sessionKey: string,
  env?: Record<string, string | undefined>,
): PersistedAcpSessionRecord | null {
  if (!sessionKey || sessionKey.includes(":pending:")) return null;
  const storePath = resolveAcpSessionStorePath(env);
  if (!storePath) return null;
  const data = readStoreFile(storePath);
  return data.sessions[sessionKey] ?? null;
}

export function savePersistedAcpSession(
  sessionKey: string,
  record: {
    acpSessionId: string;
    provider: PersistedAcpProvider;
    cwd: string;
    newToolSummaries?: readonly string[];
    syncedNonSystemCount?: number;
  },
  env?: Record<string, string | undefined>,
): void {
  if (!sessionKey || sessionKey.includes(":pending:") || !record.acpSessionId) return;
  const storePath = resolveAcpSessionStorePath(env);
  if (!storePath) return;
  const data = readStoreFile(storePath);
  const prev = data.sessions[sessionKey];
  const mergedTools = [
    ...(prev?.toolSummaryHistory ?? []),
    ...(record.newToolSummaries ?? []),
  ].slice(-MAX_TOOL_SUMMARIES_PER_SESSION);
  const nextSyncedNonSystemCount =
    typeof record.syncedNonSystemCount === "number" &&
    Number.isFinite(record.syncedNonSystemCount) &&
    record.syncedNonSystemCount >= 0
      ? record.syncedNonSystemCount
      : prev?.syncedNonSystemCount;
  data.sessions[sessionKey] = {
    acpSessionId: record.acpSessionId,
    provider: record.provider,
    cwd: record.cwd,
    updatedAt: Date.now(),
    ...(mergedTools.length > 0 ? { toolSummaryHistory: mergedTools } : {}),
    ...(nextSyncedNonSystemCount !== undefined
      ? { syncedNonSystemCount: nextSyncedNonSystemCount }
      : {}),
  };
  writeStoreFileAtomically(storePath, data);
}

export function updatePersistedAcpSessionCursor(
  sessionKey: string,
  syncedNonSystemCount: number,
  env?: Record<string, string | undefined>,
): void {
  if (
    !sessionKey ||
    sessionKey.includes(":pending:") ||
    !Number.isFinite(syncedNonSystemCount) ||
    syncedNonSystemCount < 0
  ) {
    return;
  }
  const storePath = resolveAcpSessionStorePath(env);
  if (!storePath) return;
  const data = readStoreFile(storePath);
  const existing = data.sessions[sessionKey];
  if (!existing) return;
  data.sessions[sessionKey] = {
    ...existing,
    syncedNonSystemCount,
    updatedAt: Date.now(),
  };
  writeStoreFileAtomically(storePath, data);
}

export function deletePersistedAcpSession(
  sessionKey: string,
  env?: Record<string, string | undefined>,
): void {
  if (!sessionKey) return;
  const storePath = resolveAcpSessionStorePath(env);
  if (!storePath) return;
  const data = readStoreFile(storePath);
  if (!(sessionKey in data.sessions)) return;
  delete data.sessions[sessionKey];
  writeStoreFileAtomically(storePath, data);
}
