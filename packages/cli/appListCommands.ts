import {
  hasFlag,
  hasHelpArg,
  readOption,
  cliApiRequest,
  printCliError,
  resolveCliContext,
  pickDefined,
  outputResult,
  formatFields,
  formatAppDomainsSummary,
  type AppCommandDeps,
} from "./appCommandShared";
import { t } from "./tui/i18n";

function printAppListUsage() {
  process.stdout.write(`Usage:
  nolo app list [--scope owned|accessible] [--space-id <id>]

Options:
  --scope <type>          owned (default) or accessible
  --space-id <id>         List apps under a space
  --json                  Print machine-readable JSON
  --server <url>          Server to query
  --token <jwt>           Auth token. Required for reads.
`);
}

export async function runAppListCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    printAppListUsage();
    return 0;
  }

  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const body = pickDefined({
      scope: readOption(args, "--scope"),
      spaceId: readOption(args, "--space-id"),
    });

    const data = await cliApiRequest({ serverUrl, authToken, path: "/api/app/list", body });
    const workers = (data.workers as Array<Record<string, unknown>>) ?? [];

    outputResult(data, hasFlag(args, "--json"), () => {
      if (workers.length === 0) {
        process.stdout.write(t("app.noApps"));
        return;
      }
      process.stdout.write(t("app.listTitle", String(workers.length)));
      for (const app of workers) {
        process.stdout.write(`  ${app.userFriendlyName ?? t("app.unnamed")}\n`);
        const fields: Array<[string, unknown]> = [
          ["appId", app.appId],
          ["appKey", app.appKey],
          ["url", app.url],
          ["framework", app.framework],
          ["visibility", app.visibility],
        ];
        if (app.sourceKind) fields.push(["sourceKind", app.sourceKind]);
        if (app.deploymentState) fields.push(["deploymentState", app.deploymentState]);
        if (app.customUrl) fields.push(["customUrl", app.customUrl]);
        if (app.activeCommit) fields.push(["activeCommit", app.activeCommit]);
        const domainsSummary = formatAppDomainsSummary(app.domains);
        if (domainsSummary) fields.push(["domains", domainsSummary]);
        if (app.modifiedOn) fields.push(["modified", app.modifiedOn]);
        process.stdout.write(formatFields(fields, "    "));
        process.stdout.write("\n\n");
      }
    });
    return 0;
  } catch (error) {
    printCliError(error);
    return 1;
  }
}