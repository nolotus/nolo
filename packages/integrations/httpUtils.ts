const DEFAULT_MAX_ERROR_LENGTH = 500;
const QUERY_SECRET_PATTERN =
  /([?&](?:api_?key|key|token|secret|access_token)=)([^&\s]+)/gi;
const BEARER_SECRET_PATTERN = /(Bearer\s+)([^\s,;]+)/gi;

export function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel()?.catch(() => {});
  } catch {
    // Ignore body cancellation errors on already-locked or closed streams.
  }
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      cancelResponseBody(response);
      throw new Error(`Response body exceeds maximum size of ${maxBytes} bytes`);
    }
  }

  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response body exceeds maximum size of ${maxBytes} bytes`);
    }
    return text;
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Response body exceeds maximum size of ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function clampPositiveInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

export function sanitizeErrorMessage(
  message: string,
  secrets: Array<string | undefined | null> = [],
  maxLength: number = DEFAULT_MAX_ERROR_LENGTH,
): string {
  let sanitized = message
    .replace(QUERY_SECRET_PATTERN, "$1[REDACTED]")
    .replace(BEARER_SECRET_PATTERN, "$1[REDACTED]");

  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }

  if (sanitized.length > maxLength) {
    return `${sanitized.slice(0, maxLength)}...[truncated]`;
  }
  return sanitized;
}
