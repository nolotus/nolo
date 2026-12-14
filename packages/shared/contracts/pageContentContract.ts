/**
 * Shared cross-platform Page content & Phase 3B Embed/Block safety contract.
 *
 * Pure TypeScript + Valibot: zero React, DOM, Node, or platform-origin
 * dependencies so Web, Desktop, Mobile, Server, and App Runtime SDKs can share
 * the exact same schemas and safety guards.
 */
import * as v from "valibot";

const NonEmptyString = v.pipe(v.string(), v.trim(), v.minLength(1));

export const PAGE_CONTENT_MAX_BYTES = 1 * 1024 * 1024; // 1 MiB per write
export const PAGE_EMBED_MAX_DEPTH = 3;
export const PAGE_EMBED_HARD_MAX_DEPTH = 5;
export const PAGE_EMBED_MAX_RESOURCES = 24;
export const PAGE_EMBED_MAX_NODES = 2000;

export const PageKeySchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(6),
  v.check(
    (value) => value.startsWith("page-") && !/[\s\0]/.test(value),
    'Page key must start with "page-" and contain no whitespace or NUL bytes.',
  ),
);
export type PageKey = v.InferOutput<typeof PageKeySchema>;

export const PageAuthorityRefSchema = v.object({
  authorityServer: NonEmptyString,
  authorityEpoch: NonEmptyString,
});
export type PageAuthorityRef = v.InferOutput<typeof PageAuthorityRefSchema>;

export const PageReadFormatSchema = v.picklist(["markdown", "structured"]);
export type PageReadFormat = v.InferOutput<typeof PageReadFormatSchema>;

export const PageReadInputSchema = v.object({
  pageKey: PageKeySchema,
  format: v.optional(PageReadFormatSchema, "markdown"),
  includeMetadata: v.optional(v.boolean(), true),
});
export type PageReadInput = v.InferInput<typeof PageReadInputSchema>;

export const PageReadOutputSchema = v.object({
  pageKey: PageKeySchema,
  id: NonEmptyString,
  title: v.string(),
  spaceId: v.nullable(v.string()),
  format: PageReadFormatSchema,
  markdown: v.optional(v.string()),
  slateData: v.optional(v.array(v.unknown())),
  revision: NonEmptyString,
  created: v.string(),
  updatedAt: v.optional(v.string()),
  authority: v.optional(v.nullable(PageAuthorityRefSchema)),
  isSkillPage: v.boolean(),
  legacyContentOnly: v.boolean(),
});
export type PageReadOutput = v.InferOutput<typeof PageReadOutputSchema>;

export const PageDescribeInputSchema = v.object({
  pageKey: PageKeySchema,
});
export type PageDescribeInput = v.InferInput<typeof PageDescribeInputSchema>;

export const PageDescribeOutputSchema = v.object({
  pageKey: PageKeySchema,
  id: NonEmptyString,
  title: v.string(),
  type: v.string(),
  spaceId: v.nullable(v.string()),
  tags: v.optional(v.array(v.string())),
  revision: NonEmptyString,
  created: v.string(),
  updatedAt: v.optional(v.string()),
  blockCount: v.pipe(v.number(), v.integer(), v.minValue(0)),
  blockTypes: v.array(v.string()),
  hasCustomBlocks: v.boolean(),
  legacyContentOnly: v.boolean(),
  isSkillPage: v.boolean(),
  authority: v.optional(v.nullable(PageAuthorityRefSchema)),
});
export type PageDescribeOutput = v.InferOutput<typeof PageDescribeOutputSchema>;

export const PageWriteModeSchema = v.picklist(["append", "replace"]);
export type PageWriteMode = v.InferOutput<typeof PageWriteModeSchema>;

export const PageWriteInputSchema = v.object({
  pageKey: PageKeySchema,
  mode: PageWriteModeSchema,
  markdown: v.string(),
  expectedRevision: NonEmptyString,
  mutationId: NonEmptyString,
  authorityServer: v.optional(NonEmptyString),
  authorityEpoch: v.optional(NonEmptyString),
});
export type PageWriteInput = v.InferInput<typeof PageWriteInputSchema>;

