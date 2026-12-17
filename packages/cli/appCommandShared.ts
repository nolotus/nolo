/**
 * app 命令组的共享层——薄 re-export 与 app 专属原语。
 * 通用工具已提升到 packages/cli/cliApiClient.ts 和 cliOutputHelpers.ts，
 * 供所有 CLI 命令组复用。本文件保留 app 专属的类型、字段格式器和 re-export。
 */
import * as v from "valibot";
import { hasCliFlag as hasFlag } from "./cliParseArgs";
import { readOption } from "./cliEnvHelpers";

export type AppCommandDeps = { env: NodeJS.ProcessEnv };

// 通用 API 请求 + 错误 + 鉴权上下文
export {
  buildCliClientVersionHeaders,
  cliApiRequest,
  printCliError,
  resolveCliContext,
  CliApiError,
  type CliApiRequestArgs,
} from "./cliApiClient";

// 通用输出工具
export { pickDefined, formatFields, outputResult } from "./cliOutputHelpers";

export function hasHelpArg(args: string[]): boolean {
  return hasFlag(args, "--help") || hasFlag(args, "-h");
}

// 参数解析原语（re-export 方便命令文件统一从一个地方 import）
export { hasFlag, readOption };

export const nonEmptyTrimmedString = v.pipe(v.string(), v.trim(), v.minLength(1));

export function encodeAppPathSegment(value: string): string {
  return encodeURIComponent(value.trim());
}

/** Converged `--app-id` / `--app` flag reader with whitespace trimming. */
export function readAppIdOption(args: string[]): string | undefined {
  return (readOption(args, "--app-id") ?? readOption(args, "--app"))?.trim() || undefined;
}

const PROTOTYPE_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Fail-closed guard rejecting prototype-pollution keys in JSON CLI inputs. */
export function assertNoPrototypePollutionKeys(value: unknown, label: string): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoPrototypePollutionKeys(item, label);
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
      throw new Error(`Invalid ${label}: forbidden key "${key}"`);
    }
    assertNoPrototypePollutionKeys(record[key], label);
  }
}

/** Converged API error-envelope extractor supporting nested `{ error: { code, message, details } }` and flat `{ code, message, error }`. */
export function extractApiErrorInfo(
  payload: unknown,
  status: number,
  fallbackMessage?: string,
): { code: string; message: string; details: Record<string, unknown> | null } {
  const rec =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const errorObj =
    rec.error && typeof rec.error === "object" && !Array.isArray(rec.error)
      ? (rec.error as Record<string, unknown>)
      : null;
  const details =
    errorObj?.details && typeof errorObj.details === "object" && !Array.isArray(errorObj.details)
      ? (errorObj.details as Record<string, unknown>)
      : null;
  const rawCode = errorObj?.code ?? rec.code ?? (typeof rec.error === "string" ? rec.error : undefined);
  const code = typeof rawCode === "string" && rawCode.trim() ? rawCode.trim() : `HTTP_${status}`;
  const rawMessage = errorObj?.message ?? rec.message ?? (typeof rec.error === "string" ? rec.error : undefined);
  const message =
    typeof rawMessage === "string" && rawMessage.trim()
      ? rawMessage.trim()
      : (fallbackMessage ?? code);
  return { code, message, details };
}

export function formatAppDomainsSummary(domains: unknown): string | undefined {
  if (!Array.isArray(domains) || domains.length === 0) return undefined;
  const formatted = domains
    .map((entry) => {
      if (typeof entry === "string" && entry.trim().length > 0) return entry.trim();
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as { hostname?: unknown }).hostname === "string"
      ) {
        const domain = entry as { hostname: string; pendingDns?: boolean };
        return domain.pendingDns
          ? `${domain.hostname} (pending DNS)`
          : domain.hostname;
      }
      return null;
    })
    .filter((item): item is string => Boolean(item));
  return formatted.length > 0 ? formatted.join(", ") : undefined;
}

export function appendCommonAppFields(
  fields: Array<[string, unknown]>,
  app: Record<string, unknown>,
): void {
  if (app.sourceKind) fields.push(["sourceKind", app.sourceKind]);
  if (app.deploymentState) fields.push(["deploymentState", app.deploymentState]);
  if (app.customUrl) fields.push(["customUrl", app.customUrl]);
  if (app.activeCommit) fields.push(["activeCommit", app.activeCommit]);
  const domainsSummary = formatAppDomainsSummary(app.domains);
  if (domainsSummary) fields.push(["domains", domainsSummary]);
}