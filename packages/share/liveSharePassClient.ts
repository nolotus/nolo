import { DataType } from "create/types";
import type { SharedObject } from "./types";

export interface LiveSharePassDeliveryPayload {
  kind: "page" | "table" | "dialog" | "app";
  targetId: string;
  live: true;
  data?: Record<string, unknown>;
  messages?: Record<string, unknown>[];
  cutoffCreatedAt?: number;
  tableMeta?: Record<string, unknown>;
  rows?: Record<string, unknown>[];
  runtimePath?: string;
}

export type OpenLiveSharePassResult =
  | { status: "ok"; shared: SharedObject; passId: string; isLivePass: true }
  | { status: "passcode_required" }
  | { status: "passcode_invalid" }
  | { status: "rate_limited" }
  | { status: "not_found" };

function parseTs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export function mapLiveSharePassToSharedObject(
  delivery: LiveSharePassDeliveryPayload,
  origin?: string | null,
): SharedObject | null {
  if (delivery.kind === "page" && delivery.data) {
    const title =
      (typeof delivery.data.title === "string" && delivery.data.title.trim()) || "未命名文档";
    return {
      type: DataType.DOC,
      version: 2,
      data: delivery.data,
      meta: {
        authorId: String(delivery.data.userId ?? delivery.data.ownerId ?? ""),
        createdAt: parseTs(delivery.data.createdAt),
        updatedAt: parseTs(delivery.data.updatedAt ?? delivery.data.createdAt),
        visibility: "private",
        listedIn: "none",
        mode: "live",
        title,
        originalId: delivery.targetId,
      },
    };
  }

  if (delivery.kind === "dialog" && delivery.data) {
    const title =
      (typeof delivery.data.title === "string" && delivery.data.title.trim()) || "对话分享";
    return {
      type: DataType.DIALOG,
      version: 2,
      data: {
        ...delivery.data,
        messages: Array.isArray(delivery.messages) ? delivery.messages : [],
      },
      meta: {
        authorId: String(delivery.data.userId ?? delivery.data.ownerId ?? ""),
        createdAt: delivery.cutoffCreatedAt ?? parseTs(delivery.data.createdAt),
        updatedAt: delivery.cutoffCreatedAt ?? parseTs(delivery.data.updatedAt ?? delivery.data.createdAt),
        visibility: "private",
        listedIn: "none",
        mode: "live",
        title,
        originalId: delivery.targetId,
      },
    };
  }

  if (delivery.kind === "table" && delivery.tableMeta) {
    const title =
      (typeof delivery.tableMeta.title === "string" && delivery.tableMeta.title.trim()) || "表格分享";
    return {
      type: DataType.TABLE,
      version: 2,
      data: {
        mode: "live",
        tableDbKey: delivery.targetId,
        tablePreview: {
          tableMeta: delivery.tableMeta,
          rows: Array.isArray(delivery.rows) ? delivery.rows : [],
        },
      },
      meta: {
        authorId: String(delivery.tableMeta.userId ?? delivery.tableMeta.tenantId ?? ""),
        createdAt: parseTs(delivery.tableMeta.createdAt),
        updatedAt: parseTs(delivery.tableMeta.updatedAt ?? delivery.tableMeta.createdAt),
        visibility: "private",
        listedIn: "none",
        mode: "live",
        title,
        originalId: delivery.targetId,
        tableDbKey: delivery.targetId,
      },
    };
  }

  if (delivery.kind === "app" && typeof delivery.runtimePath === "string") {
    const runtimePath = delivery.runtimePath.trim();
    if (!runtimePath.startsWith("/") || runtimePath.startsWith("//") || /[\x00-\x1f\x7f]/.test(runtimePath)) {
      return null;
    }
    const base = typeof origin === "string" ? origin.replace(/\/+$/, "") : "";
    return {
      type: DataType.APP,
      version: 2,
      data: {
        appId: delivery.targetId,
        url: base ? `${base}${runtimePath}` : runtimePath,
      },
      meta: {
        authorId: "",
        createdAt: Date.now(),
        visibility: "private",
        listedIn: "none",
        mode: "live",
        title: delivery.targetId,
        originalId: delivery.targetId,
      },
    };
  }

  return null;
}

