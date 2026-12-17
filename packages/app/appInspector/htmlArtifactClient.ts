import type { HtmlArtifact } from "core/htmlArtifact";
export type { HtmlArtifact } from "core/htmlArtifact";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ERROR_TEXT_CHARS = 512;

export type HtmlArtifactClientOptions = {
  fetchImpl?: typeof fetch;
  serverOrigin?: string;
  authToken?: string | null;
  timeoutMs?: number;
};

async function postHtmlArtifactAction<T>(
  body: Record<string, unknown>,
  errorPrefix: string,
  options?: HtmlArtifactClientOptions
): Promise<T> {
  const fetchFn = options?.fetchImpl ?? (typeof fetch !== "undefined" ? fetch : undefined);
  if (!fetchFn) {
    throw new Error("fetch is not available in current environment");
  }

  const base = options?.serverOrigin ? options.serverOrigin.replace(/\/+$/, "") : "";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options?.authToken) {
    headers.Authorization = `Bearer ${options.authToken}`;
  }

  const rawTimeout = options?.timeoutMs;
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout >= 1
      ? Math.min(Math.floor(rawTimeout), 120_000)
      : DEFAULT_TIMEOUT_MS;

  const response = await fetchFn(`${base}/api/html-artifacts`, {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const errorText = (await response.text().catch(() => "")).slice(0, MAX_ERROR_TEXT_CHARS);
    throw new Error(`${errorPrefix} (${response.status}): ${errorText || response.statusText}`);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new Error(`${errorPrefix}: 服务端返回了无效 JSON`);
  }
}

async function postSingleArtifactAction(
  body: Record<string, unknown>,
  errorPrefix: string,
  options?: HtmlArtifactClientOptions
): Promise<HtmlArtifact> {
  const data = await postHtmlArtifactAction<{ artifact?: HtmlArtifact }>(body, errorPrefix, options);
  if (!data?.artifact) {
    throw new Error("服务端未返回有效的 HTML 成品对象");
  }
  return data.artifact;
}

export function createHtmlArtifact(
  params: { title?: string; html: string; dialogKey: string },
  options?: HtmlArtifactClientOptions
): Promise<HtmlArtifact> {
  return postSingleArtifactAction(
    { action: "create", title: params.title, html: params.html, dialogKey: params.dialogKey },
    "创建 HTML 成品失败",
    options
  );
}

export function readHtmlArtifact(
  id: string,
  options?: HtmlArtifactClientOptions
): Promise<HtmlArtifact> {
  return postSingleArtifactAction({ action: "read", id }, "读取 HTML 成品失败", options);
}

export function updateHtmlArtifact(
  params: { id: string; title?: string; html?: string },
  options?: HtmlArtifactClientOptions
): Promise<HtmlArtifact> {
  return postSingleArtifactAction(
    { action: "update", id: params.id, title: params.title, html: params.html },
    "更新 HTML 成品失败",
    options
  );
}

export async function listHtmlArtifacts(
  dialogKey: string,
  options?: HtmlArtifactClientOptions
): Promise<HtmlArtifact[]> {
  const data = await postHtmlArtifactAction<{ artifacts?: HtmlArtifact[] }>(
    { action: "list", dialogKey },
    "获取 HTML 成品列表失败",
    options
  );
  return Array.isArray(data?.artifacts) ? data.artifacts : [];
}
