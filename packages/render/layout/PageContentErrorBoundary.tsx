import React, { Component, ErrorInfo, ReactNode } from "react";
import { withTranslation, type WithTranslation } from "app-contracts/i18n/react";

interface ErrorBoundaryProps extends WithTranslation {
  children: ReactNode;
  /**
   * 变化时复位错误态（例如路由变了），但**不重挂载子树**——用 key 会造成整棵
   * 路由子树卸载重建，丢失滚动/多选状态并触发重复请求。
   */
  resetKey?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

const CHUNK_RELOAD_STORAGE_KEY = "nolo_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

export function isDynamicChunkLoadError(error: Error | null | undefined): boolean {
  const msg = String(error?.message || error?.name || "");
  return (
    msg.includes("Failed to fetch dynamically imported module") ||
    msg.includes("Importing a module script failed") ||
    msg.includes("error loading dynamically imported module") ||
    msg.includes("ChunkLoadError") ||
    msg.includes("Loading chunk")
  );
}

export function shouldAutoReloadForStaleChunk(
  lastReloadAt: number | null | undefined,
  now: number,
  cooldownMs = CHUNK_RELOAD_COOLDOWN_MS,
): boolean {
  if (
    typeof lastReloadAt !== "number" ||
    !Number.isFinite(lastReloadAt) ||
    lastReloadAt <= 0
  ) {
    return true;
  }
  if (!Number.isFinite(now) || now < lastReloadAt) {
    // Clock stepped backward: never permanently suppress stale-chunk recovery.
    return true;
  }
  return now - lastReloadAt >= cooldownMs;
}

function tryReloadOnceForStaleChunk(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY) || "0");
    const now = Date.now();
    if (!shouldAutoReloadForStaleChunk(last, now)) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

class PageContentErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (
      this.state.hasError &&
      prevProps.resetKey !== this.props.resetKey
    ) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Page content render error:", error, errorInfo);
    if (isDynamicChunkLoadError(error)) {
      tryReloadOnceForStaleChunk();
    }
  }

  handleRefresh = () => {
    window.location.reload();
  };

  render() {
    const { t } = this.props;

    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-error-boundary="page-content"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            height: "100%",
            padding: "var(--space-8)",
            textAlign: "center",
          }}
        >
          <h2
            style={{
              fontSize: "var(--fontSize-xl)",
              fontWeight: 500,
              color: "var(--text)",
              margin: "0 0 var(--space-2) 0",
            }}
          >
            {t("pageContentError.title", "内容加载失败")}
          </h2>
          <p
            style={{
              color: "var(--textSecondary)",
              maxWidth: "360px",
              lineHeight: "var(--leading-relaxed)",
              margin: "0 0 var(--space-6) 0",
            }}
          >
            {t("pageContentError.description", "您可以尝试刷新页面来解决此问题。")}
          </p>
          <button
            type="button"
            onClick={this.handleRefresh}
            style={{
              padding: "var(--space-2) var(--space-4)",
              border: "1px solid var(--borderHover)",
              background: "var(--background)",
              color: "var(--text)",
              borderRadius: "var(--space-2)",
              cursor: "pointer",
              fontSize: "var(--fontSize-base)",
            }}
          >
            {t("pageContentError.refresh", "刷新页面")}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default withTranslation()(PageContentErrorBoundary) as any;
