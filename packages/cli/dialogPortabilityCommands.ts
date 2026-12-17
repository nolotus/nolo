import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  buildChatGptCompatibleZip,
  buildNoloNativeZip,
  parseChatArchiveZip,
  type ImportParseResult,
  type PortableConversation,
  type PortableMemoryItem,
} from "core/chatPortability";
import { CHAT_PORTABILITY_API_PATHS } from "shared/contracts/chatPortabilityApi";
import type { AgentCommandDeps } from "./agentCommandSupport";
import { resolveAuthToken, resolveServerUrl } from "./cliEnvHelpers";

const DEFAULT_CHUNK_SIZE = 30;
const MAX_EXPORT_PAGES = 10_000;
const MAX_MEMORY_PAGES = 200;

export interface DialogPortabilityCommandDeps extends Partial<AgentCommandDeps> {
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  readFileBytes?: (filePath: string) => Promise<Uint8Array>;
  writeFileBytes?: (filePath: string, data: Uint8Array) => Promise<void>;
}

const defaultStdout = (line: string) => process.stdout.write(`${line}\n`);
const defaultStderr = (line: string) => process.stderr.write(`${line}\n`);

const IMPORT_USAGE =
  "Usage: nolo dialog import <archive.zip> [--file <archive.zip>] [--server <url>] [--token <token>] [--dry-run] [--json]";
const EXPORT_USAGE =
  "Usage: nolo dialog export [--format chatgpt|gemini|nolo] [--output <file.zip>] [--server <url>] [--token <token>] [--json]";

function buildPortabilityAuthHeaders(token: string) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
}

function requireServerAndToken(
  args: string[],
  env: NodeJS.ProcessEnv,
): { serverUrl: string; token: string } | { error: string } {
  const serverUrl = (resolveServerUrl(args, env) ?? "").replace(/\/+$/, "");
  const token = resolveAuthToken(args, env) ?? "";
  if (!serverUrl) {
    return { error: "Missing server URL. Set NOLO_SERVER or pass --server <url>." };
  }
  if (!token) {
    return { error: "Missing auth token. Set AUTH_TOKEN or pass --token <token>." };
  }
  return { serverUrl, token };
}

async function formatHttpFailure(prefix: string, res: Response): Promise<string> {
  let detail = "";
  try {
    const body = (await res.json()) as Record<string, unknown> | null;
    if (body && typeof body === "object") {
      const errObj =
        body.error && typeof body.error === "object"
          ? (body.error as Record<string, unknown>)
          : null;
      const raw =
        (typeof errObj?.message === "string" && errObj.message) ||
        (typeof body.error === "string" && body.error) ||
        (typeof body.message === "string" && body.message) ||
        "";
      detail = raw.trim().replace(/\s+/g, " ").slice(0, 200);
    }
  } catch {
    // Non-JSON error body; keep status-only format.
  }
  return detail ? `${prefix} (HTTP ${res.status}: ${detail})` : `${prefix} (HTTP ${res.status})`;
}

/**
 * `nolo dialog import <archive.zip> [--server <url>] [--token <token>] [--dry-run] [--json]`
 */
