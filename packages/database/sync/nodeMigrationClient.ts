// packages/database/sync/nodeMigrationClient.ts
//
// A2-Thin Phase 3B: Cross-platform open-source tenant migration orchestrator
// (`Server A -> Server B`):
//   1. Paginated export from source (`GET /api/v1/sync/snapshot`)
//   2. Tenant-scoped missing blob diff on target (`POST /api/v1/sync/blobs`)
//   3. Content-verified blob transfer (`GET /api/v1/db/file/content/:id` -> `POST /api/v1/sync/blobs/import`)
//      preserving every live `file-*` record (including duplicate-sha256 files)
//   4. Tombstone-safe LWW KV batch import (`POST /api/v1/sync/snapshot`)

export interface MigrationBlobManifestItem {
  sha256: string;
  fileKey: string;
  fileId?: string;
  size?: number;
  mimeType?: string;
  originalName?: string;
}

export interface MigrationProgress {
  phase: "export" | "blob_diff" | "blob_transfer" | "kv_import" | "done";
  exportedRecords: number;
  totalBlobs: number;
  missingBlobs: number;
  uploadedBlobs: number;
  importedRecords: number;
}

export interface NodeMigrationOptions {
  sourceOrigin: string;
  targetOrigin: string;
  sourceToken: string;
  targetToken: string;
  dryRun?: boolean;
  exportPageLimit?: number;
  importBatchSize?: number;
  blobConcurrency?: number;
  requestTimeoutMs?: number;
  onProgress?: (progress: MigrationProgress) => void;
  fetchImpl?: typeof fetch;
}

export interface NodeMigrationReport {
  dryRun: boolean;
  sourceOrigin: string;
  targetOrigin: string;
  exportedRecords: number;
  importableRecords: number;
  skippedSpecialRecords: number;
  importedRecords: number;
  skippedLwwRecords: number;
  totalBlobs: number;
  missingBlobs: number;
  uploadedBlobs: number;
  failedBlobs: Array<{ sha256: string; fileKey: string; reason: string }>;
}

const MAX_EXPORT_PAGES = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const MAX_REQUEST_TIMEOUT_MS = 2_147_483_647;
const SHA256_RE = /^[a-f0-9]{64}$/;

async function readJsonSafely<T>(res: Response, invalidMessage: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(invalidMessage);
  }
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

function parseStrictNodeOrigin(raw: string, label: string): string {
  const trimmed = String(raw ?? "").trim().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${label}: ${raw}`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
    throw new Error(`${label} must use https: (or http: for localhost): ${raw}`);
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${label} must be a bare origin without path/query/credentials: ${raw}`);
  }
  return url.origin;
}

function clampFiniteInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  const val = typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
  return Math.max(min, Math.min(max, Math.floor(val)));
}

function isLiveRecord(val: Record<string, unknown> | undefined): boolean {
  if (!val) return false;
  if (val.isDeleted === true || val.deleted === true || val._deleted === true) return false;
  if (typeof val.deletedAt === "number" && val.deletedAt > 0) return false;
  if (typeof val.deletedAt === "string" && val.deletedAt.trim().length > 0) return false;
  return true;
}

