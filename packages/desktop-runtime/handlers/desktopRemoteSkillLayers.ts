// packages/desktop-runtime/handlers/desktopRemoteSkillLayers.ts
//
// Desktop 侧的「绑机远端技能层」装配点（REV-001），与 CLI 的
// `cli/client/remoteSkillLayers.ts` 同构但读的是 desktop 的 env 契约：
//   - server origin: `resolveDesktopAgentRuntimeServerUrl`（NOLO_SERVER / BASE_URL，带默认值）
//   - bearer:        `resolveDesktopAgentRuntimeAuthToken`（含 NOLO_MACHINE_API_KEY）
//
// 判定顺序：**先看有没有 token**。desktop 的 serverUrl 有默认值，因此「无 token」
// 才是「未登录/本地模式」，此时返回 `{}` → 执行器只用本地 Project + Builtin。
// 网络失败由 resolver 内部 catch 成 null（见 agent-runtime/remoteSkillLayerClient），
// 离线不会报错、不会阻断会话。

import {
  buildRemoteSkillLayerResolvers,
  type RemoteSkillLayerResolvers,
} from "agent-runtime/remoteSkillLayerClient";
import { createClientServerPlatformPost } from "ai/tools/clientPlatformTools";
import type { DesktopAgentRuntimeEnv } from "./desktopAgentRuntimeHostFacts";
import {
  resolveDesktopAgentRuntimeAuthToken,
  resolveDesktopAgentRuntimeServerUrl,
} from "./desktopAgentRuntimeToolBuilders";

export function buildDesktopRemoteSkillLayers(args: {
  env: DesktopAgentRuntimeEnv;
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  spaceId?: string | null;
}): RemoteSkillLayerResolvers {
  const authToken = (resolveDesktopAgentRuntimeAuthToken(args.env) ?? "").trim();
  if (!authToken) return {};
  const serverUrl = (resolveDesktopAgentRuntimeServerUrl(args.env) ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!serverUrl) return {};

  const post = createClientServerPlatformPost({
    resolveServerUrl: () => serverUrl,
    resolveAuthToken: () => authToken,
    missingServerUrlMessage: "remote skill layer needs a server URL",
    missingAuthTokenMessage: "remote skill layer needs an auth token",
    fetchImpl: args.fetchImpl,
  });

  return buildRemoteSkillLayerResolvers({
    post,
    spaceId: args.spaceId ?? undefined,
  });
}
