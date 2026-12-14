import { existsSync, readFileSync } from "node:fs";
import type {
  AgyAcpMcpServerConfig,
  AgyAcpMcpServerEnvVar,
  AgyAcpMcpServerHeader,
} from "./agyAcpClient";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseNameValueList(raw: unknown): Array<{ name: string; value: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list: Array<{ name: string; value: string }> = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const name = asNonEmptyString(rec.name);
    const value = typeof rec.value === "string" ? rec.value : undefined;
    if (name && value !== undefined) list.push({ name, value });
  }
  return list.length > 0 ? list : undefined;
}

function parseSingleMcpServer(raw: unknown): AgyAcpMcpServerConfig | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const name = asNonEmptyString(rec.name);
  if (!name) return null;

  const type = asNonEmptyString(rec.type)?.toLowerCase();
  if (type === "http" || type === "sse") {
    const url = asNonEmptyString(rec.url);
    if (!url) return null;
    const headers = parseNameValueList(rec.headers) as AgyAcpMcpServerHeader[] | undefined;
    return {
      type,
      name,
      url,
      ...(headers ? { headers } : {}),
    };
  }

  const command = asNonEmptyString(rec.command);
  if (!command) return null;
  const args = Array.isArray(rec.args)
    ? rec.args.filter((a): a is string => typeof a === "string")
    : undefined;
  const env = parseNameValueList(rec.env) as AgyAcpMcpServerEnvVar[] | undefined;
  return {
    name,
    command,
    ...(args && args.length > 0 ? { args } : {}),
    ...(env ? { env } : {}),
  };
}

export interface AutoNoloAcpMcpContext {
  /** 当前 Nolo 服务端地址（例如 `https://nolo.chat` 或本地 `http://127.0.0.1:38123`）。 */
  serverUrl?: string;
  /** 用户级鉴权令牌（PAT / Session JWT / Scoped MCP OAuth Token；不含 `nmk_*` 机器密钥）。 */
  authToken?: string;
  /** 显式关闭自动挂载（例如 `textOnly` 纯文本隔离会话）。 */
  enabled?: boolean;
}

export function isAutoNoloAcpMcpEnabled(
  env: Record<string, string | undefined> | undefined = process.env,
): boolean {
  const raw = (env?.NOLO_AGY_ACP_AUTO_MCP ?? "").trim().toLowerCase();
  return !(raw === "0" || raw === "false" || raw === "off" || raw === "no");
}

function normalizeHttpServerOrigin(raw: string | undefined): string | undefined {
  const trimmed = asNonEmptyString(raw)?.replace(/\/+$/, "");
  if (!trimmed) return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  return trimmed;
}

function normalizeUserBearerToken(raw: string | undefined): string | undefined {
  const trimmed = asNonEmptyString(raw);
  if (!trimmed) return undefined;
  const stripped = trimmed.replace(/^Bearer\s+/i, "").trim();
  if (!stripped) return undefined;
  // `/mcp` 的双轨鉴权仅接受用户 PAT/JWT 与 `nolo_mcp_at_*` OAuth 令牌，不接受 `nmk_*` 机器密钥。
  if (/^nmk_/i.test(stripped)) return undefined;
  return stripped;
}

/**
 * 在宿主具备有效 Nolo 服务端地址与用户级鉴权凭证时，自动合成指向 `${serverUrl}/mcp` 的
 * 标准 ACP HTTP MCP Server 配置，使 ACP 内的 Gemini 原生具备 Nolo 表格、记忆、Space 与子代理能力。
 */
export function resolveAutoNoloAcpMcpServer(
  context: AutoNoloAcpMcpContext | undefined,
  env?: Record<string, string | undefined>,
): AgyAcpMcpServerConfig | null {
  if (context?.enabled === false) return null;
  if (!isAutoNoloAcpMcpEnabled(env)) return null;
  // 当调用方未显式传 autoNoloMcp 上下文时，仅在显式传入的 env（不越界读取开发者宿主机全局 process.env）
  // 中同时存在服务端地址与用户令牌时才合成，确保隔离单测不会被宿主机环境变量污染。
  const serverUrl = normalizeHttpServerOrigin(
    context?.serverUrl ??
      env?.NOLO_SERVER_URL ??
      env?.NOLO_SERVER ??
      env?.BASE_URL,
  );
  const token = normalizeUserBearerToken(
    context?.authToken ??
      env?.AUTH_TOKEN ??
      env?.NOLO_AUTH_TOKEN ??
      env?.NOLO_API_KEY,
  );
  if (!serverUrl || !token) return null;
  const mcpUrl = serverUrl.endsWith("/mcp") ? serverUrl : `${serverUrl}/mcp`;
  return {
    type: "http",
    name: "nolo",
    url: mcpUrl,
    headers: [{ name: "Authorization", value: `Bearer ${token}` }],
  };
}

/**
 * 解析 `NOLO_AGY_ACP_MCP_SERVERS`（支持内联 JSON 数组或 JSON 文件路径），合并自动合成的 Nolo `/mcp`
 * 服务与调用方显式传入的 `explicit`（按 `name` 去重，优先级：`explicit` > `NOLO_AGY_ACP_MCP_SERVERS` > `autoNoloMcp`）。
 *
 * 合规说明：通过 ACP `session/new` 的标准 `mcpServers` 注入 Nolo 能力，是 Google Antigravity
 * 与官方 Gemini CLI ACP 支持的标准扩展机制；若包含 `http`/`sse` 类型，`agyAcpClient` 会自动附加 `--process-per-session`。
 */
export function resolveAgyAcpMcpServers(
  explicit: AgyAcpMcpServerConfig[] | undefined,
  env?: Record<string, string | undefined>,
  autoContext?: AutoNoloAcpMcpContext,
): AgyAcpMcpServerConfig[] {
  const merged = new Map<string, AgyAcpMcpServerConfig>();

  const autoServer = resolveAutoNoloAcpMcpServer(autoContext, env);
  if (autoServer) {
    merged.set(autoServer.name, autoServer);
  }

  const rawEnv = (env?.NOLO_AGY_ACP_MCP_SERVERS ?? process.env.NOLO_AGY_ACP_MCP_SERVERS ?? "").trim();
  if (rawEnv) {
    let jsonText = rawEnv;
    if (!rawEnv.startsWith("[") && !rawEnv.startsWith("{") && existsSync(rawEnv)) {
      try {
        jsonText = readFileSync(rawEnv, "utf8");
      } catch {
        jsonText = "";
      }
    }
    if (jsonText) {
      try {
        const parsed: unknown = JSON.parse(jsonText);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(asRecord(parsed)?.mcpServers)
            ? (asRecord(parsed)?.mcpServers as unknown[])
            : [];
        for (const item of list) {
          const valid = parseSingleMcpServer(item);
          if (valid) {
            // 若用户手动配置了 `bun_nolo` 别名，移除自动合成的 `nolo` 避免重复挂载同一 `/mcp`。
            if (valid.name === "bun_nolo" && autoServer) merged.delete("nolo");
            merged.set(valid.name, valid);
          }
        }
      } catch {
        // 非法 JSON 静默忽略，不阻塞 ACP 会话启动。
      }
    }
  }

  for (const server of explicit ?? []) {
    const valid = parseSingleMcpServer(server);
    if (valid) {
      if (valid.name === "bun_nolo" && autoServer) merged.delete("nolo");
      merged.set(valid.name, valid);
    }
  }

  return [...merged.values()];
}
