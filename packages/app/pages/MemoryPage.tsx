import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import React from "react";
import { Brain as LuBrain, Plug as LuPlug } from "lucide-react";
import { useTranslation } from "app/i18n/react";
import MemoryConfig from "app/settings/web/MemoryConfig";
import "./MemoryPage.css";

const MemoryPage: React.FC = () => {
  useRouteStylesheet("workspace-pages.css");
  const { t, i18n } = useTranslation();
  const isZh = (i18n?.language ?? "").toLowerCase().startsWith("zh");

  const handleOpenMcp = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("nolo:open-mcp-connect"));
    }
  };

  return (
    <main className="nolo-memory-page" data-testid="standalone-memory-page">
      <div className="nolo-memory-page__inner">
        <header className="nolo-memory-page__topbar">
          <div className="nolo-memory-page__title-group">
            <LuBrain size={18} className="nolo-memory-page__icon" aria-hidden="true" />
            <h1 className="nolo-memory-page__title">
              {t("memoryPage.title", isZh ? "长期记忆" : "Memory")}
            </h1>
            <span className="nolo-memory-page__pill">MCP</span>
          </div>
          <button
            type="button"
            className="nolo-memory-page__mcp-btn"
            onClick={handleOpenMcp}
          >
            <LuPlug size={14} aria-hidden="true" />
            <span>{isZh ? "接入外部 AI" : "Connect MCP"}</span>
          </button>
        </header>

        <div className="nolo-memory-page__content">
          <MemoryConfig />
        </div>
      </div>
    </main>
  );
};

export default MemoryPage;
