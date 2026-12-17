import React, { useEffect, useRef, useState } from "react";
import { toErrorMessage } from "core/errorMessage";
import { canRenderMermaid } from "./mermaidPreview";

export interface MermaidRunner {
  run: (options: { nodes: HTMLElement[] }) => Promise<unknown>;
}

let mermaidInstancePromise: Promise<MermaidRunner> | null = null;

const getMermaid = async (): Promise<MermaidRunner> => {
  if (!mermaidInstancePromise) {
    mermaidInstancePromise = import("mermaid")
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "loose",
          theme: "default",
        });
        return mermaid;
      })
      .catch((error) => {
        mermaidInstancePromise = null;
        throw error;
      });
  }

  return mermaidInstancePromise;
};

interface MermaidContentProps {
  elementId: string;
  content: string;
  showPreview: boolean;
  isCollapsed: boolean;
  children?: React.ReactNode;
  theme?: any;
  codeBlockPadding?: string;
  onPreviewUnavailable?: () => void;
  loadMermaid?: () => Promise<MermaidRunner>;
}

const sanitizeCssIdent = (raw: string): string =>
  raw.replace(/[^A-Za-z0-9_-]/g, "_");

const MermaidContent = ({
  elementId,
  content,
  showPreview,
  isCollapsed,
  children, // 用于显示原始代码
  theme, // 传递 theme 对象
  codeBlockPadding, // 传递内边距
  onPreviewUnavailable,
  loadMermaid = getMermaid,
}: MermaidContentProps) => {
  const [renderError, setRenderError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const safeId = sanitizeCssIdent(elementId);

  // Reset stale render errors only when diagram input or visibility changes, so
  // streaming updates recover automatically without looping on runtime errors.
  useEffect(() => {
    setRenderError(null);
  }, [content, showPreview, isCollapsed, elementId]);

  // --- Mermaid Rendering Effect ---
  useEffect(() => {
    // 仅在预览模式、非折叠状态且当前无错误时运行
    if (!showPreview || isCollapsed || renderError !== null) {
      return;
    }

    let cancelled = false;

    async function renderDiagram() {
      const renderable = await canRenderMermaid(content);
      if (cancelled) return;

      if (!renderable) {
        setRenderError("Mermaid content is incomplete or invalid.");
        onPreviewUnavailable?.();
        return;
      }

      const mermaidContainer = containerRef.current;
      if (!mermaidContainer) return;

      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        mermaidContainer!.textContent = content;
        mermaidContainer!.removeAttribute("data-processed");
        await mermaid.run({
          nodes: [mermaidContainer],
        });
      } catch (e) {
        if (cancelled) return;
        console.error("Error rendering Mermaid diagram:", e);
        setRenderError(toErrorMessage(e));
        onPreviewUnavailable?.();
      }
    }

    void renderDiagram();

    return () => {
      cancelled = true;
    };
  }, [showPreview, isCollapsed, content, elementId, onPreviewUnavailable, loadMermaid, renderError]);

  // --- Scoped Styles ---
  // Scope rules to this block's unique class so collapsing one diagram never hides
  // other Mermaid diagrams rendered on the same page.
  const mermaidStyles = `
    .mermaid.mermaid-container-${safeId} {
        display: ${isCollapsed ? "none" : "flex"};
        justify-content: center;
        align-items: center;
        padding: ${codeBlockPadding};
        background: ${theme?.mode === "dark" ? theme.background : "#FFFFFF"};
        border-radius: ${theme?.space?.[1] || "4px"};
        min-height: 100px;
        line-height: 1;
        overflow: auto;
    }

    .mermaid.mermaid-container-${safeId} svg {
      max-width: 100%;
      height: auto;
      display: block;
    }

    .code-content.language-mermaid.mermaid-code-${safeId} {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-all;
      font-family: 'Fira Code', 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace;
      font-size: var(--fontSize-base);
      line-height: var(--leading-relaxed);
      color: ${theme?.text || "#1F2937"};
      overflow-x: auto;
      display: ${isCollapsed ? "none" : "block"};
    }
  `;

  return (
    <>
      <style>{mermaidStyles}</style>
      {/* 根据 showPreview 和 isCollapsed 决定渲染内容 */}
      {!isCollapsed && showPreview && !renderError ? (
        // Mermaid 图表容器
        <div
          ref={containerRef}
          id={`mermaid-${elementId}`}
          className={`mermaid mermaid-container-${safeId}`}
          data-processed="false"
        >
          Loading diagram...
        </div>
      ) : (
        // 原始 Mermaid 代码（使用 PrismJS 高亮）
        !isCollapsed && (
          <pre className={`code-content language-mermaid mermaid-code-${safeId}`}>
            <code>{children}</code>
          </pre>
        )
      )}
    </>
  );
};

export default MermaidContent;
