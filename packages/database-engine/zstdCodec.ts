import { createRequire } from "node:module";

// 4-byte magic prefix "NLZ1" (Nolo Zstd v1) for transparently compressed SQLite BLOB values.
const ZSTD_MAGIC_0 = 0x4e; // 'N'
const ZSTD_MAGIC_1 = 0x4c; // 'L'
const ZSTD_MAGIC_2 = 0x5a; // 'Z'
const ZSTD_MAGIC_3 = 0x31; // '1'

export const NLZ1_HEADER_BYTES = 4;
export const DEFAULT_NLZ1_MIN_BYTES = 512;
export const DEFAULT_NLZ1_ZSTD_LEVEL = 3;
export const ZSTD_RUNTIME_UNAVAILABLE_CODE = "ZSTD_RUNTIME_UNAVAILABLE";

type BunZstdGlobal = {
  zstdCompressSync?: (data: Uint8Array, options?: { level?: number }) => Uint8Array;
  zstdDecompressSync?: (data: Uint8Array) => Uint8Array;
};

type NodeZlibWithZstd = {
  zstdCompressSync?: (
    buffer: Uint8Array,
    options?: { params?: Record<number, number> },
  ) => Uint8Array;
  zstdDecompressSync?: (buffer: Uint8Array) => Uint8Array;
  constants?: {
    ZSTD_c_compressionLevel?: number;
  };
};

export type ZstdCodecRuntimeOptions = {
  /** Compression level (default 3). */
  level?: number;
  /** Force using the Node `node:zlib` fallback even when `Bun` is present (for cross-runtime tests). */
  forceNodeZlib?: boolean;
  /** Optional injected global scope (for unit testing Node/unsupported runtimes). */
  globalScope?: { Bun?: unknown };
  /** Optional injected `node:zlib` module (for unit testing unsupported Node < 22.15 runtimes). */
  zlibModule?: unknown;
};

let cachedNodeZlib: NodeZlibWithZstd | null | undefined;

function loadBuiltinNodeZlib(): NodeZlibWithZstd | null {
  if (cachedNodeZlib !== undefined) return cachedNodeZlib;
  try {
    const getBuiltin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      cachedNodeZlib = (getBuiltin("node:zlib") as NodeZlibWithZstd | undefined) ?? null;
      return cachedNodeZlib;
    }
    const req = createRequire(import.meta.url);
    cachedNodeZlib = (req("node:zlib") as NodeZlibWithZstd | undefined) ?? null;
    return cachedNodeZlib;
  } catch {
    cachedNodeZlib = null;
    return null;
  }
}

export function isZstdRuntimeUnavailableError(
  error: unknown,
): error is Error & { code: typeof ZSTD_RUNTIME_UNAVAILABLE_CODE } {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === ZSTD_RUNTIME_UNAVAILABLE_CODE
  );
}

function createZstdRuntimeUnavailableError(): Error & {
  code: typeof ZSTD_RUNTIME_UNAVAILABLE_CODE;
} {
  const err = new Error(
    `Zstd decompression for NLZ1 SQLite values requires Bun or Node.js >= 22.15.0 (current runtime: ${process.version})`,
  ) as Error & { code: typeof ZSTD_RUNTIME_UNAVAILABLE_CODE };
  err.code = ZSTD_RUNTIME_UNAVAILABLE_CODE;
  return err;
}

/**
 * RFC 8878 frame & block completeness verification for `node:zlib` fallback.
 *
 * Node/Bun `node:zlib.zstdDecompressSync` can return partial output without throwing
 * when a Zstd frame is truncated before `Last_Block`. Walking the 3-byte block headers
 * and `Frame_Content_Size` guarantees truncated or trailing-garbage frames fail closed.
 */
