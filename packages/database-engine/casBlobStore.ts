import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export interface CasBlobPutResult {
  sha256: string;
  bytes: number;
  deduplicated: boolean;
}

export interface CasBlobStore {
  readonly rootDir: string;
  put(data: Buffer | Uint8Array | string): Promise<CasBlobPutResult>;
  get(sha256: string): Promise<Buffer | null>;
  getUtf8(sha256: string): Promise<string | null>;
  has(sha256: string): Promise<boolean>;
}

export interface FileCasBlobStoreOptions {
  rootDir: string;
  maxBlobBytes?: number;
  /** Verify SHA-256 on read (default: true, fail-closed on silent bit-rot or tampering). */
  verifyOnRead?: boolean;
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_PATTERN.test(value);
}

export function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function toBuffer(data: Buffer | Uint8Array | string): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (typeof data === "string") return Buffer.from(data, "utf8");
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function shardPath(rootDir: string, sha256: string): string {
  return join(rootDir, sha256.slice(0, 2), sha256.slice(2, 4), sha256);
}

function isEnoentError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: unknown }).code === "ENOENT");
}

/**
 * Type 3 Immutable Content-Addressed Blob Store on local filesystem (R2-sync friendly).
 *
 * Physical invariants:
 * - Strict 64-hex SHA-256 addressing (no path traversal or delimiter injection).
 * - Atomic sibling temp file + fsync + POSIX rename (never exposes partial writes).
 * - Content deduplication across identical payloads.
 * - Optional read-side SHA-256 verification (fail-closed on corruption).
 */
export function createFileCasBlobStore(
  options: FileCasBlobStoreOptions,
): CasBlobStore {
  const rootDir = resolve(options.rootDir);
  const maxBlobBytes = options.maxBlobBytes;
  if (
    maxBlobBytes !== undefined &&
    (typeof maxBlobBytes !== "number" || !Number.isFinite(maxBlobBytes) || maxBlobBytes < 0)
  ) {
    throw new RangeError(`Invalid maxBlobBytes: ${String(maxBlobBytes)}`);
  }
  const verifyOnRead = options.verifyOnRead !== false;

  return {
    rootDir,

    async put(data: Buffer | Uint8Array | string): Promise<CasBlobPutResult> {
      const buf = toBuffer(data);
      if (maxBlobBytes !== undefined && buf.byteLength > maxBlobBytes) {
        throw new Error(
          `CAS blob exceeds maxBlobBytes (${buf.byteLength} > ${maxBlobBytes})`,
        );
      }
      const sha256 = sha256Buffer(buf);
      const targetPath = shardPath(rootDir, sha256);

      try {
        const st = await lstat(targetPath);
        if (st.isFile() && st.size === buf.byteLength) {
          return { sha256, bytes: buf.byteLength, deduplicated: true };
        }
      } catch {
        // ENOENT or transient error -> fall through to atomic write.
      }

      const parentDir = dirname(targetPath);
      await mkdir(parentDir, { recursive: true });
      const tempPath = join(
        parentDir,
        `.${sha256}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
      );

      let pending = false;
      try {
        const fh = await open(tempPath, "wx", 0o644);
        pending = true;
        try {
          let offset = 0;
          while (offset < buf.byteLength) {
            const { bytesWritten } = await fh.write(
              buf,
              offset,
              buf.byteLength - offset,
            );
            if (bytesWritten === 0) {
              throw new Error(`Short write while persisting CAS blob ${sha256}`);
            }
            offset += bytesWritten;
          }
          await fh.sync();
        } finally {
          await fh.close();
        }
        await rename(tempPath, targetPath);
        pending = false;
      } finally {
        if (pending) {
          await unlink(tempPath).catch(() => {});
        }
      }

      return { sha256, bytes: buf.byteLength, deduplicated: false };
    },

    async get(sha256: string): Promise<Buffer | null> {
      if (!isValidSha256Hex(sha256)) return null;
      const targetPath = shardPath(rootDir, sha256);
      let st;
      try {
        st = await lstat(targetPath);
      } catch (err) {
        if (isEnoentError(err)) return null;
        throw err;
      }
      if (!st.isFile()) {
        throw new Error(`CAS blob entry is not a regular file: ${sha256}`);
      }
      let buf: Buffer;
      try {
        buf = await readFile(targetPath);
      } catch (err) {
        if (isEnoentError(err)) return null;
        throw err;
      }
      if (verifyOnRead) {
        const actual = sha256Buffer(buf);
        if (actual !== sha256) {
          throw new Error(
            `CAS blob integrity mismatch for ${sha256}: actual ${actual}`,
          );
        }
      }
      return buf;
    },

    async getUtf8(sha256: string): Promise<string | null> {
      const buf = await this.get(sha256);
      return buf === null ? null : buf.toString("utf8");
    },

    async has(sha256: string): Promise<boolean> {
      if (!isValidSha256Hex(sha256)) return false;
      const targetPath = shardPath(rootDir, sha256);
      try {
        return (await lstat(targetPath)).isFile();
      } catch {
        return false;
      }
    },
  };
}

let cachedDefaultStore: CasBlobStore | null = null;
let cachedDefaultDir: string | null = null;

export async function getDefaultServerCasBlobStore(): Promise<CasBlobStore> {
  const envDir = process.env.NOLO_CAS_BLOB_DIR?.trim();
  let resolvedDir: string;
  if (envDir) {
    resolvedDir = resolve(envDir);
  } else {
    const { resolveServerDbPath } = await import("./dbPath");
    resolvedDir = join(dirname(resolve(resolveServerDbPath())), "cas-blobs");
  }
  if (!cachedDefaultStore || cachedDefaultDir !== resolvedDir) {
    cachedDefaultStore = createFileCasBlobStore({ rootDir: resolvedDir });
    cachedDefaultDir = resolvedDir;
  }
  return cachedDefaultStore;
}
