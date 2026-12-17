import { readFileSync } from "node:fs";
import {
  hasFlag,
  hasHelpArg,
  readAppIdOption,
  readOption,
  cliApiRequest,
  printCliError,
  resolveCliContext,
  pickDefined,
  outputResult,
  formatFields,
  type AppCommandDeps,
} from "./appCommandShared";
import { t } from "./tui/i18n";

const VALID_FRAMEWORKS = new Set(["worker", "react-spa", "nolo-react"]);

function printAppDeployUsage() {
  process.stdout.write(`Usage:
  nolo app deploy --name <name> [--code <text> | --code-file <path> | --files <json>]

Options:
  --name <name>           App name (required for new apps)
  --app-id <id>           Update an existing app by id
  --code <text>           Single-file worker source code
  --code-file <path>     Read single-file source from a file
  --files <json>          JSON array of {name, code} for multi-file apps
  --framework <type>      worker | react-spa | nolo-react
  --space-id <id>         Attach app to a space
  --target <mode>         preview | production (default: preview for managed --app-id redeploys without --code/--code-file/--files; production otherwise)
  --deploy-target <t>     Deploy target hint
  --json                  Print machine-readable JSON
  --server <url>          Server to deploy to
  --token <jwt>           Auth token. Required for writes.

Recommended workflow for existing apps:
  1. nolo app deploy --app-id <id> --target preview
  2. Verify the preview URL, then cut over in 0ms:
     nolo app deploy promote --app <id> --deployment <deploymentId>
`);
}

/**
 * 解析 deploy 专用参数，返回构造好的 body 或 error。
 * 纯函数，不含 IO，可被其他命令（如 app deploy --wait）复用。
 */
export function parseDeployArgs(args: string[]): {
  body: Record<string, unknown>;
  error?: string;
} {
  const name = readOption(args, "--name")?.trim() || undefined;
  const appId = readAppIdOption(args);
  const codeFlag = readOption(args, "--code");
  const codeFile = readOption(args, "--code-file")?.trim() || undefined;
  const filesFlag = readOption(args, "--files");
  const framework = readOption(args, "--framework")?.trim() || undefined;
  if (framework && !VALID_FRAMEWORKS.has(framework)) {
    return {
      body: {},
      error: `Invalid --framework "${framework}". Expected "worker", "react-spa", or "nolo-react".`,
    };
  }
  const spaceId = readOption(args, "--space-id")?.trim() || undefined;
  const target = readOption(args, "--target")?.trim() || undefined;
  if (target && target !== "production" && target !== "preview") {
    return { body: {}, error: `Invalid --target "${target}". Expected "production" or "preview".` };
  }
  const deployTarget = readOption(args, "--deploy-target")?.trim() || undefined;

  if (!name && !appId) {
    return { body: {}, error: t("app.deploy.error.nameOrAppIdRequired") };
  }

  let code: string | undefined;
  if (codeFlag) code = codeFlag;
  if (codeFile) {
    try {
      code = readFileSync(codeFile, "utf-8");
    } catch (error) {
      return {
        body: {},
        error: t("app.deploy.error.codeFileUnreadable", (error as Error).message),
      };
    }
  }

  let files: Array<{ name: string; code: string }> | undefined;
  if (filesFlag) {
    try {
      const parsed = JSON.parse(filesFlag);
      if (!Array.isArray(parsed)) {
        return { body: {}, error: t("app.deploy.error.filesMustBeArray") };
      }
      const normalizedFiles: Array<{ name: string; code: string }> = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const entry = parsed[i];
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          return { body: {}, error: `Invalid --files entry at index ${i}: expected { name, code } object.` };
        }
        const record = entry as Record<string, unknown>;
        if (typeof record.name !== "string" || record.name.trim().length === 0) {
          return { body: {}, error: `Invalid --files entry at index ${i}: "name" must be a non-empty string.` };
        }
        if (typeof record.code !== "string") {
          return { body: {}, error: `Invalid --files entry at index ${i}: "code" must be a string.` };
        }
        normalizedFiles.push({ name: record.name.trim(), code: record.code });
      }
      files = normalizedFiles;
    } catch (error) {
      return {
        body: {},
        error: t("app.deploy.error.filesParseFailed", (error as Error).message),
      };
    }
  }

  if (!code && !files && !appId) {
    return { body: {}, error: t("app.deploy.error.codeRequired") };
  }

  const resolvedTarget = target ?? (appId && !code && !files ? "preview" : undefined);
  const body = pickDefined({ name, appId, code, files, framework, spaceId, target: resolvedTarget, deployTarget });
  return { body };
}

export async function runAppDeployCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    printAppDeployUsage();
    return 0;
  }

  const { body, error } = parseDeployArgs(args);
  if (error) {
    printAppDeployUsage();
    process.stderr.write(t("app.errorWithDetail", error));
    return 1;
  }

  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({ serverUrl, authToken, path: "/api/app/deploy", body });

    outputResult(data, hasFlag(args, "--json"), () => {
      process.stdout.write(t("app.deploySucceeded"));
      const fields: Array<[string, unknown]> = [];
      if (data.jobId) fields.push(["jobId", data.jobId]);
      if (data.url) fields.push(["url", data.url]);
      if (data.appId) fields.push(["appId", data.appId]);
      if (data.status) fields.push(["status", data.status]);
      if (fields.length > 0) {
        process.stdout.write(formatFields(fields, "  "));
        process.stdout.write("\n");
      }
    });
    return 0;
  } catch (error) {
    printCliError(error);
    return 1;
  }
}