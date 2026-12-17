/**
 * Pure, browser-safe extraction and deduplication of non-image file/resource
 * attachments from multimodal chat message content (`userInput` / `messages`).
 */

export interface CliResourceInputItem {
  source: string;
  name?: string;
  mimeType?: string;
  text?: string;
}

const RESOURCE_PART_TYPES = new Set([
  "file",
  "resource",
  "resource_link",
  "document",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstTrimmedString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return undefined;
}

function firstString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string") return candidate;
  }
  return undefined;
}

export function extractResourceInputFromPart(part: unknown): CliResourceInputItem | null {
  if (!isRecord(part)) return null;
  const partType = typeof part.type === "string" ? part.type : "";
  if (!RESOURCE_PART_TYPES.has(partType)) return null;

  const nestedResource = isRecord(part.resource) ? part.resource : null;
  const nestedFile = isRecord(part.file) ? part.file : null;
  const nestedFileUrl = isRecord(part.file_url) ? part.file_url : null;
  const nestedSource = isRecord(part.source) ? part.source : null;

  const mimeType = firstTrimmedString(
    part.mimeType,
    part.mime_type,
    part.mediaType,
    part.media_type,
    nestedResource?.mimeType,
    nestedResource?.mime_type,
    nestedFile?.mime_type,
    nestedFile?.mimeType,
    nestedSource?.mimeType,
    nestedSource?.media_type,
  );

  const name = firstTrimmedString(
    part.name,
    part.filename,
    part.title,
    nestedResource?.name,
    nestedFile?.filename,
    nestedFile?.name,
  );

  const text = firstString(part.text, nestedResource?.text);

  let source = firstTrimmedString(
    typeof part.source === "string" ? part.source : undefined,
    typeof part.file_url === "string" ? part.file_url : nestedFileUrl?.url,
    part.uri,
    part.url,
    part.path,
    nestedResource?.uri,
    nestedResource?.url,
    nestedResource?.path,
    nestedFile?.url,
    nestedFile?.path,
    nestedSource?.url,
    nestedSource?.uri,
    nestedSource?.path,
  );

  if (!source) {
    const rawData = firstTrimmedString(
      part.data,
      nestedSource?.data,
      nestedFile?.file_data,
    );
    if (rawData) {
      source = /^(?:data:|https?:\/\/|file:\/\/)/i.test(rawData)
        ? rawData
        : `data:${mimeType ?? "application/octet-stream"};base64,${rawData}`;
    } else if (text !== undefined) {
      source = `data:${mimeType ?? "text/plain"};charset=utf-8,${encodeURIComponent(text)}`;
    }
  }

  if (!source) return null;

  return {
    source,
    ...(name ? { name } : {}),
    ...(mimeType ? { mimeType } : {}),
    ...(text !== undefined ? { text } : {}),
  };
}

export function extractResourceInputsFromContent(content: unknown): CliResourceInputItem[] {
  if (!Array.isArray(content)) return [];
  const results: CliResourceInputItem[] = [];
  for (const part of content) {
    const extracted = extractResourceInputFromPart(part);
    if (extracted) results.push(extracted);
  }
  return results;
}

export function dedupeResourceInputs(
  inputs: readonly CliResourceInputItem[],
): CliResourceInputItem[] {
  const seen = new Set<string>();
  const deduped: CliResourceInputItem[] = [];
  for (const item of inputs) {
    const src = item?.source?.trim();
    if (!src) continue;
    const key = `${src}\0${item.name ?? ""}\0${item.mimeType ?? ""}\0${item.text ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      source: src,
      ...(item.name ? { name: item.name } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
      ...(item.text !== undefined ? { text: item.text } : {}),
    });
  }
  return deduped;
}

export function extractResourceInputsFromMessages(
  messages: ReadonlyArray<{ content?: unknown }>,
): CliResourceInputItem[] {
  const collected: CliResourceInputItem[] = [];
  for (const message of messages) {
    collected.push(...extractResourceInputsFromContent(message?.content));
  }
  return dedupeResourceInputs(collected);
}
