import {
  hasFlag,
  hasHelpArg,
  readOption,
  cliApiRequest,
  printCliError,
  resolveCliContext,
  pickDefined,
  outputResult,
  type AppCommandDeps,
} from "./appCommandShared";
import { t } from "./tui/i18n";

function printAppDeleteUsage() {
  process.stdout.write(`Usage:
  nolo app delete (--name <name> | --app-id <id>)

Options:
  --name <name>    App name to delete
  --app-id <id>    App id to delete
  --yes            Skip confirmation prompt
  --json           Print machine-readable JSON
  --server <url>   Server to query
  --token <jwt>    Auth token. Required for writes.
`);
}

function readConfirmationAnswer(): Promise<string> {
  return new Promise<string>((resolve) => {
    let settled = false;
    const finish = (value: string) => {
      if (settled) return;
      settled = true;
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.pause();
      resolve(value.trim().toLowerCase());
    };
    const onData = (chunk: string | Buffer) => finish(chunk.toString());
    const onEnd = () => finish("");
    process.stdin.setEncoding("utf-8");
    process.stdin.once("data", onData);
    process.stdin.once("end", onEnd);
    process.stdin.resume();
  });
}

export async function runAppDeleteCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    printAppDeleteUsage();
    return 0;
  }

  const name = readOption(args, "--name")?.trim() || undefined;
  const appId = (readOption(args, "--app-id") ?? readOption(args, "--app"))?.trim() || undefined;
  const skipConfirm = hasFlag(args, "--yes");
  const shouldOutputJson = hasFlag(args, "--json");

  if (!name && !appId) {
    printAppDeleteUsage();
    process.stderr.write(t("app.errorNameOrAppId"));
    return 1;
  }

  if (!skipConfirm) {
    const target = name ? `name="${name}"` : `appId="${appId}"`;
    process.stdout.write(t("app.deleteConfirm", target));
    const answer = await readConfirmationAnswer();
    if (answer !== "y" && answer !== "yes") {
      process.stdout.write(t("app.deleteCancelled"));
      return 0;
    }
  }

  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const body = pickDefined({ name, appId });
    const data = await cliApiRequest({ serverUrl, authToken, path: "/api/app/delete", body });

    outputResult(data, shouldOutputJson, () => {
      const target = name ? `name="${name}"` : `appId="${appId}"`;
      process.stdout.write(t("app.deleteDone", target));
    });
    return 0;
  } catch (error) {
    printCliError(error);
    return 1;
  }
}