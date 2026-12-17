import {
  createParser,
  type EventSourceMessage,
  type EventSourceParser,
  type ParseError,
  type ParserConfig,
} from "eventsource-parser";

export type { EventSourceMessage, EventSourceParser, ParseError, ParserConfig };

/**
 * Create a WHATWG-compliant SSE parser backed by `eventsource-parser`.
 * Handles arbitrary UTF-8 chunk boundaries, `\r\n`/`\r`/`\n` line endings,
 * UTF-8 BOM, multi-line `data:` concatenation, comments, `event:`, `id:`, and `retry:`.
 */
export function createSseEventParser(config: ParserConfig): EventSourceParser {
  return createParser(config);
}

export interface ReadSseStreamOptions {
  onEvent: (event: EventSourceMessage) => void;
  onError?: (error: ParseError) => void;
  onComment?: (comment: string) => void;
  onRetry?: (retry: number) => void;
  onId?: (id: string) => void;
  /** Optional predicate checked before/after each chunk and before each event callback. */
  shouldStop?: () => boolean;
  /**
   * When true, flushes any trailing `data:` event at EOF even if the upstream
   * omitted the final blank line (`\n\n`). Defaults to `false` (strict WHATWG SSE).
   */
  flushTrailing?: boolean;
  maxBufferSize?: number;
}

/**
 * Consume a `ReadableStream<Uint8Array>` as Server-Sent Events using `eventsource-parser`.
 */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  options: ReadSseStreamOptions,
): Promise<void> {
  const {
    onEvent,
    onError,
    onComment,
    onRetry,
    onId,
    shouldStop,
    flushTrailing = false,
    maxBufferSize,
  } = options;

  const parser = createParser({
    onEvent(event) {
      if (shouldStop?.()) return;
      onEvent(event);
    },
    onError,
    onComment,
    onRetry,
    onId,
    maxBufferSize,
  });

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let completedNormally = false;
  try {
    while (!shouldStop?.()) {
      const { done, value } = await reader.read();
      if (done) {
        completedNormally = true;
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
    }
    if (completedNormally && !shouldStop?.()) {
      const tail = decoder.decode();
      if (tail) parser.feed(tail);
      if (flushTrailing) parser.feed("\n\n");
    }
  } finally {
    if (!completedNormally) await reader.cancel().catch(() => {});
    reader.releaseLock?.();
  }
}
