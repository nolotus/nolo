import { buildPageKey } from "./docPageHelpers";
import { buildSkillPageKey } from "./docSkillHelpers";
import {
  hasFlag,
  hasHelpArg,
  readPageRecord,
  requireTokenUser,
  resolveDocKind,
  resolveWriteTargets,
} from "./docCommandShared";
import { readOption } from "./cliEnvHelpers";
import { t } from "./i18n";
import type { DocKind, DocWriteDeps } from "./docCommandShared";

function printDocReadUsage(output: { write(chunk: string): unknown }) {
  output.write(t("docCmd.readUsage"));
}

function printSkillDocReadUsage(output: { write(chunk: string): unknown }) {
  output.write(t("docCmd.skillReadUsage"));
}

const DOC_READ_VALUE_FLAGS = new Set([
  "--id",
  "--key",
  "--server",
  "--server-url",
  "--token",
  "--machine-key",
  "--sync",
  "--kind",
]);

export function readPositionalDocRef(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      return args[i + 1]?.trim() || undefined;
    }
    if (arg.startsWith("-")) {
      if (DOC_READ_VALUE_FLAGS.has(arg)) i += 1;
      continue;
    }
    const trimmed = arg.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

async function runReadCommand(
  args: string[],
  deps: DocWriteDeps,
  options: { defaultKind: DocKind; usage: (output: { write(chunk: string): unknown }) => void }
) {
  if (hasHelpArg(args)) {
    options.usage(process.stdout);
    return 0;
  }

  let explicitId = readOption(args, "--id");
  let explicitKey = readOption(args, "--key");
  if (!explicitId && !explicitKey) {
    const positional = readPositionalDocRef(args);
    if (positional) {
      if (positional.startsWith("page-") || positional.startsWith("skill-")) {
        explicitKey = positional;
      } else {
        explicitId = positional;
      }
    }
  }
  if (!explicitId && !explicitKey) {
    options.usage(process.stderr);
    return 1;
  }

  const docKind = resolveDocKind(args, options.defaultKind);
  const shouldOutputJson = hasFlag(args, "--json");

  const { authToken, userId } = requireTokenUser(args, deps.env, false);
  const targets = resolveWriteTargets(args, deps.env);
  if (!targets.length) {
    throw new Error(t("docCmd.noReadTargetsResolved"));
  }

  const dbKey = explicitKey ?? (docKind === "skill"
    ? buildSkillPageKey(userId, explicitId!)
    : buildPageKey(userId, explicitId!));

  let record: Record<string, unknown> | null = null;
  for (const serverUrl of targets) {
    try {
      record = await readPageRecord({ authToken, dbKey, serverUrl });
      if (record) break;
    } catch {
      // try next target
    }
  }

  if (!record) {
    throw new Error(t("docCmd.docNotFound", dbKey));
  }

  if (shouldOutputJson) {
    process.stdout.write(`${JSON.stringify({ dbKey, record }, null, 2)}\n`);
  } else {
    process.stdout.write(t("docCmd.readDoc", docKind, dbKey));
    process.stdout.write(t("docCmd.titleLine", String(record.title ?? t("docCmd.none"))));
    process.stdout.write(t("docCmd.spaceIdLine", String(record.spaceId ?? t("docCmd.none"))));
  }

  return 0;
}

export async function runDocReadCommand(args: string[], deps: DocWriteDeps) {
  return runReadCommand(args, deps, {
    defaultKind: "page",
    usage: printDocReadUsage,
  });
}

export async function runSkillDocReadCommand(args: string[], deps: DocWriteDeps) {
  return runReadCommand(args, deps, {
    defaultKind: "skill",
    usage: printSkillDocReadUsage,
  });
}