function verifyZstdStreamComplete(frame: Uint8Array, actualDecompressedBytes: number): void {
  if (frame.byteLength === 0) {
    throw new Error("Empty Zstd stream");
  }
  let pos = 0;
  let totalExpectedSize = 0;
  let allFramesHaveSize = true;
  let frameCount = 0;

  while (pos < frame.byteLength) {
    if (pos + 4 > frame.byteLength) {
      throw new Error("Truncated Zstd frame magic");
    }
    // RFC 8878 §3.1.2 Skippable Frames: 0x184D2A50..0x184D2A5F (little-endian)
    if (
      (frame[pos]! & 0xf0) === 0x50 &&
      frame[pos + 1] === 0x2a &&
      frame[pos + 2] === 0x4d &&
      frame[pos + 3] === 0x18
    ) {
      if (pos + 8 > frame.byteLength) {
        throw new Error("Truncated Zstd skippable frame header");
      }
      const skipLen =
        (frame[pos + 4]! |
          (frame[pos + 5]! << 8) |
          (frame[pos + 6]! << 16) |
          (frame[pos + 7]! << 24)) >>>
        0;
      pos += 8;
      if (pos + skipLen > frame.byteLength) {
        throw new Error("Truncated Zstd skippable frame payload");
      }
      pos += skipLen;
      frameCount += 1;
      continue;
    }

    // RFC 8878 §3.1.1 Zstandard Frame Magic: 0xFD2FB528 (little-endian)
    if (
      frame[pos] !== 0x28 ||
      frame[pos + 1] !== 0xb5 ||
      frame[pos + 2] !== 0x2f ||
      frame[pos + 3] !== 0xfd
    ) {
      throw new Error("Invalid Zstd frame magic");
    }
    if (pos + 5 > frame.byteLength) {
      throw new Error("Truncated Zstd frame header");
    }
    const fhd = frame[pos + 4]!;
    if ((fhd & 0x08) !== 0) {
      throw new Error("Invalid Zstd reserved frame header bit");
    }
    const fcsFlag = fhd >>> 6;
    const singleSegment = ((fhd >>> 5) & 1) === 1;
    const hasChecksum = ((fhd >>> 2) & 1) === 1;
    const dictIdFlag = fhd & 3;
    pos += 5;

    if (!singleSegment) {
      if (pos + 1 > frame.byteLength) {
        throw new Error("Truncated Zstd window descriptor");
      }
      pos += 1;
    }

    const dictBytes = dictIdFlag === 0 ? 0 : dictIdFlag === 1 ? 1 : dictIdFlag === 2 ? 2 : 4;
    if (pos + dictBytes > frame.byteLength) {
      throw new Error("Truncated Zstd dictionary ID");
    }
    pos += dictBytes;

    const fcsBytes =
      fcsFlag === 0 ? (singleSegment ? 1 : 0) : fcsFlag === 1 ? 2 : fcsFlag === 2 ? 4 : 8;
    if (pos + fcsBytes > frame.byteLength) {
      throw new Error("Truncated Zstd frame content size");
    }
    if (fcsBytes === 0) {
      allFramesHaveSize = false;
    } else if (fcsBytes === 1) {
      totalExpectedSize += frame[pos]!;
    } else if (fcsBytes === 2) {
      totalExpectedSize += (frame[pos]! | (frame[pos + 1]! << 8)) + 256;
    } else if (fcsBytes === 4) {
      totalExpectedSize +=
        (frame[pos]! |
          (frame[pos + 1]! << 8) |
          (frame[pos + 2]! << 16) |
          (frame[pos + 3]! << 24)) >>>
        0;
    } else {
      const lo =
        (frame[pos]! |
          (frame[pos + 1]! << 8) |
          (frame[pos + 2]! << 16) |
          (frame[pos + 3]! << 24)) >>>
        0;
      const hi =
        (frame[pos + 4]! |
          (frame[pos + 5]! << 8) |
          (frame[pos + 6]! << 16) |
          (frame[pos + 7]! << 24)) >>>
        0;
      totalExpectedSize += hi * 0x100000000 + lo;
    }
    pos += fcsBytes;

    let sawLastBlock = false;
    while (pos < frame.byteLength) {
      if (pos + 3 > frame.byteLength) {
        throw new Error("Truncated Zstd block header");
      }
      const bh = frame[pos]! | (frame[pos + 1]! << 8) | (frame[pos + 2]! << 16);
      pos += 3;
      const lastBlock = (bh & 1) === 1;
      const blockType = (bh >>> 1) & 3;
      const blockSize = bh >>> 3;
      if (blockType === 3) {
        throw new Error("Invalid Zstd reserved block type");
      }
      const payloadLen = blockType === 1 ? 1 : blockSize;
      if (pos + payloadLen > frame.byteLength) {
        throw new Error("Truncated Zstd block payload");
      }
      pos += payloadLen;
      if (lastBlock) {
        sawLastBlock = true;
        if (hasChecksum) {
          if (pos + 4 > frame.byteLength) {
            throw new Error("Truncated Zstd content checksum");
          }
          pos += 4;
        }
        break;
      }
    }
    if (!sawLastBlock) {
      throw new Error("Truncated Zstd frame before final block");
    }
    frameCount += 1;
  }

  if (frameCount === 0 || pos !== frame.byteLength) {
    throw new Error("Incomplete Zstd stream");
  }
  if (allFramesHaveSize && actualDecompressedBytes !== totalExpectedSize) {
    throw new Error(
      `Zstd decompressed size mismatch: expected ${totalExpectedSize}, got ${actualDecompressedBytes}`,
    );
  }
}

