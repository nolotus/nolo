/**
 * ACP v1 非图片资源 Content Block 构建器（`resource` / `resource_link`）。
 *
 * 当 ACP 服务端在 `initialize` 回包中声明
 * `agentCapabilities.promptCapabilities.embeddedContext === true` 时，对于较小的本地
 * UTF-8 文本 / 代码 / Markdown / JSON 文件或显式传入 `text` 的条目，直接发出标准
 * ACP `{ type: "resource", resource: { uri, mimeType, text } }` 内嵌上下文块；
 * 对二进制附件（PDF / 音视频）、超大文件与远程 `http(s)://` URL，发出标准
 * `{ type: "resource_link", uri, name, mimeType? }`；当 `resource_link` 被禁用或本地
 * 路径不可解析时，退回纯文本路径引用块。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface AcpResourceInput {
  source: string;
  name?: string;
  mimeType?: string;
  text?: string;
}

export type AcpResourceContentBlock =
  | {
      type: "resource";
      resource: {
        uri: string;
        mimeType: string;
        text: string;
      };
    }
  | {
      type: "resource_link";
      uri: string;
      name: string;
      mimeType?: string;
    }
  | {
      type: "text";
      text: string;
    };

export interface BuildAcpResourcePromptBlocksOptions {
  cwd: string;
  allowNativeEmbeddedResource: boolean;
  allowNativeResourceLink?: boolean;
  maxInlineTextBytes?: number;
  buildFallbackBlock?: (ref: string, label?: string) => { type: "text"; text: string };
}

const DEFAULT_MAX_INLINE_TEXT_BYTES = 256 * 1024;

const EXT_TO_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".json": "application/json",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".js": "text/plain",
  ".py": "text/plain",
  ".txt": "text/plain",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 检查 ACP `agentCapabilities` 是否支持 `promptCapabilities.embeddedContext`。
 */
export function supportsAcpEmbeddedContext(agentCapabilities: unknown): boolean {
  if (!isRecord(agentCapabilities)) return false;
  const promptCaps = isRecord(agentCapabilities.promptCapabilities)
    ? agentCapabilities.promptCapabilities
    : isRecord(agentCapabilities.prompt_capabilities)
      ? agentCapabilities.prompt_capabilities
      : null;
  if (!promptCaps) return false;
  return promptCaps.embeddedContext === true || promptCaps.embedded_context === true;
}

function isHttpUrl(source: string): boolean {
  return /^https?:\/\//i.test(source);
}

function isDataUri(source: string): boolean {
  return /^data:/i.test(source);
}

function isNonFileUriScheme(source: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) && !/^file:\/\//i.test(source);
}

function parseDataUri(source: string): { mimeType: string; text?: string } | null {
  const match = /^data:([^;,]+)?((?:;[^;,]+)*?)(;base64)?,([\s\S]*)$/i.exec(source);
  if (!match) return null;
  const mimeType = (match[1] || "text/plain").trim().toLowerCase();
  const isBase64 = Boolean(match[3]);
  const payload = match[4] ?? "";
  if (!isTextLikeMimeType(mimeType)) {
    return { mimeType };
  }
  try {
    const text = isBase64
      ? Buffer.from(payload.replace(/\s+/g, ""), "base64").toString("utf8")
      : decodeURIComponent(payload);
    return { mimeType, text };
  } catch {
    return { mimeType };
  }
}

function resolveLocalFilePath(source: string, cwd: string): string | null {
  const trimmed = source.trim();
  if (!trimmed || isHttpUrl(trimmed) || isDataUri(trimmed)) {
    return null;
  }
  const fileUrlMatch = /^file:\/\/(.*)$/i.exec(trimmed);
  if (fileUrlMatch) {
    let rawPath = fileUrlMatch[1];
    try {
      rawPath = decodeURIComponent(rawPath);
    } catch {
      // Keep undecoded path if percent-encoding is malformed.
    }
    if (!rawPath) return null;
    return isAbsolute(rawPath) ? rawPath : resolve(cwd, rawPath);
  }
  return isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
}

function inferMimeTypeFromExtension(pathOrPathname: string): string | undefined {
  const ext = extname(pathOrPathname).toLowerCase();
  return EXT_TO_MIME[ext];
}

function inferLocalMimeType(localPath: string, explicitMimeType?: string): string {
  const explicit = explicitMimeType?.trim();
  if (explicit) return explicit;
  return inferMimeTypeFromExtension(localPath) ?? "application/octet-stream";
}

function inferRemoteMimeType(urlString: string, explicitMimeType?: string): string | undefined {
  const explicit = explicitMimeType?.trim();
  if (explicit) return explicit;
  try {
    const parsed = new URL(urlString);
    return inferMimeTypeFromExtension(parsed.pathname);
  } catch {
    return undefined;
  }
}

function isTextLikeMimeType(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  return normalized.startsWith("text/") || normalized === "application/json";
}

