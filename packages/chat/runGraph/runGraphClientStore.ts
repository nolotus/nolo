/**
 * Cross-platform (Web / Desktop / Mobile RN) client-side Run Graph store.
 *
 * Pure JS (zero DOM/React/Node dependencies) so Web, Desktop, and RN share
 * one identical read-only projection of all concurrent user runs & attention
 * red-dots fed by the single `user-${userId}` multiplexed SSE stream and
 * `POST /api/agent/runs/control { action: "graph" }`.
 */

export type ClientRunGraphAttentionReason =
  | "failed"
  | "stalled"
  | "approval_required"
  | "done";

export type ClientRunGraphNode = {
  runId: string;
  userId: string;
  dialogId: string;
  parentRunId?: string;
  title?: string;
  agentName?: string;
  status: "running" | "done" | "failed" | "cancelled";
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  toolCallCount?: number;
  lastToolNames?: string[];
  inFlight?: string;
  needsAttention: boolean;
  attentionReason?: ClientRunGraphAttentionReason;
  expiresAt: number;
};

export type RunGraphClientSummary = {
  nodes: ClientRunGraphNode[];
  runningNodes: ClientRunGraphNode[];
  attentionNodes: ClientRunGraphNode[];
  runningCount: number;
  attentionCount: number;
};

const MAX_NODES_PER_USER = 256;
type Listener = () => void;

const EMPTY_RUN_GRAPH_NODES = Object.freeze([]) as unknown as RunGraphClientSummary["nodes"];
const EMPTY_RUN_GRAPH_SUMMARY: RunGraphClientSummary = Object.freeze({
  nodes: EMPTY_RUN_GRAPH_NODES,
  runningNodes: EMPTY_RUN_GRAPH_NODES,
  attentionNodes: EMPTY_RUN_GRAPH_NODES,
  runningCount: 0,
  attentionCount: 0,
});

type CachedSummaryEntry = {
  version: number;
  computedAt: number;
  nextExpiresAt: number;
  summary: RunGraphClientSummary;
};

const nodesByUser = new Map<string, Map<string, ClientRunGraphNode>>();
const summaryCacheByUser = new Map<string, CachedSummaryEntry>();
const listeners = new Set<Listener>();
let version = 0;

function notify(): void {
  version += 1;
  listeners.forEach((fn) => fn());
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function normalizeNode(raw: unknown, expectedUserId: string): ClientRunGraphNode | null {
  if (!isPlainObject(raw)) return null;
  const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
  const userId = typeof raw.userId === "string" ? raw.userId.trim() : "";
  const dialogId = typeof raw.dialogId === "string" ? raw.dialogId.trim() : "";
  const status = raw.status;
  if (
    !runId ||
    !dialogId ||
    userId !== expectedUserId ||
    (status !== "running" && status !== "done" && status !== "failed" && status !== "cancelled")
  ) {
    return null;
  }
  const startedAt = typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : 0;
  const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : startedAt;
  const expiresAt = typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt) ? raw.expiresAt : updatedAt + 86_400_000;
  const lastToolNames = Array.isArray(raw.lastToolNames)
    ? raw.lastToolNames.filter((x): x is string => typeof x === "string" && x.length > 0).slice(-5)
    : undefined;
  return {
    runId,
    userId,
    dialogId,
    ...(typeof raw.parentRunId === "string" && raw.parentRunId.trim() ? { parentRunId: raw.parentRunId.trim() } : {}),
    ...(typeof raw.title === "string" && raw.title.trim() ? { title: raw.title.trim() } : {}),
    ...(typeof raw.agentName === "string" && raw.agentName.trim() ? { agentName: raw.agentName.trim() } : {}),
    status,
    startedAt,
    updatedAt,
    ...(typeof raw.finishedAt === "number" && Number.isFinite(raw.finishedAt) ? { finishedAt: raw.finishedAt } : {}),
    ...(typeof raw.toolCallCount === "number" && Number.isFinite(raw.toolCallCount) ? { toolCallCount: raw.toolCallCount } : {}),
    ...(lastToolNames && lastToolNames.length > 0 ? { lastToolNames } : {}),
    ...(typeof raw.inFlight === "string" && raw.inFlight.trim() ? { inFlight: raw.inFlight.trim() } : {}),
    needsAttention: raw.needsAttention === true,
    ...(raw.attentionReason === "failed" ||
    raw.attentionReason === "stalled" ||
    raw.attentionReason === "approval_required" ||
    raw.attentionReason === "done"
      ? { attentionReason: raw.attentionReason }
      : {}),
    expiresAt,
  };
}