export function isNlz1Blob(blob: Uint8Array): boolean {
  return (
    blob.byteLength >= NLZ1_HEADER_BYTES &&
    blob[0] === ZSTD_MAGIC_0 &&
    blob[1] === ZSTD_MAGIC_1 &&
    blob[2] === ZSTD_MAGIC_2 &&
    blob[3] === ZSTD_MAGIC_3
  );
}

function getBunZstd(options?: ZstdCodecRuntimeOptions): BunZstdGlobal | null {
  if (options?.forceNodeZlib) return null;
  const scope = (options?.globalScope ?? globalThis) as { Bun?: BunZstdGlobal };
  return scope.Bun ?? null;
}

function getZlibZstd(options?: ZstdCodecRuntimeOptions): NodeZlibWithZstd | null {
  if (options && "zlibModule" in options) {
    return (options.zlibModule as NodeZlibWithZstd | null | undefined) ?? null;
  }
  return loadBuiltinNodeZlib();
}

/**
 * Compresses UTF-8 JSON bytes into an `NLZ1`-prefixed Zstd BLOB when `jsonUtf8Bytes.byteLength >= minBytes`
 * and `4 + compressed.byteLength < jsonUtf8Bytes.byteLength`.
 *
 * Prefers `Bun.zstdCompressSync` when running under Bun, falling back lazily to Node built-in
 * `node:zlib.zstdCompressSync` (Node.js >= 22.15). Returns `null` if compression is disabled,
 * not beneficial, or unavailable in the current runtime.
 */
export function compressNlz1IfBeneficial(
  jsonUtf8Bytes: Uint8Array,
  minBytes: number,
  options?: ZstdCodecRuntimeOptions,
): Uint8Array | null {
  if (!(minBytes > 0) || jsonUtf8Bytes.byteLength < minBytes) {
    return null;
  }
  const level = options?.level ?? DEFAULT_NLZ1_ZSTD_LEVEL;

  let compressed: Uint8Array | undefined;
  const bun = getBunZstd(options);
  if (typeof bun?.zstdCompressSync === "function") {
    compressed = bun.zstdCompressSync(jsonUtf8Bytes, { level });
  } else {
    const zlib = getZlibZstd(options);
    if (typeof zlib?.zstdCompressSync !== "function") {
      return null;
    }
    const levelParam = zlib.constants?.ZSTD_c_compressionLevel;
    compressed =
      typeof levelParam === "number"
        ? zlib.zstdCompressSync(jsonUtf8Bytes, { params: { [levelParam]: level } })
        : zlib.zstdCompressSync(jsonUtf8Bytes);
  }

  if (compressed.byteLength + NLZ1_HEADER_BYTES >= jsonUtf8Bytes.byteLength) {
    return null;
  }
  const out = new Uint8Array(NLZ1_HEADER_BYTES + compressed.byteLength);
  out[0] = ZSTD_MAGIC_0;
  out[1] = ZSTD_MAGIC_1;
  out[2] = ZSTD_MAGIC_2;
  out[3] = ZSTD_MAGIC_3;
  out.set(compressed, NLZ1_HEADER_BYTES);
  return out;
}

/**
 * Decompresses an `NLZ1`-prefixed Zstd BLOB back into raw UTF-8 bytes.
 *
 * Prefers `Bun.zstdDecompressSync` when running under Bun, falling back lazily to Node built-in
 * `node:zlib.zstdDecompressSync` (Node.js >= 22.15) with RFC 8878 frame completeness verification.
 */
export function decompressNlz1(
  blob: Uint8Array,
  options?: ZstdCodecRuntimeOptions,
): Uint8Array {
  if (!isNlz1Blob(blob)) {
    throw new Error("Invalid NLZ1 header magic");
  }
  const frame = blob.subarray(NLZ1_HEADER_BYTES);
  if (frame.byteLength === 0) {
    throw new Error("Empty NLZ1 Zstd payload");
  }

  const bun = getBunZstd(options);
  if (typeof bun?.zstdDecompressSync === "function") {
    return bun.zstdDecompressSync(frame);
  }

  const zlib = getZlibZstd(options);
  if (typeof zlib?.zstdDecompressSync !== "function") {
    throw createZstdRuntimeUnavailableError();
  }
  const decompressed = zlib.zstdDecompressSync(frame);
  verifyZstdStreamComplete(frame, decompressed.byteLength);
  return decompressed;
}
