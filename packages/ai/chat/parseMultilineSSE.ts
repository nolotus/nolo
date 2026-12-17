// 文件路径: chat/messages/parseMultilineSSE.ts

export type SSEParser = ((chunk: string) => any[]) & {
  /** 流结束（EOF）时刷出缓冲区中尚未以空行结尾的完整事件。 */
  flush: () => any[];
};

function parseEventBlock(ev: string, results: any[]): void {
  if (!ev.trim()) return;

  const lines = ev.split(/\r?\n/);
  let accumulator = "";

  for (const line of lines) {
    const t = line.trim();

    // 1. 处理 [DONE]（兼容 `data: [DONE]` 与无空格 `data:[DONE]`）
    if (t === "data: [DONE]" || t === "data:[DONE]") {
      if (accumulator.trim()) {
        // 尝试解析残余
        try { results.push(JSON.parse(accumulator)); } catch { /* ignore malformed tail */ }
        accumulator = "";
      }
      results.push("[DONE]");
      continue;
    }

    let content = "";
    let isDataLine = false;

    // 2. 提取内容（跳过 SSE 注释/心跳行 `:` 及 event/id/retry 字段）
    if (t.startsWith("data:")) {
      content = line.substring(line.indexOf("data:") + 5).trim();
      isDataLine = true;
    } else if (
      accumulator &&
      t &&
      !t.startsWith(":") &&
      !t.startsWith("event:") &&
      !t.startsWith("id:") &&
      !t.startsWith("retry:")
    ) {
      // 支持非标多行 JSON（没有 data: 前缀的行，视为上一行的延续）
      content = line;
    } else {
      continue; // 其他行、注释行或空行忽略
    }

    // 3. 尝试即时解析（针对每行都是独立 JSON 的情况）
    if (isDataLine && !accumulator) {
      // 只有在 accumulator 为空时才尝试单行解析，避免要把单行插入到多行中间
      try {
        const obj = JSON.parse(content);
        results.push(obj);
        continue; // 成功解析，本行处理完毕
      } catch {
        // 解析失败，说明可能是多行 JSON 的一部分
      }
    }

    // 4. 累积
    accumulator += content;
  }

  // 5. 事件结束，尝试解析累积的内容
  if (accumulator.trim()) {
    try {
      const obj = JSON.parse(accumulator);
      results.push(obj);
    } catch {
      // 仍然失败（例如被网络截断的不完整 JSON）：安全丢弃
    }
  }
}

/**
 * 创建一个 SSE 解析器实例，支持跨 chunk 累积完整事件及 EOF 刷出。
 *
 * 用法：
 *   const parseSSE = createSSEParser();
 *   const objs = parseSSE(chunk); // 每次网络 chunk 调一次
 *   const tail = parseSSE.flush(); // 流结束（done: true）时刷出尾部残余事件
 */
export function createSSEParser(): SSEParser {
  // buffer 保存「还没形成完整事件」的残余文本（跨 chunk 累积）
  let buffer = "";

  const parseSSE = ((chunk: string): any[] => {
    const results: any[] = [];
    if (!chunk) return results;

    // 追加到全局 buffer
    buffer += chunk;

    // 按 “空行” 分割成若干完整事件：
    //   一个 event = 若干行，以空行 (\n\n 或 \r\n\r\n) 结束
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? ""; // 最后一个当作“残余”，留在 buffer

    for (const ev of events) {
      parseEventBlock(ev, results);
    }

    return results;
  }) as SSEParser;

  parseSSE.flush = (): any[] => {
    const results: any[] = [];
    if (!buffer) return results;
    const remaining = buffer;
    buffer = "";
    for (const ev of remaining.split(/\r?\n\r?\n/)) {
      parseEventBlock(ev, results);
    }
    return results;
  };

  return parseSSE;
}