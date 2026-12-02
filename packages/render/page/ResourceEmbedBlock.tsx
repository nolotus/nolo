import React from "react";
import {
  PAGE_EMBED_MAX_DEPTH,
  PAGE_EMBED_MAX_RESOURCES,
  validatePageEmbedExpansion,
  type PageEmbedResourceRef,
} from "shared/contracts/pageContentContract";
import AppPreviewFrame from "../../app/components/AppPreviewFrame";

export interface ResourceEmbedBlockProps {
  /** Structured PageEmbedResourceRef embedded inside a Slate Page block. */
  embed: PageEmbedResourceRef;
  /** Current ancestor resource keys along the active embed chain (for cycle detection). */
  ancestorResourceIds?: readonly string[];
  /** Current nesting depth (0 = top-level page). */
  depth?: number;
  /** Total embeds already expanded on this page (for resource budget). */
  currentPageEmbedCount?: number;
  /**
   * Authoritative resolution state for THIS specific embed (independently authorized;
   * reading the outer Page NEVER implies read permission on the embedded resource).
   */
  resolution:
    | { status: "loading" }
    | { status: "unavailable"; reason?: string }
    | {
        status: "ready";
        title: string;
        appUrl?: string;
        tableSummary?: { columnCount: number; rowPreview: Array<Record<string, unknown>> };
        attachmentMeta?: { fileName: string; mimeType: string; sizeBytes: number; isActiveContent: boolean };
        pageExcerpt?: string;
      };
}

/**
 * Minimal Composable Resource Embed Renderer (Phase 3B: D1 / D3 / D4).
 *
 * - Reuses `AppPreviewFrame` (strict `sandbox="allow-scripts"`, no `allow-same-origin`)
 *   for embedded Apps.
 * - Enforces Phase 3A's `validatePageEmbedExpansion` (max depth, cycle detection, per-page budget).
 * - Renders an explicit `unavailable` placeholder when deleted, unauthorized, or cyclic —
 *   never silently switches to another resource.
 */
export const ResourceEmbedBlock: React.FC<ResourceEmbedBlockProps> = ({
  embed,
  ancestorResourceIds = [],
  depth = 0,
  currentPageEmbedCount = 0,
  resolution,
}) => {
  const targetKey = `${embed.resourceType}:${embed.resourceId}`;
  const guard = validatePageEmbedExpansion({
    targetKey,
    ancestorKeys: ancestorResourceIds,
    depth,
    maxDepth: PAGE_EMBED_MAX_DEPTH,
    resolvedCount: currentPageEmbedCount,
    maxResources: PAGE_EMBED_MAX_RESOURCES,
  });

  if (!guard.allowed) {
    return (
      <div
        className="ResourceEmbedBlock ResourceEmbedBlock--blocked"
        data-embed-status="blocked"
        data-embed-reason={guard.code}
      >
        <span>Resource embed blocked ({guard.code})</span>
      </div>
    );
  }

  if (resolution.status === "loading") {
    return (
      <div className="ResourceEmbedBlock ResourceEmbedBlock--loading" data-embed-status="loading">
        <span>Loading {embed.resourceType}…</span>
      </div>
    );
  }

  if (resolution.status === "unavailable") {
    return (
      <div className="ResourceEmbedBlock ResourceEmbedBlock--unavailable" data-embed-status="unavailable">
        <span>{resolution.reason ?? `Embedded ${embed.resourceType} is unavailable or unauthorized`}</span>
      </div>
    );
  }

  if (embed.resourceType === "app") {
    return (
      <div className="ResourceEmbedBlock ResourceEmbedBlock--app" data-embed-status="ready">
        <AppPreviewFrame url={resolution.appUrl} title={resolution.title} />
      </div>
    );
  }

  if (embed.resourceType === "table") {
    const preview = resolution.tableSummary?.rowPreview ?? [];
    return (
      <div className="ResourceEmbedBlock ResourceEmbedBlock--table" data-embed-status="ready">
        <div className="ResourceEmbedBlock__header">
          <strong>{resolution.title}</strong>
          <span> · {resolution.tableSummary?.columnCount ?? 0} cols (read-only)</span>
        </div>
        {preview.length > 0 ? (
          <pre className="ResourceEmbedBlock__preview">{JSON.stringify(preview.slice(0, 5), null, 2)}</pre>
        ) : (
          <span>No rows</span>
        )}
      </div>
    );
  }

  if (embed.resourceType === "attachment") {
    const meta = resolution.attachmentMeta;
    return (
      <div className="ResourceEmbedBlock ResourceEmbedBlock--attachment" data-embed-status="ready">
        <strong>{meta?.fileName ?? resolution.title}</strong>
        <span>
          {" "}
          ({meta?.mimeType ?? "application/octet-stream"}, {meta?.sizeBytes ?? 0} B)
        </span>
      </div>
    );
  }

  return (
    <div className="ResourceEmbedBlock ResourceEmbedBlock--page" data-embed-status="ready">
      <strong>{resolution.title}</strong>
      {resolution.pageExcerpt ? <p>{resolution.pageExcerpt}</p> : null}
    </div>
  );
};

export default ResourceEmbedBlock;