function upsertForUser(node: ClientRunGraphNode): boolean {
  let userMap = nodesByUser.get(node.userId);
  if (!userMap) {
    userMap = new Map<string, ClientRunGraphNode>();
    nodesByUser.set(node.userId, userMap);
  }
  const existing = userMap.get(node.runId);
  // Reject stale out-of-order updates for the same generation.
  if (existing && node.startedAt === existing.startedAt && node.updatedAt < existing.updatedAt) {
    return false;
  }
  if (existing && node.startedAt < existing.startedAt) {
    return false;
  }
  if (userMap.has(node.runId)) userMap.delete(node.runId);
  userMap.set(node.runId, node);
  while (userMap.size > MAX_NODES_PER_USER) {
    const oldest = userMap.keys().next().value;
    if (oldest === undefined) break;
    userMap.delete(oldest);
  }
  return true;
}

/** Fail-closed stream handler for `run_graph_node` frames on `user-${userId}`. */
export function applyRunGraphStreamEvent(frame: unknown, currentUserId: string): boolean {
  const uid = currentUserId.trim();
  if (!uid || !isPlainObject(frame) || frame.type !== "run_graph_node") return false;
  const node = normalizeNode(frame.node, uid);
  if (!node) return false;
  const changed = upsertForUser(node);
  if (changed) notify();
  return changed;
}

/** Hydrates from `POST /api/agent/runs/control { action: "graph" }`. */
export function hydrateRunGraphFromServer(payload: unknown, currentUserId: string): number {
  const uid = currentUserId.trim();
  if (!uid || !isPlainObject(payload)) return 0;
  const data = isPlainObject(payload.data) ? payload.data : payload;
  const rawNodes = Array.isArray(data.nodes) ? data.nodes : [];
  let applied = 0;
  for (const raw of rawNodes) {
    const node = normalizeNode(raw, uid);
    if (node && upsertForUser(node)) applied += 1;
  }
  if (applied > 0) notify();
  return applied;
}

export function dismissRunGraphAttention(userId: string, runId: string): boolean {
  const userMap = nodesByUser.get(userId.trim());
  const existing = userMap?.get(runId.trim());
  if (!existing || !existing.needsAttention) return false;
  userMap!.set(existing.runId, { ...existing, needsAttention: false });
  notify();
  return true;
}

export function getRunGraphSummary(userId: string | null | undefined, now = Date.now()): RunGraphClientSummary {
  const uid = typeof userId === "string" ? userId.trim() : "";
  const userMap = uid ? nodesByUser.get(uid) : undefined;
  if (!userMap || userMap.size === 0) {
    return EMPTY_RUN_GRAPH_SUMMARY;
  }
  const cached = summaryCacheByUser.get(uid);
  if (cached && cached.version === version && now >= cached.computedAt && now < cached.nextExpiresAt) {
    return cached.summary;
  }
  const nodes: ClientRunGraphNode[] = [];
  let nextExpiresAt = Number.POSITIVE_INFINITY;
  for (const node of userMap.values()) {
    if (node.expiresAt > now) {
      nodes.push(node);
      if (node.expiresAt < nextExpiresAt) nextExpiresAt = node.expiresAt;
    }
  }
  nodes.sort((a, b) => b.updatedAt - a.updatedAt);
  const runningNodes: ClientRunGraphNode[] = [];
  const attentionNodes: ClientRunGraphNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (n.status === "running") runningNodes.push(n);
    if (n.needsAttention) attentionNodes.push(n);
  }
  const summary: RunGraphClientSummary =
    nodes.length === 0
      ? EMPTY_RUN_GRAPH_SUMMARY
      : {
          nodes,
          runningNodes,
          attentionNodes,
          runningCount: runningNodes.length,
          attentionCount: attentionNodes.length,
        };
  summaryCacheByUser.set(uid, { version, computedAt: now, nextExpiresAt, summary });
  return summary;
}

export function getRunGraphVersion(): number {
  return version;
}

export function subscribeRunGraph(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearRunGraphClientStoreForTests(): void {
  nodesByUser.clear();
  summaryCacheByUser.clear();
  notify();
}
