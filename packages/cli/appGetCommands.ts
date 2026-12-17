import {
  appendCommonAppFields,
  hasFlag,
  hasHelpArg,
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

function printAppGetUsage() {
  process.stdout.write(`Usage:
  nolo app get (--name <name> | --app-id <id> | --app-key <key>)

Options:
  --name <name>          App name
  --app-id <id>          App id
  --app-key <key>        Full app key
  --json                 Print machine-readable JSON
  --server <url>         Server to query
  --token <jwt>          Auth token. Required for reads.
`);
}

export async function runAppGetCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    printAppGetUsage();
    return 0;
  }

  const name = readOption(args, "--name")?.trim() || undefined;
  const appId = (readOption(args, "--app-id") ?? readOption(args, "--app"))?.trim() || undefined;
  const appKey = readOption(args, "--app-key")?.trim() || undefined;

  if (!name && !appId && !appKey) {
    printAppGetUsage();
    process.stderr.write(t("app.errorNameRequired"));
    return 1;
  }

  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const body = pickDefined({ name, appId, appKey });

    const data = await cliApiRequest({ serverUrl, authToken, path: "/api/app/get", body });

    outputResult(data, hasFlag(args, "--json"), () => {
      process.stdout.write(t("app.detailsTitle"));
      const fields: Array<[string, unknown]> = [
        ["name", data.name ?? data.userFriendlyName],
        ["appId", data.appId],
        ["appKey", data.appKey],
        ["framework", data.framework],
        ["visibility", data.visibility],
      ];
      if (data.sourceKind) fields.push(["sourceKind", data.sourceKind]);
      if (data.deploymentState) fields.push(["deploymentState", data.deploymentState]);
      if (data.url) fields.push(["url", data.url]);
      appendCommonAppFields(fields, {
        customUrl: data.customUrl,
        activeCommit: data.activeCommit,
        domains: data.domains,
      });
      if (data.spaceId) fields.push(["spaceId", data.spaceId]);
      if (data.sourceStatus) fields.push(["source", data.sourceStatus]);
      process.stdout.write(formatFields(fields, "  "));
      process.stdout.write("\n");
    });
    return 0;
  } catch (error) {
    printCliError(error);
    return 1;
  }
}