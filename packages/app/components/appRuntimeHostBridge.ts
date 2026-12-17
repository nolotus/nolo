import {
  APP_RUNTIME_DEFAULT_TIMEOUT_MS,
  APP_RUNTIME_MAX_CONCURRENT_REQUESTS,
  APP_RUNTIME_MAX_PAYLOAD_BYTES,
  APP_RUNTIME_MAX_UPLOAD_BYTES,
  APP_RUNTIME_PROTOCOL_VERSION,
  safeParseAppRuntimeRequest,
  utf8ByteLength,
  type AppRuntimeResourceKind,
  type AppSdkOperation,
} from "shared/contracts/appRuntimeProtocol";
import { sanitizeAppApiBasePath } from "shared/contracts/noloAppSdk";

/**
 * Trusted Host ↔ Sandboxed Opaque-Origin App MessageChannel Bridge (Section 11).
 *
 * Security invariants:
 * - Preserves Phase 1A CSP Sandbox (`allow-scripts`, NO `allow-same-origin`).
 * - Never treats `Origin: null` as identity; binds a dedicated `MessageChannel`
 *   to a specific `iframe.contentWindow` during handshake.
 * - Never exposes platform auth tokens, cookies, or host `localStorage` to the iframe.
 * - Validates every message with Valibot, caps payload size (64KB), caps concurrency (8),
 *   enforces timeout, and closes the channel on unmount/navigation.
 */
export interface AppRuntimeHostErrorEvent {
  code: string;
  status: number;
  message: string;
  resourceKind: AppRuntimeResourceKind;
  alias: string;
  operation: string;
}

export interface AppRuntimeHostBridgeOptions {
  /** Target sandboxed iframe element (or minimal window reference for tests). */
  getTargetWindow: () => Window | null;
  appId: string;
  deploymentId?: string;
  isPreview?: boolean;
  previewToken?: string;
  apiBasePath?: string;
  baseUrl: string;
  getAuthHeaders: () => Record<string, string> | Promise<Record<string, string>>;
  fetchImpl?: typeof fetch;
  credentials?: RequestCredentials;
  maxConcurrent?: number;
  timeoutMs?: number;
  /**
   * Optional Trusted Host UI hook invoked on recoverable auth/consent/deployment errors.
   * Returning `"retry"` re-runs the pending runtime request once after consent completes.
   */
  onRecoverableError?: (
    event: AppRuntimeHostErrorEvent,
  ) => Promise<"retry" | "handled" | "pass">;
}

export interface AppRuntimeHostBridgeHandle {
  /** Initiates handshake by transferring port2 to the sandboxed iframe window. */
  connect(): MessagePort | null;
  /** Closes active channel and aborts in-flight requests (e.g., on user switch/sign-out) without permanently disabling reconnect. */
  resetChannel(): void;
  /** Closes port1 and aborts all in-flight host requests (call on unmount or navigation). */
  destroy(): void;
  /** Number of currently in-flight requests. */
  getInFlightCount(): number;
}

