/**
 * app 命令组的共享层——薄 re-export 与 app 专属原语。
 * 通用工具已提升到 packages/cli/cliApiClient.ts 和 cliOutputHelpers.ts，
 * 供所有 CLI 命令组复用。本文件保留 app 专属的类型、字段格式器和 re-export。
 */
import * as v from "valibot";
import { hasFlag, hasHelpArg } from "./docCommandShared";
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

// 参数解析原语（re-export 方便命令文件统一从一个地方 import）
export { hasFlag, hasHelpArg, readOption };

export const nonEmptyTrimmedString = v.pipe(v.string(), v.trim(), v.minLength(1));

export function encodeAppPathSegment(value: string): string {
  return encodeURIComponent(value.trim());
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