export async function fetchLiveSharePass(
  token: string,
  server: string | null,
  passcode?: string,
): Promise<OpenLiveSharePassResult> {
  if (!server || !token || token.length < 16) return { status: "not_found" };
  const base = server.replace(/\/+$/, "");
  try {
    const headers: Record<string, string> = {};
    if (passcode?.trim()) {
      headers["x-share-passcode"] = passcode.trim();
    }
    const res = await fetch(`${base}/api/v1/share/pass/${encodeURIComponent(token)}`, {
      cache: "no-store",
      headers,
    });
    if (res.status === 401) return { status: "passcode_required" };
    if (res.status === 403) return { status: "passcode_invalid" };
    if (res.status === 429) return { status: "rate_limited" };
    if (res.status !== 200) return { status: "not_found" };

    const json = (await res.json()) as {
      ok?: boolean;
      passId?: string;
      delivery?: LiveSharePassDeliveryPayload;
    };
    if (!json?.ok || !json.delivery) return { status: "not_found" };
    const shared = mapLiveSharePassToSharedObject(json.delivery, base);
    if (!shared) return { status: "not_found" };
    return {
      status: "ok",
      shared,
      passId: String(json.passId ?? ""),
      isLivePass: true,
    };
  } catch {
    return { status: "not_found" };
  }
}

export interface CreateLiveSharePassArgs {
  server: string;
  authToken: string;
  targetKind: "page" | "dialog" | "table" | "app";
  targetId: string;
  label?: string;
  passcode?: string;
  expiresInHours?: number;
  cutoffCreatedAt?: number;
  fetchImpl?: typeof fetch;
}

export interface CreateLiveSharePassResult {
  token: string;
  passId: string;
  openUrl: string;
}

export async function createLiveSharePass(
  args: CreateLiveSharePassArgs,
): Promise<CreateLiveSharePassResult> {
  const base = args.server.replace(/\/+$/, "");
  const fetchFn = args.fetchImpl ?? fetch;
  const res = await fetchFn(`${base}/api/v1/share/passes`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${args.authToken}`,
    },
    body: JSON.stringify({
      targetKind: args.targetKind,
      targetId: args.targetId,
      ...(args.label ? { label: args.label } : {}),
      ...(args.passcode ? { passcode: args.passcode } : {}),
      ...(typeof args.expiresInHours === "number"
        ? { expiresInHours: args.expiresInHours }
        : {}),
      ...(typeof args.cutoffCreatedAt === "number"
        ? { cutoffCreatedAt: args.cutoffCreatedAt }
        : {}),
    }),
  });

  const json = (await res.json().catch(() => null)) as {
    ok?: boolean;
    token?: string;
    openUrl?: string;
    pass?: { passId?: string; id?: string };
    message?: string;
    error?: string;
  } | null;

  if (!res.ok || !json?.ok || typeof json.token !== "string" || !json.token) {
    throw new Error(json?.message || json?.error || `Create share pass failed (${res.status})`);
  }

  return {
    token: json.token,
    passId: String(json.pass?.passId ?? json.pass?.id ?? ""),
    openUrl: typeof json.openUrl === "string" ? json.openUrl : "",
  };
}

export interface LiveSharePassSummaryItem {
  passId: string;
  targetKind: "page" | "dialog" | "table" | "app";
  targetId: string;
  label?: string;
  tokenPrefix: string;
  hasPasscode: boolean;
  expiresAt?: string;
  cutoffCreatedAt?: number;
  createdAt: string;
  revokedAt?: string;
  active: boolean;
}

export async function listOwnerSharePasses(
  server: string | null,
  authToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LiveSharePassSummaryItem[]> {
  if (!server || !authToken) return [];
  const base = server.replace(/\/+$/, "");
  const res = await fetchImpl(`${base}/api/v1/share/passes`, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${authToken}` },
  });
  if (!res.ok) return [];
  const json = (await res.json().catch(() => null)) as {
    ok?: boolean;
    passes?: LiveSharePassSummaryItem[];
  } | null;
  return json?.ok && Array.isArray(json.passes) ? json.passes : [];
}

export async function revokeLiveSharePass(args: {
  server: string;
  authToken: string;
  passId: string;
  targetKind: "page" | "dialog" | "table" | "app";
  targetId: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const base = args.server.replace(/\/+$/, "");
  const fetchFn = args.fetchImpl ?? fetch;
  const qs = new URLSearchParams({
    targetKind: args.targetKind,
    targetId: args.targetId,
  });
  const res = await fetchFn(
    `${base}/api/v1/share/passes/${encodeURIComponent(args.passId)}?${qs.toString()}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${args.authToken}` },
    },
  );
  if (!res.ok) {
    const json = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(json?.message || `Revoke share pass failed (${res.status})`);
  }
}