export async function migrateTenantBetweenNodes(
  options: NodeMigrationOptions,
): Promise<NodeMigrationReport> {
  const sourceOrigin = parseStrictNodeOrigin(options.sourceOrigin, "sourceOrigin");
  const targetOrigin = parseStrictNodeOrigin(options.targetOrigin, "targetOrigin");
  if (sourceOrigin === targetOrigin) {
    throw new Error("sourceOrigin and targetOrigin must be different.");
  }
  if (!options.sourceToken?.trim() || !options.targetToken?.trim()) {
    throw new Error("Both sourceToken and targetToken are required.");
  }

  const doFetch = options.fetchImpl ?? fetch;
  const dryRun = options.dryRun === true;
  const exportPageLimit = clampFiniteInt(options.exportPageLimit, 200, 1, 500);
  const importBatchSize = clampFiniteInt(options.importBatchSize, 200, 1, 200);
  const blobConcurrency = clampFiniteInt(options.blobConcurrency, 4, 1, 8);
  const requestTimeoutMs = clampFiniteInt(
    options.requestTimeoutMs,
    DEFAULT_REQUEST_TIMEOUT_MS,
    1,
    MAX_REQUEST_TIMEOUT_MS,
  );

  const progress: MigrationProgress = {
    phase: "export",
    exportedRecords: 0,
    totalBlobs: 0,
    missingBlobs: 0,
    uploadedBlobs: 0,
    importedRecords: 0,
  };
  const emit = () => options.onProgress?.({ ...progress });

  // 1. Paginated export from source with strict cursor progress validation
  const allRecords: Array<{ key: string; value: Record<string, unknown> }> = [];
  const filesBySha = new Map<string, MigrationBlobManifestItem[]>();
  const seenFileKeys = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  let guardPages = 0;
  let exportCompleted = false;

  const addLiveFileRef = (item: MigrationBlobManifestItem) => {
    const sha = item.sha256.trim().toLowerCase();
    if (!SHA256_RE.test(sha) || seenFileKeys.has(item.fileKey)) return;
    seenFileKeys.add(item.fileKey);
    const list = filesBySha.get(sha) ?? [];
    list.push({ ...item, sha256: sha });
    filesBySha.set(sha, list);
  };

  while (guardPages < MAX_EXPORT_PAGES) {
    guardPages += 1;
    const qs = new URLSearchParams({ limit: String(exportPageLimit) });
    if (cursor) qs.set("cursor", cursor);
    const res = await doFetch(`${sourceOrigin}/api/v1/sync/snapshot?${qs.toString()}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${options.sourceToken}` },
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      throw new Error(`Source export failed with HTTP ${res.status}`);
    }
    const body = await readJsonSafely<{
      ok?: boolean;
      records?: Array<{ key: string; value: Record<string, unknown> }>;
      blobManifest?: MigrationBlobManifestItem[];
      nextCursor?: string | null;
      hasMore?: boolean;
    }>(res, "Invalid export response from source node.");
    if (!body?.ok || !Array.isArray(body.records)) {
      throw new Error("Invalid export response from source node.");
    }
    for (const rec of body.records) {
      allRecords.push(rec);
      // Capture EVERY live file-* record (preserving multiple fileKeys that share one sha256)
      if ((rec.key.startsWith("file-") || rec.value?.type === "file") && isLiveRecord(rec.value)) {
        const sha = typeof rec.value?.sha256 === "string" ? rec.value.sha256 : "";
        if (sha) {
          addLiveFileRef({
            sha256: sha,
            fileKey: rec.key,
            ...(typeof rec.value.id === "string" && rec.value.id ? { fileId: rec.value.id } : {}),
            ...(typeof rec.value.size === "number" ? { size: rec.value.size } : {}),
            ...(typeof rec.value.mimeType === "string" ? { mimeType: rec.value.mimeType } : {}),
            ...(typeof rec.value.originalName === "string" ? { originalName: rec.value.originalName } : {}),
          });
        }
      }
    }
    if (Array.isArray(body.blobManifest)) {
      for (const b of body.blobManifest) {
        if (b?.sha256 && b?.fileKey) addLiveFileRef(b);
      }
    }
    progress.exportedRecords = allRecords.length;
    progress.totalBlobs = filesBySha.size;
    emit();

    if (!body.hasMore) {
      exportCompleted = true;
      break;
    }
    if (!body.nextCursor || typeof body.nextCursor !== "string") {
      throw new Error("Source export reported hasMore=true without a valid nextCursor.");
    }
    if (seenCursors.has(body.nextCursor) || (cursor !== null && body.nextCursor <= cursor)) {
      throw new Error(`Non-advancing export cursor from source node: ${body.nextCursor}`);
    }
    seenCursors.add(body.nextCursor);
    cursor = body.nextCursor;
  }

  if (!exportCompleted) {
    throw new Error(`Source export exceeded maximum page limit (${MAX_EXPORT_PAGES}).`);
  }

  // Separate generic importable KV records from special server-managed records (file-*, usr:*:sp:*)
  const importableRecords = allRecords.filter(
    (r) => !r.key.startsWith("file-") && !r.key.startsWith("usr:") && r.value?.type !== "file",
  );
  const skippedSpecialRecords = allRecords.length - importableRecords.length;

  // 2. Tenant-scoped missing blob check on target
  progress.phase = "blob_diff";
  const uniqueHashes = Array.from(filesBySha.keys());
  const missingSet = new Set<string>();
  for (let i = 0; i < uniqueHashes.length; i += 500) {
    const chunk = uniqueHashes.slice(i, i + 500);
    const res = await doFetch(`${targetOrigin}/api/v1/sync/blobs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.targetToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ hashes: chunk }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      throw new Error(`Target blobs/missing failed with HTTP ${res.status}`);
    }
    const body = await readJsonSafely<{ ok?: boolean; missing?: string[] }>(
      res,
      "Invalid blobs/missing response from target node.",
    );
    if (!body?.ok || !Array.isArray(body.missing)) {
      throw new Error("Invalid blobs/missing response from target node.");
    }
    for (const sha of body.missing) {
      if (typeof sha === "string") {
        const normalized = sha.trim().toLowerCase();
        if (SHA256_RE.test(normalized)) missingSet.add(normalized);
      }
    }
  }
  progress.missingBlobs = missingSet.size;
  emit();

  if (dryRun) {
    progress.phase = "done";
    emit();
    return {
      dryRun: true,
      sourceOrigin,
      targetOrigin,
      exportedRecords: allRecords.length,
      importableRecords: importableRecords.length,
      skippedSpecialRecords,
      importedRecords: 0,
      skippedLwwRecords: 0,
      totalBlobs: uniqueHashes.length,
      missingBlobs: missingSet.size,
      uploadedBlobs: 0,
      failedBlobs: [],
    };
  }

  // 3. Content-verified transfer: download bytes once per missing sha256, materialize every live fileKey sharing it
  progress.phase = "blob_transfer";
  const hashesToTransfer = uniqueHashes.filter((sha) => missingSet.has(sha));
  const failedBlobs: Array<{ sha256: string; fileKey: string; reason: string }> = [];
  let uploadedBlobs = 0;

  for (let i = 0; i < hashesToTransfer.length; i += blobConcurrency) {
    const batch = hashesToTransfer.slice(i, i + blobConcurrency);
    await Promise.all(
      batch.map(async (sha) => {
        const fileRefs = filesBySha.get(sha) ?? [];
        if (fileRefs.length === 0) return;
        const primary = fileRefs[0]!;
        const lookupId = primary.fileId || primary.fileKey;
        let bytes: ArrayBuffer;
        try {
          const dlRes = await doFetch(
            `${sourceOrigin}/api/v1/db/file/content/${encodeURIComponent(lookupId)}`,
            {
              method: "GET",
              headers: { Authorization: `Bearer ${options.sourceToken}` },
              signal: AbortSignal.timeout(requestTimeoutMs),
            },
          );
          if (!dlRes.ok) {
            void dlRes.body?.cancel?.().catch(() => {});
            for (const ref of fileRefs) {
              failedBlobs.push({ sha256: sha, fileKey: ref.fileKey, reason: `source HTTP ${dlRes.status}` });
            }
            return;
          }
          bytes = await dlRes.arrayBuffer();
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          for (const ref of fileRefs) {
            failedBlobs.push({ sha256: sha, fileKey: ref.fileKey, reason });
          }
          return;
        }

        // Materialize every live fileKey referencing this sha256 using the single downloaded payload
        for (const ref of fileRefs) {
          try {
            const upRes = await doFetch(`${targetOrigin}/api/v1/sync/blobs`, {
        method: "PUT",
              headers: {
                Authorization: `Bearer ${options.targetToken}`,
                "Content-Type": ref.mimeType || "application/octet-stream",
                "X-Nolo-File-Key": ref.fileKey,
                "X-Nolo-Expected-Sha256": sha,
                ...(ref.mimeType ? { "X-Nolo-Mime-Type": ref.mimeType } : {}),
                ...(ref.originalName ? { "X-Nolo-File-Name": encodeURIComponent(ref.originalName) } : {}),
              },
              body: bytes,
              signal: AbortSignal.timeout(requestTimeoutMs),
            });
            if (!upRes.ok) {
              void upRes.body?.cancel?.().catch(() => {});
              failedBlobs.push({ sha256: sha, fileKey: ref.fileKey, reason: `target HTTP ${upRes.status}` });
              continue;
            }
            void upRes.body?.cancel?.().catch(() => {});
            uploadedBlobs += 1;
            progress.uploadedBlobs = uploadedBlobs;
            emit();
          } catch (err) {
            failedBlobs.push({
              sha256: sha,
              fileKey: ref.fileKey,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }),
    );
  }

  // 4. Tombstone-safe LWW KV batch import
  progress.phase = "kv_import";
  let importedRecords = 0;
  let skippedLwwRecords = 0;

  for (let i = 0; i < importableRecords.length; i += importBatchSize) {
    const batch = importableRecords.slice(i, i + importBatchSize);
    const res = await doFetch(`${targetOrigin}/api/v1/sync/snapshot`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.targetToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ records: batch }),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!res.ok) {
      void res.body?.cancel?.().catch(() => {});
      throw new Error(`Target KV import failed with HTTP ${res.status}`);
    }
    const body = await readJsonSafely<{ ok?: boolean; importedCount?: number; skippedCount?: number }>(
      res,
      "Invalid KV import response from target node.",
    );
    if (!body?.ok) {
      throw new Error("Invalid KV import response from target node.");
    }
    importedRecords +=
      typeof body.importedCount === "number" && Number.isFinite(body.importedCount) && body.importedCount > 0
        ? Math.trunc(body.importedCount)
        : 0;
    skippedLwwRecords +=
      typeof body.skippedCount === "number" && Number.isFinite(body.skippedCount) && body.skippedCount > 0
        ? Math.trunc(body.skippedCount)
        : 0;
    progress.importedRecords = importedRecords;
    emit();
  }

  progress.phase = "done";
  emit();

  return {
    dryRun: false,
    sourceOrigin,
    targetOrigin,
    exportedRecords: allRecords.length,
    importableRecords: importableRecords.length,
    skippedSpecialRecords,
    importedRecords,
    skippedLwwRecords,
    totalBlobs: uniqueHashes.length,
    missingBlobs: missingSet.size,
    uploadedBlobs,
    failedBlobs,
  };
}
