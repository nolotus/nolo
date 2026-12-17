/**
 * SSE 读取的共享读法。帧**内容**怎么解释仍归各 provider（见 sseDataLine.ts）。
 *
 * - `readSseFrames`（流式，按 `\n\n` 切帧）：openAiCompatible / platformChat。
 *   边收边 yield，调用方能逐帧回调 onTextDelta。
 * - `streamSseDataValues`（流式，按 `\n` 逐行解析并 yield）：codexResponses /
 *   antigravityCloudCode 等逐行 JSON 协议，上游每推一个 chunk 就能立即被消费。
 * - `readSseDataValues`（攒完再返回，按 `\n` 逐行解析）：基于 streamSseDataValues。
 */
export async function* readSseFrames(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("SSE response did not include a readable body.");
  }
  const decoder = new TextDecoder();
  let buffer = "";
  const cancelOnAbort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancelOnAbort, { once: true });
  try {
    signal?.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = findSseFrameBoundary(buffer);
      while (boundary) {
        yield buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.separatorLength);
        boundary = findSseFrameBoundary(buffer);
      }
    }
    const remaining = decoder.decode();
    if (remaining) {
      buffer += remaining;
      let boundary = findSseFrameBoundary(buffer);
      while (boundary) {
        yield buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.separatorLength);
        boundary = findSseFrameBoundary(buffer);
      }
    }
    if (buffer.trim()) yield buffer;
  } finally {
    signal?.removeEventListener("abort", cancelOnAbort);
    await releaseSseReader(reader);
  }
}

/**
 * 找到一个完整 SSE 帧的边界起点（空行位置）。
 *
 * SSE 规范理论允许行终止符为 CRLF、LF 或 CR。实际主流 LLM 上游服务端只发送
 * `\n\n`（LF 换行）与 `\r\n\r\n`（CRLF 换行）两种形式。本项目传输层明确支持
 * 这两种边界模式（取最早出现者），避免 CRLF 帧被错误截断；不引入对独立 CR（`\r\r`）
 * 的非必要宽泛解析，使实现与实测支持子集严格一致。
 *
 * 返回边界起点 index 和该分隔符总长度，供调用方跳过；没有完整空行时返回 null。
 */
function findSseFrameBoundary(
  buffer: string,
): { index: number; separatorLength: number } | null {
  const lfLf = buffer.indexOf("\n\n");
  const crLfCrLf = buffer.indexOf("\r\n\r\n");
  if (lfLf === -1 && crLfCrLf === -1) return null;
  // `\r\n\r\n` 内部不会包含 `\n\n`（`\n` 后紧跟 `\r`），所以两种可以各自独立取最早。
  const useLf = lfLf !== -1 && (crLfCrLf === -1 || lfLf < crLfCrLf);
  return useLf
    ? { index: lfLf, separatorLength: 2 }
    : { index: crLfCrLf, separatorLength: 4 };
}

/**
 * 逐行解析 SSE `data:` 并以 AsyncGenerator 形式实时 yield `parse` 返回的非空值。
 */
async function releaseSseReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  // 关键生命周期管理：当消费方提前 break 或抛出异常退出生成器时，
  // 由持有锁的 reader 执行 cancel 并释放锁，确保底层流干净关闭、不泄漏 reader 锁。
  try {
    await reader.cancel();
  } catch {
    // cancel 失败不阻塞释放锁
  }
  try {
    reader.releaseLock();
  } catch {
    // 已经释放则忽略
  }
}

export async function* streamSseDataValues<T>(
  response: Response,
  parse: (line: string) => T | null,
  signal?: AbortSignal,
): AsyncGenerator<T> {
  signal?.throwIfAborted();
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  const cancelOnAbort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancelOnAbort, { once: true });
  try {
    signal?.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const parsed = parse(line);
        if (parsed !== null) yield parsed;
      }
    }
    const remaining = decoder.decode();
    if (remaining) {
      buffer += remaining;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const parsed = parse(line);
        if (parsed !== null) yield parsed;
      }
    }
    if (buffer.trim()) {
      const parsed = parse(buffer);
      if (parsed !== null) yield parsed;
    }
  } finally {
    signal?.removeEventListener("abort", cancelOnAbort);
    await releaseSseReader(reader);
  }
}

/**
 * 逐行解析 SSE `data:`，收集 `parse` 返回的非空值。
 */
export async function readSseDataValues<T>(
  response: Response,
  parse: (line: string) => T | null,
  signal?: AbortSignal,
): Promise<T[]> {
  const values: T[] = [];
  for await (const value of streamSseDataValues(response, parse, signal)) {
    values.push(value);
  }
  return values;
}
