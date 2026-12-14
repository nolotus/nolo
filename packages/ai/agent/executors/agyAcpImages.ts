/**
 * ACP v1 原生多模态图片 Content Block 构建器。
 *
 * 当 ACP 服务端在 `initialize` 回包中声明 `agentCapabilities.promptCapabilities.image === true`
 * （实测 `agy 1.5.30` 与 `gemini --experimental-acp` 均原生支持）时，直接把本地文件、`file://` URL
 * 与 `data:image/*;base64,...` 编码为标准 ACP `{ type: "image", data, mimeType, uri? }` 块放入
 * `session/prompt`，免去临时文件物化与模型额外调用 `read_file` 的开销。
 *
 * 对不支持原生图片块的旧版/Mock ACP 服务端或无法直读的远程 `http(s)://` URL，优雅退回文本路径引用。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface AcpImageInputLike {
  source: string;
  materializedPath?: string;
}

export type AcpPromptContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string; uri?: string };

/** 单张内联 base64 图片原始文件大小上限（20 MiB），超出则退回本地路径文本引用避免撑爆 stdio JSON-RPC 行。 */
const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024;

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

function sniffMimeFromBuffer(buf: Buffer, filePath: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")) {
    return "image/gif";
  }
  const ext = extname(filePath).toLowerCase();
  return EXT_TO_MIME[ext] ?? "image/png";
}

function parseDataImageUrl(source: string): { mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i.exec(source.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const data = match[2].replace(/\s+/g, "");
  if (!data) return null;
  return { mimeType, data };
}

function resolveLocalFilePath(input: AcpImageInputLike, cwd: string): string | null {
  if (input.materializedPath && input.materializedPath.trim()) {
    return isAbsolute(input.materializedPath)
      ? input.materializedPath
      : resolve(cwd, input.materializedPath);
  }
  const src = input.source.trim();
  if (!src || /^https?:\/\//i.test(src) || src.startsWith("data:")) {
    return null;
  }
  const fileUrlMatch = /^file:\/\/(.+)$/i.exec(src);
  if (fileUrlMatch) {
    const decoded = decodeURIComponent(fileUrlMatch[1]);
    return isAbsolute(decoded) ? decoded : resolve(cwd, decoded);
  }
  return isAbsolute(src) ? src : resolve(cwd, src);
}

export interface BuildAcpPromptBlocksResult {
  blocks: AcpPromptContentBlock[];
  /** 未能转为原生 `image` 块（例如服务端不支持、远程 HTTP URL 或超大文件）而需降级注入文本引用的残留项。 */
  fallbackInputs: AcpImageInputLike[];
  nativeImageCount: number;
}

export function buildAcpPromptContentBlocks(args: {
  promptText: string;
  imageInputs?: readonly AcpImageInputLike[];
  cwd: string;
  imagePromptSupported: boolean;
}): BuildAcpPromptBlocksResult {
  const inputs = args.imageInputs ?? [];
  if (inputs.length === 0 || !args.imagePromptSupported) {
    return {
      blocks: [{ type: "text", text: args.promptText }],
      fallbackInputs: [...inputs],
      nativeImageCount: 0,
    };
  }

  const imageBlocks: AcpPromptContentBlock[] = [];
  const fallbackInputs: AcpImageInputLike[] = [];

  for (const item of inputs) {
    const src = item.source?.trim() ?? "";
    if (!src) continue;

    const inline = parseDataImageUrl(src);
    if (inline) {
      imageBlocks.push({
        type: "image",
        data: inline.data,
        mimeType: inline.mimeType,
      });
      continue;
    }

    const localPath = resolveLocalFilePath(item, args.cwd);
    if (localPath && existsSync(localPath)) {
      try {
        const stat = statSync(localPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= MAX_INLINE_IMAGE_BYTES) {
          const buf = readFileSync(localPath);
          const mimeType = sniffMimeFromBuffer(buf, localPath);
          imageBlocks.push({
            type: "image",
            data: buf.toString("base64"),
            mimeType,
            uri: pathToFileURL(localPath).href,
          });
          continue;
        }
      } catch {
        // 读取失败则退回文本路径引用
      }
    }

    fallbackInputs.push(item);
  }

  return {
    blocks: [...imageBlocks, { type: "text", text: args.promptText }],
    fallbackInputs,
    nativeImageCount: imageBlocks.length,
  };
}

export function parseAcpImageCapability(agentCapabilities: Record<string, unknown> | null): boolean {
  if (!agentCapabilities) return false;
  const promptCaps =
    (agentCapabilities.promptCapabilities &&
    typeof agentCapabilities.promptCapabilities === "object"
      ? (agentCapabilities.promptCapabilities as Record<string, unknown>)
      : null) ??
    (agentCapabilities.prompt_capabilities &&
    typeof agentCapabilities.prompt_capabilities === "object"
      ? (agentCapabilities.prompt_capabilities as Record<string, unknown>)
      : null);
  return promptCaps?.image === true;
}
