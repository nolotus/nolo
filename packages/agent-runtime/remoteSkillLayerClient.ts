// packages/agent-runtime/remoteSkillLayerClient.ts
//
// 绑机远端层（Space / Personal）解析器的**客户端**半边（REV-001 真实接线）。
//
// `noloWorkspaceTools.node.ts` 的 `buildLoadSkillExecutor` 早已留好注入缝
// `remoteSkillLayers?: { space?, personal? }`，类型与合并语义都在那一处；本模块只负责：
//   1. 用调用方给的已认证 POST 桥（CLI/Desktop 的 server 平台工具桥）打
//      `POST /api/agent/skill-layer`；
//   2. 把服务端返回的 `{ hit }` 严格校验成 `SkillLayerHit`；
//   3. 任何失败（无端点、网络错、非 JSON、形状不符）一律返回 `null` ——
//      resolver 返回 null 时执行器静默跳过该层，绑机继续用 Project + Builtin，
//      离线可用性不受影响（绝不抛错阻断）。
//
// 注意：这里不做权限判定，也不据此授予工具；`recommendedTools` 只是提示（C3）。

import type {
  RemoteSkillLayerResolver,
  RemoteSkillLayers,
  RemoteSkillPreciseResolver,
  SkillLayerHit,
} from "./noloWorkspaceTools.node";

/** 服务端路由真源在 `packages/server/handlers/skillLayerHandler.ts`；此处只是线上契约常量。 */
export const REMOTE_SKILL_LAYER_PATH = "/api/agent/skill-layer";

export type RemoteSkillLayerName = "space" | "personal";

export type RemoteSkillLayerPost = (
  path: string,
  body: object,
) => Promise<string>;

export type RemoteSkillLayerResolvers = RemoteSkillLayers;

const MAX_NAME_LENGTH = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const asTrimmedString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * 校验服务端返回的 `{ hit: ... }`。
 * 形状不符 → null（宁可少一层，也不把半截 metadata 合进模型上下文）。
 */
export function parseRemoteSkillLayerHit(raw: string): SkillLayerHit | null {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const hit = parsed.hit;
  if (!isRecord(hit)) return null;
  const slug = asTrimmedString(hit.slug);
  const body = typeof hit.body === "string" ? hit.body : null;
  if (!slug || !body) return null;
  const spaceId = asTrimmedString(hit.spaceId);
  const bundleHash = asTrimmedString(hit.bundleHash);
  const recommendedTools = Array.isArray(hit.recommendedTools)
    ? hit.recommendedTools.filter(
        (tool): tool is string => typeof tool === "string" && tool.trim().length > 0,
      )
    : [];
  return {
    slug,
    body,
    ...(spaceId ? { spaceId } : {}),
    ...(bundleHash ? { bundleHash } : {}),
    ...(hit.hasExecutableAssets === true ? { hasExecutableAssets: true } : {}),
    ...(recommendedTools.length ? { recommendedTools } : {}),
  };
}

/**
 * 构造 Space / Personal 两个真实 resolver。
 * `post` 由调用方提供（CLI：`createClientServerPlatformPost`；Desktop：同名桥），
 * 因此本模块不需要知道 env / token 的来源，也不做任何网络判断。
 */
export function buildRemoteSkillLayerResolvers(args: {
  post: RemoteSkillLayerPost;
  /** agent 绑定的 space；给定时服务端只在该 space 内解析。 */
  spaceId?: string | null;
  /** 端点路径覆盖（测试/代理前缀用）。 */
  path?: string;
}): RemoteSkillLayerResolvers {
  const path = args.path ?? REMOTE_SKILL_LAYER_PATH;
  const spaceId = asTrimmedString(args.spaceId) ?? undefined;

  const makeResolver =
    (layer: RemoteSkillLayerName): RemoteSkillLayerResolver =>
    async (name: string): Promise<SkillLayerHit | null> => {
      const trimmed = typeof name === "string" ? name.trim() : "";
      if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return null;
      try {
        const raw = await args.post(path, {
          layer,
          name: trimmed,
          ...(spaceId ? { spaceId } : {}),
        });
        return parseRemoteSkillLayerHit(raw);
      } catch {
        // 离线 / 401 / 5xx：静默降级为「这一层不存在」。
        return null;
      }
    };

  /**
   * 精确引用：`source: "personal"` 按 slug、`source: "space"` 按 slug+spaceId 或 dbKey。
   * 与服务端同一个端点（`dbKey` 由 handler 做成员+技能页校验），因此权限语义只有一处真值。
   */
  const resolvePrecise: RemoteSkillPreciseResolver = async (ref) => {
    if (!ref || (ref.source !== "space" && ref.source !== "personal")) return null;
    const slug = asTrimmedString(ref.slug);
    const refSpaceId = asTrimmedString(ref.spaceId);
    const dbKey = asTrimmedString(ref.dbKey);
    if (!slug && !dbKey) return null;
    if (slug && slug.length > MAX_NAME_LENGTH) return null;
    const scopedSpaceId = refSpaceId ?? spaceId;
    try {
      const raw = await args.post(path, {
        layer: ref.source,
        ...(slug ? { name: slug } : {}),
        ...(scopedSpaceId ? { spaceId: scopedSpaceId } : {}),
        ...(dbKey ? { dbKey } : {}),
      });
      return parseRemoteSkillLayerHit(raw);
    } catch {
      return null;
    }
  };

  return { space: makeResolver("space"), personal: makeResolver("personal"), resolvePrecise };
}
