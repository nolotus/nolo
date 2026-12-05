export type { CliPackageInfo, CliRuntimeContext, CommandEntry } from "./cliCommandTypes";
export {
  createCliRuntimeContext,
  looksLikeDaemonShortcut,
  runResolvedCommand,
} from "./cliCommandDispatch";
import type { CommandEntry } from "./cliCommandTypes";
import { t, cliCommandDescription } from "./tui/i18n";
import { getInternalCommandEntries } from "./internalCommandEntries";
import { getScriptCommandEntries } from "./scriptCommandEntries";

export const COMMANDS: CommandEntry[] = buildRegisteredCommandEntries();

/**
 * The command set rebuilt from its static definition sources.
 *
 * `COMMANDS` is a mutable array shared by the whole process (tests push synthetic
 * probes into it), so any coverage gate reading it observes whatever happened to be
 * in the array at that moment. Rebinding from the definition sources makes such a
 * gate a function of the source code only — load order and runtime mutations cannot
 * change the answer.
 *
 * This is NOT a runtime snapshot equivalent to `COMMANDS`: it re-runs the definition
 * sources, so fields resolved at that moment (e.g. a description computed from the
 * active locale) reflect the current call, and handler references are freshly
 * created. Use it for coverage and prediction checks, not as a substitute registry.
 */
export function buildRegisteredCommandEntries(): CommandEntry[] {
  return [...getInternalCommandEntries(renderHelpText), ...getScriptCommandEntries()];
}

export const GROUP_ORDER = [
  "run",
  "chat",
  "auth",
  "sync",
  "doc",
  "skill-doc",
  "skill",
  "agent",
  "machine",
  "browser",
  "chrome",
  "ci",
  "doctor",
  "dialog",
  "memory",
  "space",
  "table",
  "app",
  "llama",
  "model-runtime",
  "dev",
] as const;

export function renderHelpText() {
  const lines = [
    t("cliHelpTitle"),
    "",
    t("cli.usageLabel"),
    "  nolo",
    "  nolo <command> [subcommand] [...args]",
    "  nolo doctor",
    "  nolo update",
    "",
    t("cliExamplesLabel"),
    "  nolo",
    "  nolo chat",
    "  nolo login",
    "  nolo login --no-browser",
    "  nolo login --token <auth-token>",
    "  nolo whoami",
    "  nolo connect",
    "  nolo connect --server-url https://api.nolo.chat --machine-key sk_machine_xxx",
    "  nolo connect --daemon --server-url https://api.nolo.chat --machine-key sk_machine_xxx",
    "  nolo machine status",
    "  nolo browser install",
    "  nolo browser status",
    "  nolo chrome status  # compatibility alias",
    '  nolo browser upload --tab 1 --selector "#upload" --file ./photo.jpg',
    "  nolo doctor",
    "  nolo doctor runtime",
    "  nolo update",
    '  nolo run "review this repository"  # no Nolo login required; uses local Codex CLI',
    '  nolo doc create --title "Trip Notes" --body "hello" --sync local,us --dry-run',
    '  nolo skill-doc create --title "Agent Query Skill" --description "Inspect recent agent dialogs" --sync local,main,us',
    "  nolo agent list --json",
    "  nolo space list --json",
    "  nolo agent pull agent-pub-01APPBUILDER00000001YAII3I",
  "  nolo agent read agent-pub-01APPBUILDER00000001YAII3I",
  '  nolo agent run frontend-implementer --msg "polish notifications"',
    '  nolo agent run agent-0e95801d90-example --msg "Reply PONG only" --local --ephemeral',
    "  nolo agent ps",
    "  nolo agent status <runId>",
    "  nolo agent logs <runId> --tail 20",
    "  nolo agent stop <runId>",
    "  nolo agent bind-current agent-user-1-agent-1",
    "  nolo agent runtime-doctor agent-user-1-agent-1",
    '  nolo agent smoke-current agent-user-1-agent-1 --msg "ping"',
    '  nolo chat --agent agent-pub-01APPBUILDER00000001YAII3I --msg "你好"',
    "  nolo memory delete --source-dialog 01ABC... --yes --json",
    "  nolo space read 01KKY77TT0DA9NY7TNW3R7255N --content-key page-user-id --brief",
    "  nolo space delete --name-prefix rn_owner_verify_0504 --yes",
    "  nolo table query --table 01ABCXYZ",
    '  nolo table query --table meta-0e95801d90-01KWSK4Q4TESXQ06SW39JN2TTJ --columns \'["title","status","owner","priority","codeStatus"]\' --no-base-fields --output items',
    '  nolo table update-row --table meta-0e95801d90-01KWSK4Q4TESXQ06SW39JN2TTJ --row 01ROWID --changes \'{"status":"已完成"}\'',
    "  nolo llama status",
    "  nolo app list --json",
    '  nolo app get --name my-app',
    '  nolo app deploy --name my-app --code-file ./worker.js',
    "  nolo secret list",
    "  nolo secret run --with amo -- bunx web-ext sign",
  ];

  for (const group of GROUP_ORDER) {
    const commands = COMMANDS.filter((entry) => entry.path[0] === group);
    if (commands.length === 0) continue;
    lines.push("", group);
    for (const entry of commands) {
      lines.push(`  ${entry.path.join(" ")}  ${cliCommandDescription(entry.path.join(" ")) ?? entry.description}`);
    }
  }

  return lines.join("\n");
}

function isHelpOnlyArgs(args: string[]) {
  return args.length === 0 || args.every((arg) => arg === "--help" || arg === "-h");
}

export function renderCommandGroupHelpText(group: string) {
  const commands = COMMANDS.filter((entry) => entry.path[0] === group);
  if (commands.length === 0) return "";
  return [
    t("cli.groupCommandsTitle", group),
    "",
    t("cli.usageLabel"),
    ...commands.map(
      (entry) =>
        `  nolo ${entry.path.join(" ")}  ${cliCommandDescription(entry.path.join(" ")) ?? entry.description}`,
    ),
    "",
  ].join("\n");
}

function createCommandGroupHelpEntry(group: string): CommandEntry {
  return {
    path: [group],
    description: `Show ${group} command help`,
    kind: "internal",
    handler: async () => {
      console.log(renderCommandGroupHelpText(group));
      return 0;
    },
  };
}

export function isCommandGroup(group: string) {
  return COMMANDS.some((entry) => entry.path[0] === group && entry.path.length > 1);
}

export function findUnmatchedCommandArgIndex(args: readonly string[]) {
  let candidates = COMMANDS;
  for (const [index, part] of args.entries()) {
    candidates = candidates.filter((entry) => entry.path[index] === part);
    if (candidates.length === 0) return index;
  }
  return args.length;
}

export function resolveCommand(args: string[]) {
  const sorted = [...COMMANDS].sort((a, b) => b.path.length - a.path.length);
  const command = sorted.find((entry) =>
    entry.path.every((part, index) => args[index] === part)
  );
  if (command) return command;
  const group = args[0];
  if (group && isHelpOnlyArgs(args.slice(1)) && isCommandGroup(group)) {
    return createCommandGroupHelpEntry(group);
  }
  return undefined;
}
