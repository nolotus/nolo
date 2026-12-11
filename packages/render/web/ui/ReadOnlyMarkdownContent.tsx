import { useRuntimeCurrentServer } from "app/stateViews/runtime";
import "./ReadOnlyMarkdownContent.css";
import React, { useEffect, useMemo, useState } from "react";
import { getRenderableReadOnlyMarkdown } from "core/readOnlyMarkdown";
import PageLoading from "./PageLoading";

const MAX_RENDERED_MARKDOWN_CACHE_ENTRIES = 64;
const renderedMarkdownCache = new Map<string, string>();

const peekCachedRenderedMarkdown = (key: string): string | null =>
  renderedMarkdownCache.get(key) ?? null;

const touchCachedRenderedMarkdown = (key: string): string | null => {
  const hit = renderedMarkdownCache.get(key);
  if (hit === undefined) return null;
  renderedMarkdownCache.delete(key);
  renderedMarkdownCache.set(key, hit);
  return hit;
};

const setCachedRenderedMarkdown = (key: string, html: string): void => {
  if (renderedMarkdownCache.has(key)) {
    renderedMarkdownCache.delete(key);
  } else if (renderedMarkdownCache.size >= MAX_RENDERED_MARKDOWN_CACHE_ENTRIES) {
    const oldestKey = renderedMarkdownCache.keys().next().value;
    if (oldestKey !== undefined) {
      renderedMarkdownCache.delete(oldestKey);
    }
  }
  renderedMarkdownCache.set(key, html);
};

export const resetReadOnlyMarkdownCacheForTests = (): void => {
  renderedMarkdownCache.clear();
};

type Props = {
  markdown?: string | null;
  fallback?: React.ReactNode;
  className?: string;
};

const ReadOnlyMarkdownContent: React.FC<Props> = ({
  markdown,
  fallback = null,
  className = "",
}) => {
  const currentServer = useRuntimeCurrentServer();

  const normalizedMarkdown = getRenderableReadOnlyMarkdown(markdown);
  const canRenderMarkdown = normalizedMarkdown !== null;
  const endpoint = useMemo(() => {
    if (!currentServer) return "/api/render-markdown";
    try {
      return new URL("/api/render-markdown", currentServer).toString();
    } catch {
      return "/api/render-markdown";
    }
  }, [currentServer]);

  const cacheKey = canRenderMarkdown ? `${endpoint}\0${normalizedMarkdown}` : null;
  const cachedHtml = cacheKey ? peekCachedRenderedMarkdown(cacheKey) : null;

  const [fetchedState, setFetchedState] = useState<{
    key: string | null;
    html: string | null;
  }>(() => ({ key: cacheKey, html: cachedHtml }));
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (!canRenderMarkdown || !cacheKey) {
      setFetchedState({ key: null, html: null });
      setIsLoading(false);
      return;
    }

    const hit = touchCachedRenderedMarkdown(cacheKey);
    if (hit !== null) {
      setFetchedState({ key: cacheKey, html: hit });
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    setIsLoading(true);

    void fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ markdown: normalizedMarkdown }),
      ...(controller ? { signal: controller.signal } : {}),
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Render markdown failed: ${response.status}`);
        }
        return response.json() as Promise<{ html?: string }>;
      })
      .then((payload) => {
        if (cancelled) return;
        const nextHtml =
          typeof payload.html === "string" && payload.html.length > 0
            ? payload.html
            : null;
        if (nextHtml !== null) {
          setCachedRenderedMarkdown(cacheKey, nextHtml);
        }
        setFetchedState({ key: cacheKey, html: nextHtml });
      })
      .catch(() => {
        if (cancelled) return;
        setFetchedState({ key: cacheKey, html: null });
      })
      .finally(() => {
        if (cancelled) return;
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [cacheKey, canRenderMarkdown, endpoint, normalizedMarkdown]);

  const html =
    cachedHtml ?? (fetchedState.key === cacheKey ? fetchedState.html : null);

  if (html) {
    return (
      <div className={`ReadOnlyMarkdownContent ${className}`.trim()}>
        <article
          className="ReadOnlyMarkdownContent__body"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    );
  }

  if (isLoading && canRenderMarkdown) {
    return <PageLoading message="正在渲染内容..." fullHeight={false} />;
  }

  return <>{fallback}</>;
};

export default ReadOnlyMarkdownContent;
