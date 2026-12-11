// packages/shared/contracts/publicDownloadsApi.ts
// 公开只读客户端下载清单契约（官网 /download、/downloads、文档站与外部工具共用）。

import * as v from "valibot";

export const PUBLIC_DOWNLOADS_API_PATHS = {
  manifest: "/api/v1/public/downloads",
} as const;

export const PublicDesktopArtifactSchema = v.object({
  url: v.string(),
  fileName: v.optional(v.string()),
  version: v.optional(v.string()),
  sha256: v.optional(v.string()),
  size: v.optional(v.number()),
});

export const PublicDownloadsPayloadSchema = v.object({
  channel: v.picklist(["alpha", "stable"]),
  desktopVersion: v.nullable(v.string()),
  cliVersion: v.string(),
  cli: v.object({
    npmCommand: v.string(),
    curlCommand: v.string(),
    powershellCommand: v.optional(v.string()),
    npmUrl: v.string(),
    meta: v.string(),
  }),
  connector: v.object({
    url: v.string(),
    meta: v.string(),
  }),
  urls: v.object({
    android: v.string(),
    windows: v.string(),
    linux: v.string(),
    linuxInstaller: v.string(),
    linuxDeb: v.string(),
    linuxRpm: v.string(),
    macos: v.string(),
  }),
  meta: v.object({
    android: v.string(),
    windows: v.string(),
    linux: v.string(),
    linuxInstaller: v.string(),
    linuxDeb: v.string(),
    linuxRpm: v.string(),
    macos: v.string(),
  }),
  artifacts: v.optional(
    v.object({
      windows: v.optional(PublicDesktopArtifactSchema),
      linux: v.optional(PublicDesktopArtifactSchema),
      macos: v.optional(PublicDesktopArtifactSchema),
    }),
  ),
  generatedAt: v.string(),
});

export type PublicDownloadsPayload = v.InferOutput<typeof PublicDownloadsPayloadSchema>;