export const PageWriteOutputSchema = v.object({
  pageKey: PageKeySchema,
  id: NonEmptyString,
  title: v.string(),
  mode: PageWriteModeSchema,
  revision: NonEmptyString,
  mutationId: NonEmptyString,
  authorityServer: NonEmptyString,
  authorityEpoch: NonEmptyString,
  updatedAt: v.string(),
  blockCount: v.pipe(v.number(), v.integer(), v.minValue(0)),
  replayed: v.optional(v.boolean()),
});
export type PageWriteOutput = v.InferOutput<typeof PageWriteOutputSchema>;

// ── Phase 3B Embed / Block Safety Contract ──────────────────────────────────

export const PageEmbedResourceTypeSchema = v.picklist([
  "page",
  "table",
  "attachment",
  "app",
]);
export type PageEmbedResourceType = v.InferOutput<
  typeof PageEmbedResourceTypeSchema
>;

export const PageEmbedDisplayModeSchema = v.picklist([
  "inline",
  "card",
  "embed",
]);
export type PageEmbedDisplayMode = v.InferOutput<
  typeof PageEmbedDisplayModeSchema
>;

export const PageEmbedResourceRefSchema = v.object({
  resourceType: PageEmbedResourceTypeSchema,
  resourceId: NonEmptyString,
  spaceId: v.optional(v.nullable(v.string())),
  displayMode: v.optional(PageEmbedDisplayModeSchema, "embed"),
});
export type PageEmbedResourceRef = v.InferOutput<
  typeof PageEmbedResourceRefSchema
>;

export const PageEmbedBudgetSchema = v.object({
  maxDepth: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(PAGE_EMBED_HARD_MAX_DEPTH),
    ),
    PAGE_EMBED_MAX_DEPTH,
  ),
  maxResources: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(PAGE_EMBED_MAX_RESOURCES),
    ),
    PAGE_EMBED_MAX_RESOURCES,
  ),
  maxNodes: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(PAGE_EMBED_MAX_NODES),
    ),
    PAGE_EMBED_MAX_NODES,
  ),
});
export type PageEmbedBudget = v.InferOutput<typeof PageEmbedBudgetSchema>;

export const PageEmbedResolutionContextSchema = v.object({
  ancestorKeys: v.array(NonEmptyString),
  depth: v.pipe(v.number(), v.integer(), v.minValue(0)),
  resolvedCount: v.pipe(v.number(), v.integer(), v.minValue(0)),
  maxDepth: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(PAGE_EMBED_HARD_MAX_DEPTH),
    ),
    PAGE_EMBED_MAX_DEPTH,
  ),
  maxResources: v.optional(
    v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1),
      v.maxValue(PAGE_EMBED_MAX_RESOURCES),
    ),
    PAGE_EMBED_MAX_RESOURCES,
  ),
});
export type PageEmbedResolutionContext = v.InferOutput<
  typeof PageEmbedResolutionContextSchema
>;

export type PageEmbedGuardErrorCode =
  | "EMBED_CYCLE_DETECTED"
  | "EMBED_MAX_DEPTH_EXCEEDED"
  | "EMBED_RESOURCE_BUDGET_EXCEEDED";

export type PageEmbedExpansionDecision =
  | {
      allowed: true;
      nextDepth: number;
      nextAncestorKeys: string[];
      nextResolvedCount: number;
    }
  | {
      allowed: false;
      code: PageEmbedGuardErrorCode;
      message: string;
    };

/**
 * Validates a single embed expansion step against cycle, max-depth, and
 * resource-budget limits. Pure helper shared by Phase 3B server & UI renderers.
 */
