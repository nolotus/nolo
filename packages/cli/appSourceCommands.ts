import * as v from "valibot";
import { APP_CREATION_SPEC_MARKDOWN } from "core/appCreationSpec";
import {
  assertNoPrototypePollutionKeys,
  cliApiRequest,
  encodeAppPathSegment as enc,
  formatFields,
  hasFlag,
  hasHelpArg,
  nonEmptyTrimmedString as nonEmpty,
  outputResult,
  printCliError,
  resolveCliContext,
  type AppCommandDeps,
} from "./appCommandShared";
import { parseCliInput } from "./cliParseArgs";

const CreateAppSchema = v.object({
  name: nonEmpty,
  spaceId: v.optional(nonEmpty),
  templateId: v.optional(v.picklist(["empty", "worker-html", "nolo-react"])),
  initialFiles: v.optional(v.array(v.object({ path: nonEmpty, content: v.string() }))),
  idempotencyKey: v.optional(nonEmpty),
  externalGitUrl: v.optional(nonEmpty),
  externalGitRef: v.optional(nonEmpty),
  externalGitPinnedCommit: v.optional(nonEmpty),
});

export async function runAppCreateCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      "Usage: nolo app create --name <name> [--template empty|worker-html|nolo-react] [--space <spaceId>] [--files-json <json>] [--git-url <url>] [--git-ref <ref>] [--git-commit <sha>] [--idempotency-key <key>] [--json]\n",
    );
    return 0;
  }
  try {
    const body = parseCliInput(args, CreateAppSchema, {
      name: { flag: "--name", type: "string" },
      spaceId: { flag: "--space", type: "string" },
      templateId: { flag: "--template", type: "string" },
      initialFiles: { flag: "--files-json", type: "json" },
      idempotencyKey: { flag: "--idempotency-key", type: "string" },
      externalGitUrl: { flag: "--git-url", type: "string" },
      externalGitRef: { flag: "--git-ref", type: "string" },
      externalGitPinnedCommit: { flag: "--git-commit", type: "string" },
    });
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({ serverUrl, authToken, path: "/api/apps/create", method: "POST", body });
    outputResult(data, hasFlag(args, "--json"), () => {
      process.stdout.write(
        `${formatFields([
          ["name", body.name],
          ["appId", data.appId],
          ["repositoryId", data.repositoryId],
          ["commit", data.commit],
        ])}\n`,
      );
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

const SourceUpdateSchema = v.object({
  appId: nonEmpty,
  operations: v.pipe(v.array(v.record(v.string(), v.unknown())), v.minLength(1)),
  expectedCommit: v.optional(nonEmpty),
  message: v.optional(nonEmpty),
  idempotencyKey: v.optional(nonEmpty),
});

const SourceReadSchema = v.object({
  appId: nonEmpty,
  commit: v.optional(nonEmpty),
  cursor: v.optional(nonEmpty),
  limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100))),
  path: v.optional(nonEmpty),
  startLine: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  endLine: v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
  query: v.optional(nonEmpty),
});

export async function runAppSourceCommand(
  mode: "list" | "read" | "search" | "update",
  args: string[],
  deps: AppCommandDeps,
): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      mode === "update"
        ? "Usage: nolo app source update --app <appId> --ops <json-array> [--expected-commit <sha>] [--message <msg>] [--idempotency-key <key>] [--json]\n"
        : `Usage: nolo app source ${mode} --app <appId> [--commit <sha>] [--path <p>] [--start-line <n>] [--end-line <n>] [--query <q>] [--cursor <c>] [--limit <n>] [--json]\n`,
    );
    return 0;
  }
  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const jsonFlag = hasFlag(args, "--json");
    if (mode === "update") {
      const { appId, ...body } = parseCliInput(args, SourceUpdateSchema, {
        appId: { flag: "--app", type: "string" },
        operations: { flag: "--ops", type: "json" },
        expectedCommit: { flag: "--expected-commit", type: "string" },
        message: { flag: "--message", type: "string" },
        idempotencyKey: { flag: "--idempotency-key", type: "string" },
      });
      assertNoPrototypePollutionKeys(body.operations, "--ops");
      const data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/source`, method: "POST", body });
      outputResult(data, jsonFlag, () => {
        process.stdout.write(`Updated app ${appId} source -> commit ${String(data.commit ?? "-")}\n`);
      });
      return 0;
    }

    const { appId, ...rest } = parseCliInput(args, SourceReadSchema, {
      appId: { flag: "--app", type: "string" },
      commit: { flag: "--commit", type: "string" },
      cursor: { flag: "--cursor", type: "string" },
      limit: { flag: "--limit", type: "number" },
      path: { flag: "--path", type: "string" },
      startLine: { flag: "--start-line", type: "number" },
      endLine: { flag: "--end-line", type: "number" },
      query: { flag: "--query", type: "string" },
    });
    if (mode === "read" && !rest.path) {
      throw new Error("--path is required for `nolo app source read`");
    }
    if (mode === "search" && !rest.query) {
      throw new Error("--query is required for `nolo app source search`");
    }
    if (rest.startLine !== undefined && rest.endLine !== undefined && rest.startLine > rest.endLine) {
      throw new Error("--start-line must be less than or equal to --end-line");
    }
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: `/api/apps/${enc(appId)}/source/read`,
      method: "POST",
      body: { mode, ...rest },
    });
    outputResult(data, jsonFlag, () => {
      if (mode === "read" && typeof data.content === "string") {
        process.stdout.write(data.content.endsWith("\n") ? data.content : `${data.content}\n`);
      } else if (mode === "list" && Array.isArray(data.files)) {
        for (const f of data.files as any[]) process.stdout.write(`${typeof f === "string" ? f : f.path}\n`);
      } else if (mode === "search" && Array.isArray(data.matches)) {
        for (const m of data.matches as any[]) process.stdout.write(`${m.path}:${m.line ?? "-"}: ${m.preview ?? m.text ?? ""}\n`);
      } else {
        process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      }
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppGuideCommand(args: string[]): Promise<number> {
  if (hasFlag(args, "--json")) {
    process.stdout.write(`${JSON.stringify({ uri: "nolo://guides/app-creation", markdown: APP_CREATION_SPEC_MARKDOWN }, null, 2)}\n`);
  } else {
    process.stdout.write(`${APP_CREATION_SPEC_MARKDOWN}\n`);
  }
  return 0;
}
