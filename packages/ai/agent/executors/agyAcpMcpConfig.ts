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

/**
 * 解析 `NOLO_AGY_ACP_MCP_SERVERS`（支持内联 JSON 数组或 JSON 文件路径），并与调用方显式传入的
 * `explicit` 合并去重（按 `name`，显式传入优先）。
 *
 * 合规说明：通过 ACP `session/new` 的标准 `mcpServers` 注入 Nolo 能力，是 Google Antigravity
 * 官方支持的扩展机制；若包含 `http`/`sse` 类型，`agyAcpClient` 会自动附加 `--process-per-session`。
 */
export function resolveAgyAcpMcpServers(
  explicit: AgyAcpMcpServerConfig[] | undefined,
  env: Record<string, string | undefined> | undefined = process.env,
): AgyAcpMcpServerConfig[] {
  const merged = new Map<string, AgyAcpMcpServerConfig>();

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
          if (valid) merged.set(valid.name, valid);
        }
      } catch {
        // 非法 JSON 静默忽略，不阻塞 ACP 会话启动。
      }
    }
  }

  for (const server of explicit ?? []) {
    const valid = parseSingleMcpServer(server);
    if (valid) merged.set(valid.name, valid);
  }

  return [...merged.values()];
}
