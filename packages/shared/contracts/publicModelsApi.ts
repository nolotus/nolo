// packages/shared/contracts/publicModelsApi.ts
// 通用公开只读模型与定价目录契约（官网价格页、文档站、CLI 查价、外部工具与 Agent 共用）。

import * as v from "valibot";

export const PUBLIC_MODELS_API_PATHS = {
  list: "/api/v1/public/models",
} as const;

export const PublicModelPriceSchema = v.object({
  input: v.optional(v.number()),
  output: v.optional(v.number()),
  inputCacheHit: v.optional(v.number()),
  cachingRead: v.optional(v.number()),
  cachingWrite: v.optional(v.number()),
});

export const PublicModelCatalogEntrySchema = v.object({
  name: v.string(),
  displayName: v.string(),
  provider: v.string(),
  price: v.nullable(PublicModelPriceSchema),
  peakPrice: v.optional(PublicModelPriceSchema),
  offPeakPrice: v.optional(PublicModelPriceSchema),
  hasVision: v.boolean(),
  releasedAtMs: v.optional(v.number()),
  featuredRank: v.optional(v.number()),
  description: v.optional(v.string()),
});

export const PublicModelsCatalogSchema = v.object({
  models: v.array(PublicModelCatalogEntrySchema),
  tiers: v.object({
    advancedFeatureMinBalance: v.number(),
    gptProRequiredRechargeAmount: v.number(),
    recommendedRechargeCredits: v.number(),
  }),
  generatedAt: v.string(),
});

export type PublicModelCatalogEntry = v.InferOutput<typeof PublicModelCatalogEntrySchema>;
export type PublicModelsCatalog = v.InferOutput<typeof PublicModelsCatalogSchema>;