export async function runDialogImportCommand(
  args: string[],
  deps: DialogPortabilityCommandDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchImpl ?? fetch;
  const stdout = deps.stdout ?? defaultStdout;
  const stderr = deps.stderr ?? defaultStderr;
  const readBytes = deps.readFileBytes ?? (async (p: string) => new Uint8Array(await readFile(p)));

  let parsedArgs: ReturnType<typeof parseArgs>;
  try {
    parsedArgs = parseArgs({
      args,
      allowPositionals: true,
      strict: false,
      options: {
        file: { type: "string", short: "f" },
        server: { type: "string" },
        "server-url": { type: "string" },
        token: { type: "string" },
        "dry-run": { type: "boolean" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    stderr(err instanceof Error ? err.message : IMPORT_USAGE);
    return 1;
  }

  if (parsedArgs.values.help) {
    stdout(IMPORT_USAGE);
    return 0;
  }

  const fileOpt = typeof parsedArgs.values.file === "string" ? parsedArgs.values.file : undefined;
  const filePath = fileOpt ?? parsedArgs.positionals[0];
  if (!filePath) {
    stderr(IMPORT_USAGE);
    return 1;
  }

  const dryRun = parsedArgs.values["dry-run"] === true;
  const jsonOutput = parsedArgs.values.json === true;

  let zipBytes: Uint8Array;
  try {
    zipBytes = await readBytes(filePath);
  } catch (err) {
    stderr(`Failed to read "${filePath}": ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let parsed: ImportParseResult;
  try {
    parsed = parseChatArchiveZip(zipBytes);
  } catch (err) {
    stderr(
      `Failed to parse archive "${filePath}": ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }

  if (parsed.conversations.length === 0 && parsed.memories.length === 0) {
    stderr(parsed.warnings[0]?.message ?? "No conversations or memories found in archive.");
    return 1;
  }

  if (dryRun) {
    const summary = {
      dryRun: true,
      source: parsed.source,
      conversations: parsed.conversations.length,
      memories: parsed.memories.length,
      warnings: parsed.warnings.length,
    };
    stdout(
      jsonOutput
        ? JSON.stringify(summary)
        : `Dry run [${parsed.source}]: ${parsed.conversations.length} conversations, ${parsed.memories.length} memories.`,
    );
    return 0;
  }

  const conn = requireServerAndToken(args, env);
  if ("error" in conn) {
    stderr(conn.error);
    return 1;
  }

  const headers = buildPortabilityAuthHeaders(conn.token);

  let batchId: string | null = null;
  let batchFinished = false;
  let imported = 0;
  let updated = 0;
  let messages = 0;
  let memoriesImported = 0;

  try {
    if (parsed.conversations.length > 0) {
      const startRes = await fetchFn(`${conn.serverUrl}${CHAT_PORTABILITY_API_PATHS.import}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          action: "start",
          source: parsed.source,
          filename: path.basename(filePath),
          expectedConversations: parsed.conversations.length,
        }),
      });
      if (!startRes.ok) {
        stderr(await formatHttpFailure("Import start failed", startRes));
        return 1;
      }
      const startData = (await startRes.json()) as { batch?: { batchId?: string } };
      if (!startData?.batch?.batchId) {
        throw new Error("Import start response missing batch.batchId");
      }
      batchId = startData.batch.batchId;

      for (let i = 0; i < parsed.conversations.length; i += DEFAULT_CHUNK_SIZE) {
        const slice = parsed.conversations.slice(i, i + DEFAULT_CHUNK_SIZE);
        const chunkRes = await fetchFn(`${conn.serverUrl}${CHAT_PORTABILITY_API_PATHS.import}`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            action: "chunk",
            batchId,
            conversations: slice,
          }),
        });
        if (!chunkRes.ok) {
          throw new Error(await formatHttpFailure("Chunk upload failed", chunkRes));
        }
        const chunkData = (await chunkRes.json()) as {
          importedCount: number;
          updatedCount: number;
          messageCount: number;
        };
        imported += Number.isFinite(chunkData?.importedCount) ? chunkData.importedCount : 0;
        updated += Number.isFinite(chunkData?.updatedCount) ? chunkData.updatedCount : 0;
        messages += Number.isFinite(chunkData?.messageCount) ? chunkData.messageCount : 0;
      }

      const finishRes = await fetchFn(`${conn.serverUrl}${CHAT_PORTABILITY_API_PATHS.import}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "finish", batchId, status: "completed" }),
      });
      if (!finishRes.ok) {
        throw new Error(await formatHttpFailure("Import finish failed", finishRes));
      }
      batchFinished = true;
    }

    if (parsed.memories.length > 0) {
      for (const mem of parsed.memories) {
        const memRes = await fetchFn(`${conn.serverUrl}/api/memory/remember`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            content: mem.content,
            kind: mem.kind,
            source: "user-directive",
            provenance: "stated",
            ...(mem.resident ? { resident: true } : {}),
          }),
        });
        if (!memRes.ok) {
          throw new Error(await formatHttpFailure("Memory import failed", memRes));
        }
        memoriesImported += 1;
      }
    }

    const result = {
      ...(batchId ? { batchId } : {}),
      source: parsed.source,
      imported,
      updated,
      messages,
      memoriesImported,
    };
    stdout(
      jsonOutput
        ? JSON.stringify(result)
        : `Imported [${parsed.source}]${batchId ? ` batch ${batchId}` : ""}: +${imported} new, ${updated} updated (${messages} messages)${memoriesImported > 0 ? `, ${memoriesImported} memories` : ""}.`,
    );
    return 0;
  } catch (err) {
    if (batchId && !batchFinished) {
      await fetchFn(`${conn.serverUrl}${CHAT_PORTABILITY_API_PATHS.import}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "finish", batchId, status: "partial" }),
      }).catch(() => {});
    }
    stderr(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

/**
 * `nolo dialog export [--format chatgpt|gemini|nolo] [--output <file.zip>] [--json]`
 */
export async function runDialogExportCommand(
  args: string[],
  deps: DialogPortabilityCommandDeps = {},
): Promise<number> {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetchImpl ?? fetch;
  const stdout = deps.stdout ?? defaultStdout;
  const stderr = deps.stderr ?? defaultStderr;
  const writeBytes =
    deps.writeFileBytes ??
    (async (p: string, data: Uint8Array) => {
      await writeFile(p, data);
    });

  let parsedArgs: ReturnType<typeof parseArgs>;
  try {
    parsedArgs = parseArgs({
      args,
      allowPositionals: true,
      strict: false,
      options: {
        format: { type: "string" },
        output: { type: "string", short: "o" },
        server: { type: "string" },
        "server-url": { type: "string" },
        token: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    stderr(err instanceof Error ? err.message : EXPORT_USAGE);
    return 1;
  }

  if (parsedArgs.values.help) {
    stdout(EXPORT_USAGE);
    return 0;
  }

  const rawFormat = (
    typeof parsedArgs.values.format === "string" ? parsedArgs.values.format : "chatgpt"
  ).toLowerCase();
  if (rawFormat !== "chatgpt" && rawFormat !== "gemini" && rawFormat !== "nolo") {
    stderr(`Unsupported --format "${rawFormat}". Expected one of: chatgpt, gemini, nolo.`);
    return 1;
  }

  const format: "chatgpt" | "nolo" = rawFormat === "nolo" ? "nolo" : "chatgpt";
  const dateStamp = new Date().toISOString().slice(0, 10);
  const outOpt = typeof parsedArgs.values.output === "string" ? parsedArgs.values.output : undefined;
  const outPath =
    outOpt ??
    (format === "nolo" ? `nolo-backup-${dateStamp}.zip` : `nolo-gemini-export-${dateStamp}.zip`);
  const jsonOutput = parsedArgs.values.json === true;

  const conn = requireServerAndToken(args, env);
  if ("error" in conn) {
    stderr(conn.error);
    return 1;
  }

  const headers = buildPortabilityAuthHeaders(conn.token);

  try {
    const conversations: PortableConversation[] = [];
    let cursor: string | undefined;
    let hasMore = true;
    const seenCursors = new Set<string>();

    for (let pageIndex = 0; hasMore && pageIndex < MAX_EXPORT_PAGES; pageIndex += 1) {
      const res = await fetchFn(`${conn.serverUrl}${CHAT_PORTABILITY_API_PATHS.export}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ format, limit: 50, ...(cursor ? { cursor } : {}) }),
      });
      if (!res.ok) {
        stderr(await formatHttpFailure("Export failed", res));
        return 1;
      }
      const page = (await res.json()) as {
        conversations: PortableConversation[];
        nextCursor?: string;
        hasMore: boolean;
      };
      if (Array.isArray(page.conversations)) conversations.push(...page.conversations);
      if (!page.hasMore || !page.nextCursor || seenCursors.has(page.nextCursor)) {
        hasMore = false;
      } else {
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
    }
    if (hasMore) {
      stderr(`Export pagination exceeded ${MAX_EXPORT_PAGES} pages; refusing partial export.`);
      return 1;
    }

    const memories: PortableMemoryItem[] = [];
    if (format === "nolo") {
      let memCursor: string | undefined;
      let memHasMore = true;
      const seenMemCursors = new Set<string>();
      for (let i = 0; memHasMore && i < MAX_MEMORY_PAGES; i += 1) {
        const memRes = await fetchFn(`${conn.serverUrl}/api/memory/list`, {
          method: "POST",
          headers,
          body: JSON.stringify({ limit: 200, ...(memCursor ? { cursor: memCursor } : {}) }),
        });
        if (!memRes.ok) {
          stderr(await formatHttpFailure("Memory export failed", memRes));
          return 1;
        }
        const memData = (await memRes.json()) as {
          items?: PortableMemoryItem[];
          nextCursor?: string;
        };
        if (Array.isArray(memData.items)) memories.push(...memData.items);
        if (!memData.nextCursor || seenMemCursors.has(memData.nextCursor)) {
          memHasMore = false;
        } else {
          seenMemCursors.add(memData.nextCursor);
          memCursor = memData.nextCursor;
        }
      }
      if (memHasMore) {
        stderr(
          `Memory export pagination exceeded ${MAX_MEMORY_PAGES} pages; refusing partial export.`,
        );
        return 1;
      }
    }

    const zipBytes =
      format === "nolo"
        ? buildNoloNativeZip({ conversations, memories })
        : buildChatGptCompatibleZip(conversations);

    await writeBytes(outPath, zipBytes);

    const summary = {
      format,
      output: outPath,
      conversations: conversations.length,
      memories: memories.length,
      bytes: zipBytes.byteLength,
    };
    stdout(
      jsonOutput
        ? JSON.stringify(summary)
        : `Exported ${conversations.length} conversations (${format}) to ${outPath} (${zipBytes.byteLength} bytes).`,
    );
    return 0;
  } catch (err) {
    stderr(`Export failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
