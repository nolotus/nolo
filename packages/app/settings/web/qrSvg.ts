/**
 * 零依赖轻量 QR Code（ISO/IEC 18004，Byte 模式，纠错等级 L，支持 Version 1–8，最大 192 字节）
 * 专用于生成 nolo://connect?... 扫码配对二维码，输出紧凑 SVG path 字符串。
 */

type VersionSpec = {
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewordsPerBlock: number;
  blocks: number;
  alignCenters: number[];
};

// Standard ISO/IEC 18004 Level-L specs for versions 1..8
const VERSION_SPECS: VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewordsPerBlock: 7, blocks: 1, alignCenters: [] },
  { version: 2, size: 25, dataCodewords: 34, ecCodewordsPerBlock: 10, blocks: 1, alignCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecCodewordsPerBlock: 15, blocks: 1, alignCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecCodewordsPerBlock: 20, blocks: 1, alignCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecCodewordsPerBlock: 26, blocks: 1, alignCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecCodewordsPerBlock: 18, blocks: 2, alignCenters: [6, 34] },
  { version: 7, size: 45, dataCodewords: 156, ecCodewordsPerBlock: 20, blocks: 2, alignCenters: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 194, ecCodewordsPerBlock: 24, blocks: 2, alignCenters: [6, 24, 42] },
];

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };
  // Mode indicator: 0100 (Byte mode)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for versions 1..9)
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }
  const capacityBits = spec.dataCodewords * 8;
  // Terminator (up to 4 zero bits)
  const terminator = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminator);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b += 1) {
      byte = (byte << 1) | bits[i + b];
    }
    out[i / 8] = byte;
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  for (let i = bits.length / 8; i < spec.dataCodewords; i += 1) {
    out[i] = pads[padIdx];
    padIdx ^= 1;
  }
  return out;
}

function interleaveBlocks(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const blockLen = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = data.subarray(offset, offset + blockLen);
    offset += blockLen;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecCodewordsPerBlock));
  }
  const total = spec.dataCodewords + spec.blocks * spec.ecCodewordsPerBlock;
  const result = new Uint8Array(total);
  let pos = 0;
  for (let i = 0; i < blockLen; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      result[pos++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      result[pos++] = ecBlocks[b][i];
    }
  }
  return result;
}

// Precomputed 15-bit BCH(15,5) format strings for ECC Level L (01) and masks 0..7
const FORMAT_BITS_L = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
];

// Version information bits for version 7 & 8
const VERSION_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
};

export type QrMatrix = {
  size: number;
  modules: Uint8Array; // 1 = dark, 0 = light, row-major
};

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = VERSION_SPECS.find((s) => bytes.length + 2 <= s.dataCodewords);
  if (!spec) {
    throw new Error("QR payload too long (max 192 bytes)");
  }

  const size = spec.size;
  const modules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r * size + c] = dark ? 1 : 0;
    reserved[r * size + c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = spec.alignCenters;
  for (const cr of centers) {
    for (const cc of centers) {
      if (reserved[cr * size + cc]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(cr + dr, cc + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      reserved[8 * size + i] = 1;
      reserved[i * size + 8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8 * size + (size - 1 - i)] = 1;
    reserved[(size - 1 - i) * size + 8] = 1;
  }
  setFn(size - 8, 8, true);

  // Version info for versions >= 7
  const vBits = VERSION_BITS[spec.version];
  if (vBits !== undefined) {
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFn(a, b, bit);
      setFn(b, a, bit);
    }
  }

  // Place interleaved codewords with mask 0 ((r + c) % 2 === 0) — clean & fast
  const maskId = 0;
  const codewords = interleaveBlocks(encodeDataCodewords(bytes, spec), spec);
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx;
        if (reserved[r * size + c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        modules[r * size + c] = dark ? 1 : 0;
      }
    }
    upward = !upward;
  }

  // Write format info bits for Level L, mask 0
  const fmt = FORMAT_BITS_L[maskId];
  for (let i = 0; i <= 5; i += 1) {
    const bit = ((fmt >>> i) & 1) === 1;
    modules[i * size + 8] = bit ? 1 : 0;
  }
  modules[7 * size + 8] = ((fmt >>> 6) & 1);
  modules[8 * size + 8] = ((fmt >>> 7) & 1);
  modules[8 * size + 7] = ((fmt >>> 8) & 1);
  for (let i = 9; i < 15; i += 1) {
    modules[8 * size + (14 - i)] = ((fmt >>> i) & 1);
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8 * size + (size - 1 - i)] = ((fmt >>> i) & 1);
  }
  for (let i = 8; i < 15; i += 1) {
    modules[(size - 15 + i) * size + 8] = ((fmt >>> i) & 1);
  }

  return { size, modules };
}

export function buildQrSvgPath(matrix: QrMatrix, quietZone = 2): { viewBoxSize: number; path: string } {
  const { size, modules } = matrix;
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r * size + c] === 1) {
        parts.push(`M${c + quietZone} ${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return {
    viewBoxSize: size + quietZone * 2,
    path: parts.join(""),
  };
}