export function createAppRuntimeHostBridge(
  options: AppRuntimeHostBridgeOptions,
): AppRuntimeHostBridgeHandle {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const trimmedDeploymentId = options.deploymentId?.trim() || undefined;
  const effectiveIsPreview = Boolean(
    trimmedDeploymentId && (options.isPreview ?? Boolean(options.previewToken?.trim())),
  );
  const trimmedPreviewToken = effectiveIsPreview
    ? options.previewToken?.trim() || undefined
    : undefined;
  const sanitizedApiBasePath = sanitizeAppApiBasePath(options.apiBasePath) || undefined;
  const fetchImpl = options.fetchImpl ?? fetch;
  const MAX_TIMER_DELAY_MS = 2_147_483_647;
  const maxConcurrent =
    typeof options.maxConcurrent === "number" && Number.isFinite(options.maxConcurrent)
      ? Math.max(1, Math.floor(options.maxConcurrent))
      : APP_RUNTIME_MAX_CONCURRENT_REQUESTS;
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)
      ? Math.min(MAX_TIMER_DELAY_MS, Math.max(1000, Math.floor(options.timeoutMs)))
      : APP_RUNTIME_DEFAULT_TIMEOUT_MS;

  let port1: MessagePort | null = null;
  let destroyed = false;
  const inFlight = new Set<AbortController>();

  const sendResponse = (
    targetPort: MessagePort,
    requestId: string,
    result: { ok: true; data: unknown } | { ok: false; code: string; message: string; status?: number },
  ) => {
    if (destroyed || port1 !== targetPort) return;
    targetPort.postMessage(
      result.ok
        ? {
            version: APP_RUNTIME_PROTOCOL_VERSION,
            type: "nolo:runtime:response",
            requestId,
            ok: true,
            data: result.data,
          }
        : {
            version: APP_RUNTIME_PROTOCOL_VERSION,
            type: "nolo:runtime:response",
            requestId,
            ok: false,
            error: {
              code: result.code,
              message: result.message,
              ...(result.status !== undefined ? { status: result.status } : {}),
            },
          },
    );
  };

  const handlePortMessage = async (targetPort: MessagePort, event: MessageEvent) => {
    if (destroyed || port1 !== targetPort) return;
    const raw = event.data;
    const fallbackRequestId =
      raw && typeof raw === "object" && typeof (raw as any).requestId === "string"
        ? (raw as any).requestId
        : "";

    const isBinarySpaceUpload =
      Boolean(raw && typeof raw === "object") &&
      (raw as Record<string, unknown>).resourceKind === "space" &&
      (raw as Record<string, unknown>).operation === "upload";

    if (isBinarySpaceUpload) {
      const rawRecord = raw as Record<string, unknown>;
      const rawPayload =
        rawRecord.payload && typeof rawRecord.payload === "object" && !Array.isArray(rawRecord.payload)
          ? (rawRecord.payload as Record<string, unknown>)
          : {};
      const { bytes: rawBytes, ...metaPayload } = rawPayload;
      const metaCheckEnvelope = { ...rawRecord, payload: metaPayload };
      if (utf8ByteLength(metaCheckEnvelope) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
        if (fallbackRequestId) {
          sendResponse(targetPort, fallbackRequestId, {
            ok: false,
            code: "PAYLOAD_TOO_LARGE",
            message: "Upload metadata exceeds 64KB limit",
            status: 413,
          });
        }
        return;
      }
      const byteLength =
        rawBytes instanceof ArrayBuffer
          ? rawBytes.byteLength
          : ArrayBuffer.isView(rawBytes)
            ? rawBytes.byteLength
            : -1;
      if (byteLength > APP_RUNTIME_MAX_UPLOAD_BYTES) {
        if (fallbackRequestId) {
          sendResponse(targetPort, fallbackRequestId, {
            ok: false,
            code: "PAYLOAD_TOO_LARGE",
            message: `Uploaded file exceeds maximum allowed size (${APP_RUNTIME_MAX_UPLOAD_BYTES} bytes)`,
            status: 413,
          });
        }
        return;
      }
    } else if (utf8ByteLength(raw) > APP_RUNTIME_MAX_PAYLOAD_BYTES) {
      if (fallbackRequestId) {
        sendResponse(targetPort, fallbackRequestId, {
          ok: false,
          code: "PAYLOAD_TOO_LARGE",
          message: "Runtime message exceeds 64KB limit",
          status: 413,
        });
      }
      return;
    }

    const parsed = safeParseAppRuntimeRequest(raw);
    if (!parsed.success) {
      if (fallbackRequestId) {
        sendResponse(targetPort, fallbackRequestId, {
          ok: false,
          code: "INVALID_MESSAGE",
          message: parsed.issues[0]?.message ?? "Invalid runtime request message",
          status: 400,
        });
      }
      return;
    }

    const req = parsed.output;
    if (inFlight.size >= maxConcurrent) {
      sendResponse(targetPort, req.requestId, {
        ok: false,
        code: "TOO_MANY_REQUESTS",
        message: `Max concurrent runtime requests (${maxConcurrent}) exceeded`,
        status: 429,
      });
      return;
    }

    const controller = new AbortController();
    inFlight.add(controller);
    const effectiveTimeoutMs =
      req.resourceKind === "space" && req.operation === "upload"
        ? Math.max(timeoutMs, 60_000)
        : timeoutMs;
    let timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);

    const normalizeErrorPayload = (
      status: number,
      body: Record<string, any> | null,
    ): { code: string; message: string } => {
      const rawCode = typeof body?.code === "string" ? body.code : `HTTP_${status}`;
      const rawMsg =
        typeof body?.error === "string"
          ? body.error
          : typeof body?.message === "string"
            ? body.message
            : `Runtime call failed (${status})`;

      if (status === 401 || rawCode === "UNAUTHORIZED" || rawCode === "UNAUTHENTICATED") {
        return {
          code: "AUTH_REQUIRED",
          message: "Please sign in to Nolo to access personal data in this app.",
        };
      }
      if (rawMsg.includes("GRANT_REVOKED") || rawMsg.includes("has been revoked")) {
        return {
          code: "GRANT_REVOKED",
          message: "Access to your data for this app was revoked. Approve access again to continue.",
        };
      }
      if (
        rawMsg.includes("CONSENT_REQUIRED") ||
        rawMsg.includes("Consent is required") ||
        rawMsg.includes("not bound in your grant") ||
        rawMsg.includes("External data handling notice")
      ) {
        return {
          code: "CONSENT_REQUIRED",
          message: "Please review and approve data access before continuing.",
        };
      }
      if (
        status === 409 &&
        (rawMsg.includes("DEPLOYMENT_CHANGED") || rawMsg.includes("no longer active"))
      ) {
        return {
          code: "DEPLOYMENT_CHANGED",
          message: "This app has been updated. Reload the page to use the latest version.",
        };
      }
      if (rawCode === "RESOURCE_UNAVAILABLE" || status === 404) {
        return {
          code: "RESOURCE_UNAVAILABLE",
          message: "The requested resource is no longer available.",
        };
      }
      return { code: rawCode, message: rawMsg };
    };

    const executeRuntimeFetch = async (): Promise<Response> => {
      const authHeaders = await options.getAuthHeaders();
      const kind: AppRuntimeResourceKind = req.resourceKind ?? "table";
      const url = `${baseUrl}/api/apps/${encodeURIComponent(options.appId)}/runtime/${encodeURIComponent(kind)}/${encodeURIComponent(req.alias)}/${encodeURIComponent(req.operation as AppSdkOperation)}`;
      if (kind === "space" && req.operation === "upload") {
        const payload = (req.payload ?? {}) as Record<string, unknown>;
        const rawBytes = payload.bytes;
        let blobPart: BlobPart;
        if (rawBytes instanceof ArrayBuffer) {
          blobPart = rawBytes;
        } else if (ArrayBuffer.isView(rawBytes)) {
          const copy = new Uint8Array(rawBytes.byteLength);
          copy.set(new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength));
          blobPart = copy.buffer;
        } else {
          blobPart = new Uint8Array(0);
        }
        const fileName = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : "";
        const mimeType =
          typeof payload.mimeType === "string" && payload.mimeType.trim()
            ? payload.mimeType.trim()
            : "application/octet-stream";
        const form = new FormData();
        form.append("file", new Blob([blobPart], { type: mimeType }), fileName || "upload");
        form.append("name", fileName);
        form.append("mimeType", mimeType);
        if (typeof payload.categoryId === "string" && payload.categoryId.trim()) {
          form.append("categoryId", payload.categoryId.trim());
        }
        if (Array.isArray(payload.tags) && payload.tags.length > 0) {
          form.append("tags", JSON.stringify(payload.tags));
        }
        if (payload.metadata && typeof payload.metadata === "object" && !Array.isArray(payload.metadata)) {
          form.append("metadata", JSON.stringify(payload.metadata));
        }
        return fetchImpl(url, {
          method: "POST",
          ...(options.credentials ? { credentials: options.credentials } : {}),
          headers: {
            "X-Nolo-App-Runtime": "1",
            ...(trimmedDeploymentId ? { "X-Nolo-Deployment-Id": trimmedDeploymentId } : {}),
            ...(trimmedPreviewToken ? { "X-Nolo-Preview-Token": trimmedPreviewToken } : {}),
            ...authHeaders,
          },
          body: form,
          signal: controller.signal,
        });
      }
      return fetchImpl(url, {
        method: "POST",
        ...(options.credentials ? { credentials: options.credentials } : {}),
        headers: {
          "Content-Type": "application/json",
          ...((kind === "ai" || kind === "agent") && req.operation === "stream" ? { Accept: "text/event-stream" } : {}),
          "X-Nolo-App-Runtime": "1",
          ...(trimmedDeploymentId ? { "X-Nolo-Deployment-Id": trimmedDeploymentId } : {}),
          ...(trimmedPreviewToken ? { "X-Nolo-Preview-Token": trimmedPreviewToken } : {}),
          ...authHeaders,
        },
        body: JSON.stringify(req.payload ?? {}),
        signal: controller.signal,
      });
    };

    try {
      const kind: AppRuntimeResourceKind = req.resourceKind ?? "table";
      let res = await executeRuntimeFetch();
      if (!res.ok) {
        let body = (await res.json().catch(() => null)) as Record<string, any> | null;
        if (destroyed || port1 !== targetPort) return;
        let normalized = normalizeErrorPayload(res.status, body);

        if (
          options.onRecoverableError &&
          (normalized.code === "AUTH_REQUIRED" ||
            normalized.code === "CONSENT_REQUIRED" ||
            normalized.code === "GRANT_REVOKED" ||
            normalized.code === "DEPLOYMENT_CHANGED")
        ) {
          clearTimeout(timer);
          const action = await options.onRecoverableError({
            code: normalized.code,
            status: res.status,
            message: normalized.message,
            resourceKind: kind,
            alias: req.alias,
            operation: String(req.operation),
          });
          if (action === "retry" && !destroyed && port1 === targetPort) {
            timer = setTimeout(() => controller.abort(), timeoutMs);
            res = await executeRuntimeFetch();
            if (!res.ok) {
              body = (await res.json().catch(() => null)) as Record<string, any> | null;
              if (destroyed || port1 !== targetPort) return;
              normalized = normalizeErrorPayload(res.status, body);
            }
          }
        }

        if (!res.ok) {
          sendResponse(targetPort, req.requestId, {
            ok: false,
            code: normalized.code,
            message: normalized.message,
            status: res.status,
          });
          return;
        }
      }
      if ((kind === "ai" || kind === "agent") && req.operation === "stream" && (res.headers.get("Content-Type") ?? "").toLowerCase().includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let fullText = "";
        let usage: Record<string, unknown> | undefined;
        let finishReason: string | undefined;
        const streamTimeoutMs = Math.min(MAX_TIMER_DELAY_MS, Math.max(timeoutMs, 60_000));
        const processSseLine = (rawLine: string) => {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) return;
          const rawData = line.slice(5).trim();
          if (!rawData || rawData === "[DONE]") return;
          try {
            const parsedChunk = JSON.parse(rawData) as Record<string, any>;
            const delta = typeof parsedChunk.delta === "string" ? parsedChunk.delta : "";
            const reasoningDelta = typeof parsedChunk.reasoningDelta === "string" ? parsedChunk.reasoningDelta : undefined;
            if (delta) fullText += delta;
            if (parsedChunk.usage && typeof parsedChunk.usage === "object") usage = parsedChunk.usage;
            if (typeof parsedChunk.finishReason === "string") finishReason = parsedChunk.finishReason;
            if ((delta || reasoningDelta || parsedChunk.usage || parsedChunk.finishReason) && !destroyed && port1 === targetPort) {
              targetPort.postMessage({
                version: APP_RUNTIME_PROTOCOL_VERSION,
                type: "nolo:runtime:stream-chunk",
                requestId: req.requestId,
                ...(delta ? { delta } : {}),
                ...(reasoningDelta ? { reasoningDelta } : {}),
                ...(parsedChunk.usage ? { usage: parsedChunk.usage } : {}),
                ...(parsedChunk.finishReason ? { finishReason: parsedChunk.finishReason } : {}),
              });
            }
          } catch {
            // Ignore malformed SSE keepalive/comment frame
          }
        };
        const drainBufferedSseLines = (flushRemainder: boolean) => {
          let nl: number;
          while ((nl = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            processSseLine(line);
          }
          if (flushRemainder && buffer.trim()) {
            const remainder = buffer;
            buffer = "";
            processSseLine(remainder);
          }
        };
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), streamTimeoutMs);
        while (true) {
          const { value, done } = await reader.read();
          if (destroyed || port1 !== targetPort) break;
          if (done) {
            buffer += decoder.decode();
            drainBufferedSseLines(true);
            break;
          }
          clearTimeout(timer);
          timer = setTimeout(() => controller.abort(), streamTimeoutMs);
          buffer += decoder.decode(value, { stream: true });
          drainBufferedSseLines(false);
        }
        sendResponse(targetPort, req.requestId, {
          ok: true,
          data: {
            text: fullText,
            ...(usage ? { usage } : {}),
            ...(finishReason ? { finishReason } : {}),
          },
        });
        return;
      }
      if (kind === "attachment" && req.operation === "read") {
        const bytes = await res.arrayBuffer();
        const metaHeader = res.headers.get("X-Nolo-Attachment-Meta");
        const fallbackMetadata = {
          alias: req.alias,
          fileName: "attachment",
          mimeType: res.headers.get("Content-Type") ?? "application/octet-stream",
          sizeBytes: bytes.byteLength,
          isActiveContent: false,
        };
        const metadata = parseAttachmentMetaHeader(metaHeader, fallbackMetadata);
        if (!destroyed && port1 === targetPort) {
          targetPort.postMessage(
            {
              version: APP_RUNTIME_PROTOCOL_VERSION,
              type: "nolo:runtime:response",
              requestId: req.requestId,
              ok: true,
              data: { metadata, bytes },
            },
            [bytes],
          );
        }
        return;
      }
      const body = (await res.json().catch(() => null)) as Record<string, any> | null;
      sendResponse(targetPort, req.requestId, {
        ok: true,
        data: body && "data" in body ? body.data : body,
      });
    } catch (err) {
      const aborted = (err as Error)?.name === "AbortError";
      sendResponse(targetPort, req.requestId, {
        ok: false,
        code: aborted ? "TIMEOUT" : "NETWORK_ERROR",
        message: aborted ? `Runtime request timed out after ${timeoutMs}ms` : ((err as Error)?.message ?? "Network error"),
      });
    } finally {
      clearTimeout(timer);
      inFlight.delete(controller);
    }
  };

  const connect = (): MessagePort | null => {
    if (destroyed) return null;
    // Close any previous channel and abort in-flight requests before opening a new one.
    resetChannel();
    const targetWindow = options.getTargetWindow();
    if (!targetWindow) return null;

    const channel = new MessageChannel();
    const activePort = channel.port1;
    port1 = activePort;
    activePort.onmessage = (event) => {
      void handlePortMessage(activePort, event);
    };
    port1.start?.();

    // Transfer port2 exclusively to the specific iframe window; targetOrigin "*" is required
    // for opaque-origin sandboxed iframes, and security comes from transferring the unforgeable
    // MessagePort directly to `iframe.contentWindow`.
    targetWindow.postMessage(
      {
        version: APP_RUNTIME_PROTOCOL_VERSION,
        type: "nolo:runtime:handshake",
        appId: options.appId,
        runtimeMeta: {
          appId: options.appId,
          ...(trimmedDeploymentId ? { deploymentId: trimmedDeploymentId } : {}),
          isPreview: effectiveIsPreview,
          ...(trimmedPreviewToken ? { previewToken: trimmedPreviewToken } : {}),
          ...(sanitizedApiBasePath ? { apiBasePath: sanitizedApiBasePath } : {}),
        },
      },
      "*",
      [channel.port2],
    );
    return channel.port2;
  };

  const resetChannel = () => {
    for (const ctrl of inFlight) ctrl.abort();
    inFlight.clear();
    if (port1) {
      port1.close();
      port1 = null;
    }
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    resetChannel();
  };

  return {
    connect,
    resetChannel,
    destroy,
    getInFlightCount: () => inFlight.size,
  };
}

export function parseAttachmentMetaHeader<T extends Record<string, unknown>>(
  metaHeader: string | null | undefined,
  fallback: T,
): T {
  if (!metaHeader) return fallback;
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(metaHeader));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as T;
    }
    return fallback;
  } catch {
    return fallback;
  }
}
