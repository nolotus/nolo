import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { formatImageSummary, type ImageSummary } from "./imageSummary";
import type { AgentRuntimeToolResult } from "./hostAdapter";

export const MAX_IMAGE_BASE64_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_EDGE = 1568;
const encodedBase64Bytes = (length: number) => 4 * Math.ceil(length / 3);
const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif",
};
/**
 * Decode only the container-header dimensions (no pixel decode) so the
 * passthrough fast path can decide whether a resize is needed without the
 * native sharp binary. Returns undefined when the header does not parse
 * cleanly — callers then fall through to the sharp path, which validates.
 * PNG: IHDR width/height are big-endian u32 at offsets 16/20.
 * JPEG: SOF0/SOF2 (0xC0/0xC2) segments carry height/width after the length.
 * GIF: logical screen width/height are little-endian u16 at offsets 6/8.
 * WebP: VP8 / VP8L / VP8X chunks each encode dimensions differently.
 */
export function readPngJpegWebpGifSize(bytes: Buffer, mimeType: string): { width: number; height: number } | undefined {
  try {
    if (mimeType === "image/png") {
      if (bytes.length < 24 || bytes.toString("ascii", 12, 16) !== "IHDR") return undefined;
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    if (mimeType === "image/gif") {
      if (bytes.length < 10) return undefined;
      const width = bytes.readUInt16LE(6);
      const height = bytes.readUInt16LE(8);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    if (mimeType === "image/jpeg") {
      if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
      let offset = 2;
      while (offset + 9 < bytes.length) {
        if (bytes[offset] !== 0xff) return undefined;
        const marker = bytes[offset + 1]!;
        // TEM (0x01) and RSTn (0xD0-0xD7) have no length/payload; SOI/EOI end the scan.
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0xda) return undefined;
        const segLen = bytes.readUInt16BE(offset + 2);
        if (segLen < 2) return undefined;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          // precision(1) + height(2) + width(2) follow the 2-byte length.
          const height = bytes.readUInt16BE(offset + 5);
          const width = bytes.readUInt16BE(offset + 7);
          return width > 0 && height > 0 ? { width, height } : undefined;
        }
        offset += 2 + segLen;
      }
      return undefined;
    }
    if (mimeType === "image/webp") {
      if (bytes.length < 21 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP") return undefined;
      const chunk = bytes.toString("ascii", 12, 16);
      if (chunk === "VP8 ") {
        // Lossy: frame tag(3) + magic(3) then 2-byte width/height with 2 scale bits each.
        if (bytes.length < 30) return undefined;
        const width = bytes.readUInt16LE(26) & 0x3fff;
        const height = bytes.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : undefined;
      }
      if (chunk === "VP8L") {
        // Lossless: signature(1) then 14 bits (width-1) + 14 bits (height-1), little-endian packed.
        if (bytes.length < 25 || bytes[20] !== 0x2f) return undefined;
        const packed = bytes.readUInt32LE(21);
        const width = (packed & 0x3fff) + 1;
        const height = ((packed >> 14) & 0x3fff) + 1;
        return { width, height };
      }
      if (chunk === "VP8X") {
        // Extended: canvas width-1 / height-1 as 24-bit little-endian at 24/27.
        if (bytes.length < 30) return undefined;
        const width = (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)) + 1;
        const height = (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) + 1;
        return { width, height };
      }
      return undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function detectMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
}

/**
 * Input is one resolved path; callers retain the workspace/external-file permission gate.
 *
 * `maxBase64Bytes` exists so the downscale loop is testable: with the production
 * 2 MiB cap, a JPEG q80 render of a 1568px image lands just under the limit, which
 * would make the loop unreachable from a test fixture. Production callers must not
 * override it.
 */
export async function readLocalImage(
  path: string,
  options?: { maxBase64Bytes?: number },
): Promise<AgentRuntimeToolResult & { imageSummary: ImageSummary }> {
  const limit = options?.maxBase64Bytes ?? MAX_IMAGE_BASE64_BYTES;
  const expected = MIME_BY_EXTENSION[extname(path).toLowerCase()];
  if (!expected) throw new Error("read_image: unsupported image extension (PNG/JPEG/WebP/GIF only)");
  const bytes = await readFile(path);
  if (detectMime(bytes) !== expected) throw new Error("read_image: image extension and magic bytes do not match");
  // Passthrough fast path: images already within both caps (dimension edge
  // <= MAX_IMAGE_EDGE and base64 size <= limit) need no decode at all, so
  // they must not depend on the native sharp binary. The deployment bundle
  // (installed win32 CLI) is missing sharp's @img/* platform packages, so
  // an unconditional dynamic import fails on this host even for tiny
  // screenshots that would fit as-is. Only images that actually need a
  // resize/re-encode pay for the native dependency.
  const inputSize = readPngJpegWebpGifSize(bytes, expected);
  if (inputSize && Math.max(inputSize.width, inputSize.height) <= MAX_IMAGE_EDGE && encodedBase64Bytes(bytes.length) <= limit) {
    const imageSummary = { width: inputSize.width, height: inputSize.height, bytes: bytes.length, path };
    return {
      imageSummary,
      content: formatImageSummary({ kind: "image", ...imageSummary }),
      images: [{ mimeType: expected, dataBase64: bytes.toString("base64") }],
    };
  }
  const { default: sharp } = await import("sharp");
  // Decode bomb guard; animated inputs use only the first frame.
  const image = sharp(bytes, { limitInputPixels: 40_000_000, animated: false });
  const meta = await image.metadata();
  if (!meta.width || !meta.height) throw new Error("read_image: invalid image dimensions");
  let output = bytes;
  let mimeType = expected;
  let width = meta.width;
  let height = meta.height;
  if (Math.max(width, height) > MAX_IMAGE_EDGE || encodedBase64Bytes(output.length) > limit) {
    const resized = await image.rotate()
      .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
    output = resized.data;
    width = resized.info.width;
    height = resized.info.height;
    mimeType = "image/jpeg";
  }
  // Keep q80 and reduce dimensions proportionally until the encoded payload fits.
  while (encodedBase64Bytes(output.length) > limit) {
    const current = encodedBase64Bytes(output.length);
    if (width === 1 && height === 1) {
      throw new Error(
        `read_image: compressed image ${width}x${height}, ${output.length} bytes (${current} base64 bytes) still exceeds ${limit} base64 bytes`,
      );
    }
    const scale = Math.min(0.9, Math.sqrt(limit / current) * 0.95);
    const resized = await image.clone().rotate().resize({
      width: Math.max(1, Math.floor(width * scale)),
      height: Math.max(1, Math.floor(height * scale)),
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
    output = resized.data;
    width = resized.info.width;
    height = resized.info.height;
    mimeType = "image/jpeg";
  }
  const imageSummary = { width, height, bytes: output.length, path };
  return {
    imageSummary,
    content: formatImageSummary({ kind: "image", ...imageSummary }),
    images: [{ mimeType, dataBase64: output.toString("base64") }],
  };
}