export const validatePageEmbedExpansion = (input: {
  ancestorKeys: readonly string[];
  targetKey: string;
  depth?: number;
  resolvedCount?: number;
  maxDepth?: number;
  maxResources?: number;
}): PageEmbedExpansionDecision => {
  const targetKey = input.targetKey.trim();
  const rawMaxDepth = Number.isFinite(input.maxDepth) ? input.maxDepth! : PAGE_EMBED_MAX_DEPTH;
  const maxDepth = Math.min(Math.max(1, Math.floor(rawMaxDepth)), PAGE_EMBED_HARD_MAX_DEPTH);
  const rawMaxResources = Number.isFinite(input.maxResources)
    ? input.maxResources!
    : PAGE_EMBED_MAX_RESOURCES;
  const maxResources = Math.min(Math.max(1, Math.floor(rawMaxResources)), PAGE_EMBED_MAX_RESOURCES);
  const rawDepth = Number.isFinite(input.depth)
    ? input.depth!
    : Math.max(0, input.ancestorKeys.length - 1);
  const currentDepth = Math.max(0, Math.floor(rawDepth));
  const rawResolvedCount = Number.isFinite(input.resolvedCount) ? input.resolvedCount! : 0;
  const currentResolvedCount = Math.max(0, Math.floor(rawResolvedCount));

  if (input.ancestorKeys.includes(targetKey)) {
    return {
      allowed: false,
      code: "EMBED_CYCLE_DETECTED",
      message: `Embed cycle detected for resource "${targetKey}" (ancestors: ${input.ancestorKeys.join(" -> ")}).`,
    };
  }

  const nextDepth = currentDepth + 1;
  if (nextDepth > maxDepth) {
    return {
      allowed: false,
      code: "EMBED_MAX_DEPTH_EXCEEDED",
      message: `Embed depth ${nextDepth} exceeds maximum allowed depth ${maxDepth}.`,
    };
  }

  const nextResolvedCount = currentResolvedCount + 1;
  if (nextResolvedCount > maxResources) {
    return {
      allowed: false,
      code: "EMBED_RESOURCE_BUDGET_EXCEEDED",
      message: `Embed resource count ${nextResolvedCount} exceeds maximum resource budget ${maxResources}.`,
    };
  }

  return {
    allowed: true,
    nextDepth,
    nextAncestorKeys: [...input.ancestorKeys, targetKey],
    nextResolvedCount,
  };
};

export interface PageEmbedGraphCheckResult {
  ok: boolean;
  cycles: string[][];
  maxDepthExceeded: boolean;
  budgetExceeded: boolean;
  visitedCount: number;
}

/**
 * Traverses an embed reference graph from `rootKey` to detect cycles, depth
 * violations, and resource budget exhaustion before rendering or expanding.
 */
export const detectPageEmbedCycles = (
  rootKey: string,
  edges: ReadonlyMap<string, readonly string[]> | Record<string, readonly string[]>,
  options: { maxDepth?: number; maxResources?: number } = {},
): PageEmbedGraphCheckResult => {
  const rawMaxDepth = Number.isFinite(options.maxDepth) ? options.maxDepth! : PAGE_EMBED_MAX_DEPTH;
  const maxDepth = Math.min(Math.max(1, Math.floor(rawMaxDepth)), PAGE_EMBED_HARD_MAX_DEPTH);
  const rawMaxResources = Number.isFinite(options.maxResources)
    ? options.maxResources!
    : PAGE_EMBED_MAX_RESOURCES;
  const maxResources = Math.min(Math.max(1, Math.floor(rawMaxResources)), PAGE_EMBED_MAX_RESOURCES);

  const getNeighbors = (key: string): readonly string[] => {
    if (edges instanceof Map) return edges.get(key) ?? [];
    return Object.prototype.hasOwnProperty.call(edges, key)
      ? ((edges as Record<string, readonly string[]>)[key] ?? [])
      : [];
  };

  const cycles: string[][] = [];
  let maxDepthExceeded = false;
  let budgetExceeded = false;
  let visitedCount = 0;

  const walk = (nodeKey: string, path: string[], depth: number) => {
    const neighbors = getNeighbors(nodeKey);
    for (const target of neighbors) {
      if (path.includes(target)) {
        cycles.push([...path, target]);
        continue;
      }
      const nextDepth = depth + 1;
      if (nextDepth > maxDepth) {
        maxDepthExceeded = true;
        continue;
      }
      visitedCount += 1;
      if (visitedCount > maxResources) {
        budgetExceeded = true;
        return;
      }
      walk(target, [...path, target], nextDepth);
      if (budgetExceeded) return;
    }
  };

  walk(rootKey, [rootKey], 0);

  return {
    ok: cycles.length === 0 && !maxDepthExceeded && !budgetExceeded,
    cycles,
    maxDepthExceeded,
    budgetExceeded,
    visitedCount,
  };
};
