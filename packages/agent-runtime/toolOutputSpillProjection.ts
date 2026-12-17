import { spillToolOutput, countLines } from "./toolSpillStore";
import { sliceUtf16SafeHead, sliceUtf16SafeTail } from "../ai/context/tokenUtils";

export const TOOL_OUTPUT_SPILL_BYTES = 30 * 1024;
export const TOOL_OUTPUT_SPILL_LINES = 800;
const HEAD_LINES = 30;
const TAIL_LINES = 50;
// Bound pathological single lines as well as ordinary line-oriented logs.
const PREVIEW_CHARS = 12 * 1024;
const MARKER = /\[Omitted \d+ (?:lines|bytes) \([\d.]+ KB\)\. Full output saved to [^\n]+\]/;
const TRUNCATED_SPILL_MARKER = /\[\.\.\. truncated \d+ chars; spillFile=[^\s\];]+(?:; totalLines=\d+; hint=[^\]]+)? \.\.\.\]/;

export function isSpilledToolOutput(text: string): boolean {
  return MARKER.test(text) && text.length <= PREVIEW_CHARS * 2 + 2048;
}

export function formatSpilledToolOutput(args: {
  head: string; tail: string; totalLines: number; byteLength: number; displayPath: string;
}): string {
  const safeByteLength =
    Number.isFinite(args.byteLength) && args.byteLength > 0 ? args.byteLength : 0;
  const safeTotalLines =
    Number.isFinite(args.totalLines) && args.totalLines > 0
      ? Math.floor(args.totalLines)
      : 0;
  const sizeKb = (safeByteLength / 1024).toFixed(1);
  // Byte-limited single-line or few-line payloads (e.g. JSON-stringified tool results)
  // have totalLines <= HEAD_LINES + TAIL_LINES; line-slicing would duplicate the same line
  // and print "Omitted 0 lines". Slice by char bounds and report omitted bytes instead.
  if (safeTotalLines <= HEAD_LINES + TAIL_LINES) {
    const halfChars = Math.min(
      PREVIEW_CHARS,
      Math.max(1, Math.floor(Math.min(args.head.length, args.tail.length) / 3)),
    );
    const head = sliceUtf16SafeHead(args.head, halfChars);
    const tail = sliceUtf16SafeTail(args.tail, halfChars);
    const omittedBytes = Math.max(
      0,
      safeByteLength - Buffer.byteLength(head) - Buffer.byteLength(tail),
    );
    return `${head}\n\n[Omitted ${omittedBytes} bytes (${sizeKb} KB). Full output saved to ${args.displayPath}]\n\n${tail}`;
  }
  const headLines = args.head.split("\n").slice(0, HEAD_LINES);
  const tailLines = args.tail.split("\n").slice(-TAIL_LINES);
  const head = sliceUtf16SafeHead(headLines.join("\n"), PREVIEW_CHARS);
  const tail = sliceUtf16SafeTail(tailLines.join("\n"), PREVIEW_CHARS);
  const omitted = Math.max(0, safeTotalLines - headLines.length - tailLines.length);
  return `${head}\n\n[Omitted ${omitted} lines (${sizeKb} KB). Full output saved to ${args.displayPath}]\n\n${tail}`;
}

/** Called once before durable history insertion; subsequent projections are no-ops. */
export function spillLargeToolOutput(content: string, toolName?: string, workspaceRoot?: string): string {
  if (isSpilledToolOutput(content)) return content;
  if (TRUNCATED_SPILL_MARKER.test(content) && content.length <= PREVIEW_CHARS * 2 + 2048) {
    return content;
  }
  const byteLength = Buffer.byteLength(content);
  const totalLines = countLines(content);
  if (byteLength <= TOOL_OUTPUT_SPILL_BYTES && totalLines <= TOOL_OUTPUT_SPILL_LINES) return content;
  // Do not discard the original if the filesystem cannot retain it.
  try {
    const spill = spillToolOutput({ content, toolName, workspaceRoot });
    return formatSpilledToolOutput({ head: content, tail: content, totalLines, byteLength, displayPath: spill.displayPath });
  } catch {
    // Retain the source on write failure; do not advertise a nonexistent file.
    // The ordinary provider budget guard still prevents an oversized request.
    return content;
  }
}
