import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { Copy as LuCopy, Download as LuDownload, Trash2 as LuTrash2, Upload as LuUpload } from "lucide-react";
import {
  buildChatGptCompatibleZip,
  buildNoloNativeZip,
  formatMemoriesForExport,
  MEMORY_IMPORT_PROMPTS,
  parseChatArchiveZip,
  parseImportedMemoryText,
  type PortableConversation,
  type PortableMemoryItem,
} from "core/chatPortability";
import {
  CHAT_PORTABILITY_API_PATHS,
  type ImportBatchSummary,
} from "shared/contracts/chatPortabilityApi";
import { useCurrentServer } from "app/settings/storeRuntimeServer";
import { toast } from "app/utils/toast";
import { useToken } from "identity";
import Button from "render/web/ui/Button";
import { TextArea } from "render/web/form/TextArea";
import SettingSection from "./chat-config/SettingSection";

const IMPORT_CHUNK_SIZE = 30;

interface DataPortabilitySectionProps {
  onMemoriesImported?: () => void;
}

function triggerZipDownload(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const DataPortabilitySection: React.FC<DataPortabilitySectionProps> = ({
  onMemoriesImported,
}) => {
  const { t, i18n } = useTranslation();
  const currentServer = useCurrentServer();
  const token = useToken();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const locale: "zh" | "en" = i18n.language?.startsWith("zh") ? "zh" : "en";

  const [pasteText, setPasteText] = useState("");
  const [importingMemories, setImportingMemories] = useState(false);
  const [exportingMemories, setExportingMemories] = useState(false);

  const [importingChats, setImportingChats] = useState(false);
  const [importProgress, setImportProgress] = useState<string>("");
  const [exportingChats, setExportingChats] = useState<"chatgpt" | "nolo" | null>(null);
  const [batches, setBatches] = useState<ImportBatchSummary[]>([]);
  const [deletingBatchId, setDeletingBatchId] = useState<string | null>(null);

  const memoryCandidates = useMemo(
    () => parseImportedMemoryText(pasteText),
    [pasteText],
  );

  const authHeaders = useMemo(
    () => ({
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    }),
    [token],
  );

  const loadBatches = useCallback(async () => {
    if (!currentServer || !token) return;
    try {
      const res = await fetch(`${currentServer}${CHAT_PORTABILITY_API_PATHS.imports}`, {
        method: "GET",
        headers: authHeaders,
      });
      if (!res.ok) return;
      const data = (await res.json()) as { batches?: ImportBatchSummary[] };
      if (Array.isArray(data.batches)) {
        setBatches(data.batches);
      }
    } catch {
      // Non-blocking background load
    }
  }, [authHeaders, currentServer, token]);

  useEffect(() => {
    loadBatches();
  }, [loadBatches]);

  const handleCopyPrompt = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(MEMORY_IMPORT_PROMPTS[locale]);
      toast.success(
        t(
          "settings.portability.promptCopied",
          "迁移提示词已复制，粘贴到 ChatGPT / Claude / Gemini 后将结果贴回下方",
        ),
      );
    } catch {
      toast.error(t("settings.portability.copyFailed", "复制失败，请检查剪贴板权限"));
    }
  }, [locale, t]);

  const handleImportMemories = useCallback(async () => {
    if (!currentServer || !token || memoryCandidates.length === 0) return;
    setImportingMemories(true);
    let saved = 0;
    try {
      for (const item of memoryCandidates) {
        const res = await fetch(`${currentServer}/api/memory/remember`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            content: item.content,
            kind: item.kind,
            source: "user-directive",
            provenance: "stated",
            ...(item.resident ? { resident: true } : {}),
          }),
        });
        if (res.ok) saved += 1;
      }
      if (saved === 0) {
        toast.error(t("settings.portability.memoriesImportFailed", "未能导入任何记忆"));
        return;
      }
      toast.success(
        t("settings.portability.memoriesImported", `已导入 ${saved} 条记忆`),
      );
      setPasteText("");
      onMemoriesImported?.();
    } catch {
      toast.error(t("settings.portability.memoriesImportFailed", "导入记忆失败"));
    } finally {
      setImportingMemories(false);
    }
  }, [authHeaders, currentServer, memoryCandidates, onMemoriesImported, t, token]);

  const fetchAllMemories = useCallback(async (): Promise<PortableMemoryItem[]> => {
    if (!currentServer || !token) return [];
    const items: PortableMemoryItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const res = await fetch(`${currentServer}/api/memory/list`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ limit: 200, ...(cursor ? { cursor } : {}) }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        items?: PortableMemoryItem[];
        nextCursor?: string;
      };
      if (Array.isArray(data.items)) items.push(...data.items);
      if (!data.nextCursor) break;
      cursor = data.nextCursor;
    }
    return items;
  }, [authHeaders, currentServer, token]);

  const handleExportMemoriesForGemini = useCallback(async () => {
    if (!currentServer || !token) return;
    setExportingMemories(true);
    try {
      const items = await fetchAllMemories();
      const text = formatMemoriesForExport(items, { locale });
      if (!text) {
        toast.info(t("settings.portability.noMemoriesToExport", "暂无可导出的记忆"));
        return;
      }
      await navigator.clipboard.writeText(text);
      toast.success(
        t(
          "settings.portability.memoriesCopied",
          "已复制记忆文本，可直接粘贴到 Gemini「添加记忆」中",
        ),
      );
    } catch {
      toast.error(t("settings.portability.memoriesExportFailed", "导出记忆失败"));
    } finally {
      setExportingMemories(false);
    }
  }, [currentServer, fetchAllMemories, locale, t, token]);

  const handleImportZipFile = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || !currentServer || !token) return;

      setImportingChats(true);
      setImportProgress(t("settings.portability.parsingZip", "正在本地解析归档..."));

      let batchId: string | null = null;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const parsed = parseChatArchiveZip(bytes);
        if (parsed.conversations.length === 0 && parsed.memories.length === 0) {
          toast.error(
            parsed.warnings[0]?.message ??
              t("settings.portability.emptyArchive", "未在归档中找到可导入的对话或记忆"),
          );
          return;
        }

        const startRes = await fetch(`${currentServer}${CHAT_PORTABILITY_API_PATHS.import}`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            action: "start",
            source: parsed.source,
            filename: file.name,
            expectedConversations: parsed.conversations.length,
          }),
        });
        if (!startRes.ok) throw new Error(`Start failed: HTTP ${startRes.status}`);
        const startData = (await startRes.json()) as { batch: ImportBatchSummary };
        batchId = startData.batch.batchId;

        let totalImported = 0;
        let totalUpdated = 0;

        for (let i = 0; i < parsed.conversations.length; i += IMPORT_CHUNK_SIZE) {
          const slice = parsed.conversations.slice(i, i + IMPORT_CHUNK_SIZE);
          setImportProgress(
            `${Math.min(i + slice.length, parsed.conversations.length)} / ${parsed.conversations.length}`,
          );
          const chunkRes = await fetch(`${currentServer}${CHAT_PORTABILITY_API_PATHS.import}`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({
              action: "chunk",
              batchId,
              conversations: slice,
            }),
          });
          if (!chunkRes.ok) throw new Error(`Chunk failed: HTTP ${chunkRes.status}`);
          const chunkData = (await chunkRes.json()) as {
            importedCount: number;
            updatedCount: number;
          };
          totalImported += chunkData.importedCount;
          totalUpdated += chunkData.updatedCount;
        }

        const finishRes = await fetch(`${currentServer}${CHAT_PORTABILITY_API_PATHS.import}`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            action: "finish",
            batchId,
            status: "completed",
          }),
        });
        if (!finishRes.ok) throw new Error(`Finish failed: HTTP ${finishRes.status}`);

        let importedMemCount = 0;
        if (parsed.memories.length > 0) {
          for (const mem of parsed.memories) {
            const memRes = await fetch(`${currentServer}/api/memory/remember`, {
              method: "POST",
              headers: authHeaders,
              body: JSON.stringify({
                content: mem.content,
                kind: mem.kind,
                source: "user-directive",
                provenance: "stated",
                ...(mem.resident ? { resident: true } : {}),
              }),
            }).catch(() => null);
            if (memRes?.ok) importedMemCount += 1;
          }
          if (importedMemCount > 0) onMemoriesImported?.();
        }

        toast.success(
          t(
            "settings.portability.importSuccess",
            `导入完成：新增 ${totalImported} 条，更新 ${totalUpdated} 条对话${importedMemCount > 0 ? `，导入 ${importedMemCount} 条记忆` : ""}`,
          ),
        );
        await loadBatches();
      } catch (err) {
        if (batchId) {
          await fetch(`${currentServer}${CHAT_PORTABILITY_API_PATHS.import}`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ action: "finish", batchId, status: "partial" }),
          }).catch(() => {});
          await loadBatches();
        }
        toast.error(
          err instanceof Error
            ? err.message
            : t("settings.portability.importFailed", "导入对话失败"),
        );
      } finally {
        setImportingChats(false);
        setImportProgress("");
      }
    },
    [authHeaders, currentServer, loadBatches, onMemoriesImported, t, token],
  );

  const handleExportChats = useCallback(
    async (format: "chatgpt" | "nolo") => {
      if (!currentServer || !token) return;
      setExportingChats(format);
      try {
        const allConversations: PortableConversation[] = [];
        let cursor: string | undefined;
        let hasMore = true;

        while (hasMore) {
          const res = await fetch(`${currentServer}${CHAT_PORTABILITY_API_PATHS.export}`, {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ format, limit: 50, ...(cursor ? { cursor } : {}) }),
          });
          if (!res.ok) throw new Error(`Export failed: HTTP ${res.status}`);
          const page = (await res.json()) as {
            conversations: PortableConversation[];
            nextCursor?: string;
            hasMore: boolean;
          };
          allConversations.push(...page.conversations);
          cursor = page.nextCursor;
          hasMore = Boolean(page.hasMore && page.nextCursor);
        }

        if (allConversations.length === 0) {
          toast.info(t("settings.portability.noChatsToExport", "暂无可导出的对话"));
          return;
        }

        const dateStamp = new Date().toISOString().slice(0, 10);
        if (format === "chatgpt") {
          const zip = buildChatGptCompatibleZip(allConversations);
          triggerZipDownload(zip, `nolo-chats-gemini-compatible-${dateStamp}.zip`);
        } else {
          const memories = await fetchAllMemories().catch(() => []);
          const zip = buildNoloNativeZip({ conversations: allConversations, memories });
          triggerZipDownload(zip, `nolo-full-backup-${dateStamp}.zip`);
        }

        toast.success(
          t(
            "settings.portability.exportSuccess",
            `已导出 ${allConversations.length} 条对话`,
          ),
        );
      } catch {
        toast.error(t("settings.portability.exportFailed", "导出对话失败"));
      } finally {
        setExportingChats(null);
      }
    },
    [authHeaders, currentServer, fetchAllMemories, t, token],
  );

  const handleDeleteBatch = useCallback(
    async (batchId: string) => {
      if (!currentServer || !token) return;
      if (
        typeof window !== "undefined" &&
        !window.confirm(
          t(
            "settings.portability.confirmDeleteBatch",
            "确定要删除该导入批次以及该批次导入的全部对话吗？此操作不可撤销。",
          ),
        )
      ) {
        return;
      }
      setDeletingBatchId(batchId);
      try {
        const res = await fetch(
          `${currentServer}${CHAT_PORTABILITY_API_PATHS.imports}/${encodeURIComponent(batchId)}`,
          { method: "DELETE", headers: authHeaders },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { deletedDialogs: number };
        toast.success(
          t(
            "settings.portability.batchDeleted",
            `已删除导入批次及 ${data.deletedDialogs} 条对话`,
          ),
        );
        await loadBatches();
      } catch {
        toast.error(t("settings.portability.batchDeleteFailed", "删除批次失败"));
      } finally {
        setDeletingBatchId(null);
      }
    },
    [authHeaders, currentServer, loadBatches, t, token],
  );

  return (
    <SettingSection
      title={t("settings.portability.title", "跨平台导入与导出")}
      description={t(
        "settings.portability.description",
        "支持 ChatGPT、Claude、DeepSeek、Grok、Gemini (Takeout) 与 Nolo 归档（.zip）互导，以及面向 Gemini 的记忆与对话一键导出。",
      )}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip"
            style={{ display: "none" }}
            onChange={handleImportZipFile}
          />
          <Button
            variant="primary"
            size="small"
            icon={<LuUpload size={14} aria-hidden="true" />}
            disabled={importingChats}
            onClick={() => fileInputRef.current?.click()}
          >
            {importingChats
              ? `${t("settings.portability.importing", "导入中")} ${importProgress}`
              : t("settings.portability.importZip", "导入对话 (.zip)")}
          </Button>
          <Button
            variant="secondary"
            size="small"
            icon={<LuDownload size={14} aria-hidden="true" />}
            disabled={exportingChats !== null}
            onClick={() => handleExportChats("chatgpt")}
          >
            {exportingChats === "chatgpt"
              ? t("settings.portability.exporting", "导出中...")
              : t("settings.portability.exportGemini", "导出给 Gemini / ChatGPT (.zip)")}
          </Button>
          <Button
            variant="secondary"
            size="small"
            icon={<LuDownload size={14} aria-hidden="true" />}
            disabled={exportingChats !== null}
            onClick={() => handleExportChats("nolo")}
          >
            {exportingChats === "nolo"
              ? t("settings.portability.exporting", "导出中...")
              : t("settings.portability.exportNolo", "导出 Nolo 完整备份 (.zip)")}
          </Button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <Button
              variant="secondary"
              size="small"
              icon={<LuCopy size={14} aria-hidden="true" />}
              onClick={handleCopyPrompt}
            >
              {t("settings.portability.copyPrompt", "复制记忆迁移提示词")}
            </Button>
            <Button
              variant="secondary"
              size="small"
              icon={<LuCopy size={14} aria-hidden="true" />}
              disabled={exportingMemories}
              onClick={handleExportMemoriesForGemini}
            >
              {t("settings.portability.exportMemory", "复制记忆给 Gemini")}
            </Button>
          </div>
          <TextArea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={4}
            placeholder={t(
              "settings.portability.pasteMemoryPlaceholder",
              "把从 ChatGPT / Claude / Gemini 复制的记忆列表粘贴到这里，系统将自动拆条去重...",
            )}
          />
          {memoryCandidates.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Button
                variant="primary"
                size="small"
                disabled={importingMemories}
                onClick={handleImportMemories}
              >
                {importingMemories
                  ? t("settings.portability.importingMemories", "正在写入记忆...")
                  : t(
                      "settings.portability.confirmImportMemories",
                      `导入 ${memoryCandidates.length} 条记忆`,
                    )}
              </Button>
            </div>
          )}
        </div>

        {batches.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <strong>{t("settings.portability.importHistory", "导入批次记录")}</strong>
            {batches.map((batch) => (
              <div
                key={batch.batchId}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 10px",
                  borderRadius: 6,
                  border: "1px solid var(--border-subtle, rgba(128,128,128,0.2))",
                }}
              >
                <div style={{ fontSize: 12 }}>
                  <span>
                    [{batch.source}] {batch.filename || batch.batchId}
                  </span>
                  <span style={{ opacity: 0.7, marginLeft: 8 }}>
                    +{batch.dialogCount} / ↻{batch.updatedDialogCount} ({batch.status})
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="small"
                  icon={<LuTrash2 size={14} aria-hidden="true" />}
                  disabled={deletingBatchId === batch.batchId}
                  onClick={() => handleDeleteBatch(batch.batchId)}
                  title={t("settings.portability.deleteBatch", "删除该批次导入的全部对话")}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </SettingSection>
  );
};
