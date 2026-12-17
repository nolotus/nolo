import { ulid } from "ulid";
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

function printAppMigrateUsage() {
  process.stdout.write(`Usage:
  nolo app migrate --app-id <id> [--execute] [--expected-revision <rev>] [--idempotency-key <key>]

Options:
  --app-id <id>              App id to migrate
  --execute                  Execute migration (defaults to preview)
  --expected-revision <rev>  Expected source revision from preview
  --idempotency-key <key>    Idempotency key for execute (auto-generated if omitted)
  --json                     Print machine-readable JSON
  --server <url>             Server to target
  --token <jwt>              Auth token. Required.
`);
}

export async function runAppMigrateCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    printAppMigrateUsage();
    return 0;
  }

  const appId = readAppIdOption(args);
  if (!appId) {
    printAppMigrateUsage();
    process.stderr.write(t("app.errorAppIdRequired"));
    return 1;
  }

  const invalidExecuteArg = args.find((arg) => arg.startsWith("--execute="));
  if (invalidExecuteArg) {
    printAppMigrateUsage();
    process.stderr.write(t("app.errorExecuteFlagValue", invalidExecuteArg));
    return 1;
  }

  const execute = hasFlag(args, "--execute");
  const expectedSourceRevision = readOption(args, "--expected-revision")?.trim() || undefined;
  const idempotencyKey = execute ? (readOption(args, "--idempotency-key")?.trim() || ulid()) : undefined;
  const shouldOutputJson = hasFlag(args, "--json");

  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const body = execute
      ? pickDefined({
          appId,
          mode: "execute",
          idempotencyKey,
          expectedSourceRevision,
        })
      : { appId, mode: "preview" };

    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/app/migrate",
      body,
    });

    outputResult(data, shouldOutputJson, () => {
      if (execute) {
        const result = (data.result as Record<string, unknown> | undefined) ?? data;
        process.stdout.write(t("app.migrateDone"));
        const fields: Array<[string, unknown]> = [
          ["appId", result.appId ?? appId],
          ["repositoryId", result.repositoryId],
          ["commit", result.commit],
          ["deploymentId", result.deploymentId],
          ["url", result.url],
          ["expectedSourceRevision", result.expectedSourceRevision],
        ];
        process.stdout.write(formatFields(fields, "  "));
        process.stdout.write("\n");
        return;
      }

      const preview = (data.preview as Record<string, unknown> | undefined) ?? data;
      if (preview.alreadyMigrated) {
        process.stdout.write(t("app.migrateAlreadyMigrated", String(preview.appId ?? appId)));
        return;
      }

      process.stdout.write(t("app.migratePreviewTitle"));
      const domainSummary = preview.domainSummary as { count?: unknown } | undefined;
      const fields: Array<[string, unknown]> = [
        ["appId", preview.appId ?? appId],
        ["sourceKind", preview.sourceKind],
        ["framework", preview.framework],
        ["fileCount", preview.fileCount],
        ["hasGitWorkspace", preview.hasGitWorkspace],
        ["currentCommit", preview.currentCommit],
        ["hasActiveRuntime", preview.hasActiveRuntime],
        ["domains", domainSummary?.count],
        ["requiresRedeploy", preview.requiresRedeploy],
        ["rollbackSupported", preview.rollbackSupported],
        ["expectedSourceRevision", preview.expectedSourceRevision],
      ];
      process.stdout.write(formatFields(fields, "  "));
      process.stdout.write("\n");

      const risks = Array.isArray(preview.risks) ? preview.risks : [];
      if (risks.length > 0) {
        process.stdout.write(t("app.migrateRisksHeader"));
        for (const risk of risks) {
          process.stdout.write(`  - ${String(risk)}\n`);
        }
      }
    });
    return 0;
  } catch (error) {
    printCliError(error);
    return 1;
  }
}
