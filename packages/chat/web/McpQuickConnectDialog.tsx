import React, { useMemo, useState } from "react";
import { Check as LuCheck, Copy as LuCopy, ExternalLink as LuExternalLink } from "lucide-react";
import { Dialog } from "render/web/ui/modal/Dialog";
import { useTranslation } from "app-contracts/i18n/react";

export interface McpQuickConnectDialogProps {
  isOpen: boolean;
  onClose: () => void;
  serverOrigin?: string | null;
}

export default function McpQuickConnectDialog({
  isOpen,
  onClose,
  serverOrigin,
}: McpQuickConnectDialogProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isZh = (i18n?.language ?? "").toLowerCase().startsWith("zh");
  const [copiedKey, setCopiedKey] = useState<"url" | "json" | null>(null);

  const mcpUrl = useMemo(() => {
    const raw =
      (serverOrigin && /^https?:\/\//.test(serverOrigin) ? serverOrigin : null) ??
      (typeof window !== "undefined" ? window.location.origin : "https://nolo.chat");
    return `${raw.replace(/\/+$/, "")}/mcp`;
  }, [serverOrigin]);

  const mcpJson = useMemo(
    () => `{\n  "mcpServers": {\n    "nolo": {\n      "url": "${mcpUrl}"\n    }\n  }\n}`,
    [mcpUrl],
  );

  const handleCopy = (key: "url" | "json", value: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopiedKey(key);
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      })
      .catch(() => {});
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      size="medium"
      title={t("common:connectMcpTitle", isZh ? "通过 MCP 连接你的外部 AI" : "Connect External AI via MCP")}
    >
      <div className="nolo-mcp-modal">
        <p className="nolo-mcp-modal__desc">
          {isZh
            ? "保留你习惯的 Gemini、Claude 或 Cursor，通过标准 MCP 共享你在 Nolo 沉淀的长期记忆、私有表格与微应用；也可以直接留在 Nolo 内对话使用。"
            : "Connect Gemini, Claude, or Cursor to share your Nolo memory, private tables, and micro-apps—or keep working natively right inside Nolo."}
        </p>

        <div className="nolo-mcp-modal__block">
          <div className="nolo-mcp-modal__bar">
            <span className="nolo-mcp-modal__label">Remote MCP URL (Gemini / Claude)</span>
            <button
              type="button"
              className={`nolo-mcp-modal__copy${copiedKey === "url" ? " is-copied" : ""}`}
              onClick={() => handleCopy("url", mcpUrl)}
            >
              {copiedKey === "url" ? <LuCheck size={13} aria-hidden="true" /> : <LuCopy size={13} aria-hidden="true" />}
              <span>{copiedKey === "url" ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy")}</span>
            </button>
          </div>
          <pre className="nolo-mcp-modal__pre"><code>{mcpUrl}</code></pre>
        </div>

        <div className="nolo-mcp-modal__block">
          <div className="nolo-mcp-modal__bar">
            <span className="nolo-mcp-modal__label">Cursor / IDE (mcp.json)</span>
            <button
              type="button"
              className={`nolo-mcp-modal__copy${copiedKey === "json" ? " is-copied" : ""}`}
              onClick={() => handleCopy("json", mcpJson)}
            >
              {copiedKey === "json" ? <LuCheck size={13} aria-hidden="true" /> : <LuCopy size={13} aria-hidden="true" />}
              <span>{copiedKey === "json" ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy")}</span>
            </button>
          </div>
          <pre className="nolo-mcp-modal__pre"><code>{mcpJson}</code></pre>
        </div>

        <div className="nolo-mcp-modal__links">
          <a href="/guide" target="_blank" rel="noreferrer">
            <span>{isZh ? "查看 30 秒接入指南" : "30-second setup guide"}</span>
            <LuExternalLink size={13} aria-hidden="true" />
          </a>
          <a href="/setting/developer" onClick={onClose}>
            <span>{isZh ? "管理连接与开发者设置" : "Developer settings"}</span>
          </a>
        </div>
      </div>
    </Dialog>
  );
}