function deriveUrlLabel(urlString: string, explicitName?: string): string {
  if (explicitName?.trim()) return explicitName.trim();
  try {
    const parsed = new URL(urlString);
    const name = basename(parsed.pathname);
    return name || parsed.hostname || "resource";
  } catch {
    return "resource";
  }
}

function makeFallbackBlock(
  ref: string,
  label: string | undefined,
  buildFallbackBlock?: (ref: string, label?: string) => { type: "text"; text: string },
): { type: "text"; text: string } {
  if (buildFallbackBlock) {
    return buildFallbackBlock(ref, label);
  }
  return {
    type: "text",
    text: label?.trim() ? `[Resource: ${label.trim()} (${ref})]` : `[Resource: ${ref}]`,
  };
}

function readUtf8TextFileIfWithinLimit(localPath: string, maxBytes: number): string | null {
  try {
    const stat = statSync(localPath);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buf = readFileSync(localPath);
    if (buf.includes(0)) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

/**
 * 将非图片资源输入数组构造成 ACP v1 prompt content blocks（零动态熵）。
 */
export function buildAcpResourcePromptBlocks(
  inputs: readonly AcpResourceInput[],
  options: BuildAcpResourcePromptBlocksOptions,
): AcpResourceContentBlock[] {
  const maxInlineBytes = options.maxInlineTextBytes ?? DEFAULT_MAX_INLINE_TEXT_BYTES;
  const allowResourceLink = options.allowNativeResourceLink !== false;
  const blocks: AcpResourceContentBlock[] = [];

  for (const input of inputs) {
    const src = input.source?.trim() ?? "";
    if (!src) continue;

    if (isHttpUrl(src) || isNonFileUriScheme(src)) {
      const mimeType = inferRemoteMimeType(src, input.mimeType);
      if (
        options.allowNativeEmbeddedResource &&
        input.text !== undefined &&
        Buffer.byteLength(input.text, "utf8") <= maxInlineBytes
      ) {
        blocks.push({
          type: "resource",
          resource: {
            uri: src,
            mimeType: mimeType ?? "text/plain",
            text: input.text,
          },
        });
        continue;
      }
      if (allowResourceLink) {
        blocks.push({
          type: "resource_link",
          uri: src,
          name: deriveUrlLabel(src, input.name),
          ...(mimeType ? { mimeType } : {}),
        });
      } else {
        blocks.push(makeFallbackBlock(src, input.name, options.buildFallbackBlock));
      }
      continue;
    }

    if (isDataUri(src)) {
      const parsed = parseDataUri(src);
      const mimeType = input.mimeType?.trim() || parsed?.mimeType || "application/octet-stream";
      const inlineText = input.text ?? parsed?.text;
      if (
        options.allowNativeEmbeddedResource &&
        inlineText !== undefined &&
        Buffer.byteLength(inlineText, "utf8") <= maxInlineBytes
      ) {
        blocks.push({
          type: "resource",
          resource: {
            uri: src,
            mimeType,
            text: inlineText,
          },
        });
        continue;
      }
      if (allowResourceLink) {
        blocks.push({
          type: "resource_link",
          uri: src,
          name: input.name?.trim() || "resource",
          ...(mimeType ? { mimeType } : {}),
        });
      } else {
        blocks.push(makeFallbackBlock(src, input.name, options.buildFallbackBlock));
      }
      continue;
    }

    const localPath = resolveLocalFilePath(src, options.cwd);
    if (!localPath) {
      blocks.push(makeFallbackBlock(src, input.name, options.buildFallbackBlock));
      continue;
    }

    const fileUri = pathToFileURL(localPath).href;
    const mimeType = inferLocalMimeType(localPath, input.mimeType);
    const localExists = existsSync(localPath);

    if (options.allowNativeEmbeddedResource) {
      if (input.text !== undefined) {
        if (Buffer.byteLength(input.text, "utf8") <= maxInlineBytes) {
          blocks.push({
            type: "resource",
            resource: {
              uri: fileUri,
              mimeType: input.mimeType?.trim() || inferMimeTypeFromExtension(localPath) || "text/plain",
              text: input.text,
            },
          });
          continue;
        }
      } else if (localExists && isTextLikeMimeType(mimeType)) {
        const text = readUtf8TextFileIfWithinLimit(localPath, maxInlineBytes);
        if (text !== null) {
          blocks.push({
            type: "resource",
            resource: {
              uri: fileUri,
              mimeType,
              text,
            },
          });
          continue;
        }
      }
    }

    if (localExists) {
      if (allowResourceLink) {
        blocks.push({
          type: "resource_link",
          uri: fileUri,
          name: input.name?.trim() || basename(localPath),
          ...(mimeType ? { mimeType } : {}),
        });
      } else {
        blocks.push(makeFallbackBlock(localPath, input.name, options.buildFallbackBlock));
      }
      continue;
    }

    blocks.push(makeFallbackBlock(localPath, input.name, options.buildFallbackBlock));
  }

  return blocks;
}
