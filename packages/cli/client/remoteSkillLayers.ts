// packages/cli/client/remoteSkillLayers.ts
//
// CLI / TUI 侧的「绑机远端技能层」装配点（REV-001）。
//
// 单点回答一个问题：**当前进程有没有可用的服务端身份？** —— 有则返回真实的
// Space / Personal resolver（走 `POST /api/agent/skill-layer`，Bearer 认证），
// 没有（本地模式、未登录、缺 serverUrl/authToken）则返回空对象。
//
// 空对象 = 执行器只读本地 Project + Builtin，这是刻意的静默降级：离线是常态，
// 绝不能因为远端层不可用而让 `loadSkill` 报错或阻断会话。任何网络失败同理——
// resolver 内部 catch 后返回 null（见 `agent-runtime/remoteSkillLayerClient`）。

import { buildRemoteSkillLayerResolvers, type RemoteSkillLayerResolvers } from "../../agent-runtime/remoteSkillLayerClient";
import { createClientServerPlatformPost } from "../../ai/tools/clientPlatformTools";
import type { CliFetchImpl } from "../cliFetch";
import { resolveAuthToken, resolveServerUrl } from "../cliEnvHelpers";

export type CliRemoteSkillLayersArgs = {
  env: Record<string, string | undefined> | undefined;
  fetchImpl: CliFetchImpl;
  /** agent 绑定的 space；给定时服务端只在该 space 内解析 Space 层。 */
  spaceId?: string | null;
  /** 已解析过的 server origin（TUI 用 state.serverUrl）；缺省从 env 解析。 */
  serverUrl?: string | null;
};

const trimOrigin = (value: string | null | undefined): string =>
  (value ?? "").trim().replace(/\/+$/, "");

/**
 * 构造注入给 `buildLoadSkillExecutor({ remoteSkillLayers })` 的远端层。
 * 返回 `{}` 表示「本进程没有远端身份」→ 执行器只用本地层。
 */
export function buildCliRemoteSkillLayers(
  args: CliRemoteSkillLayersArgs,
): RemoteSkillLayerResolvers {
  const env = args.env ?? {};
  const serverUrl = trimOrigin(args.serverUrl) || trimOrigin(resolveServerUrl(env));
  const authToken = (resolveAuthToken(env) ?? "").trim();
  if (!serverUrl || !authToken) return {};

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
