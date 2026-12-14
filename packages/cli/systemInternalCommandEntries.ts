import { t } from "./i18n";
import {
  createArgsCommand,
  createContextCommand,
  createDaemonShortcutCommand,
  createEntrypointEnvCommand,
  createEnvCommand,
} from "./cliCommandFactories";
import type { CommandEntry } from "./cliCommandTypes";

export function getSystemInternalCommandEntries(renderHelpText: () => string): CommandEntry[] {
  return [
    ...Object.entries({
      list: "List cloud automations",
      get: "Get one cloud automation and revision",
      create: "Create a cloud automation (cron, once, or email)",
      update: "Update a cloud automation by revision",
      preflight: "Inspect static capabilities for a cloud automation",
      "run-now": "Trigger one manual run of a cloud automation",
      runs: "List execution history for a cloud automation",
    }).map(([action, description]) =>
      createContextCommand(["automation", action], description, async (args, ctx) => {
        const { runCloudAutomationCommand } = await import("./automation/cloudAutomationCommands");
        return runCloudAutomationCommand(action as any, args, ctx.env);
      }),
    ),
    ...Object.entries({ list: "List local automations", add: "Add a local automation",
      pause: "Pause a local automation", resume: "Resume a local automation",
      remove: "Remove a local automation after confirmation", "run-now": "Run one local automation immediately",
      tick: "Scan for due local automations once" })
      .map(([action, description]) => createContextCommand(["automation", "local", action], description, async (args, ctx) => {
        const { runLocalAutomationCommand } = await import("./automation/localAutomationCommands");
        return runLocalAutomationCommand(action, args, ctx.env, { scriptDir: ctx.scriptDir });
      })),
    ...Object.entries({ list: "List local MCP connections", add: "Install a local stdio MCP connection",
      enable: "Enable a local MCP connection", disable: "Disable a local MCP connection",
      remove: "Remove a local MCP connection after confirmation", test: "Discover tools from a local MCP connection without calling them" })
      .map(([action, description]) => createContextCommand(["mcp", "local", action], description, async (args, ctx) => {
        const { runMcpLocalManageCommand } = await import("./mcp/mcpLocalManageCommands");
        return runMcpLocalManageCommand(action, args, ctx.env);
      })),
    ...Object.entries({
      devices: "List signed-in devices and storage roles",
      revoke: "Remotely revoke a device and request local cache wipe",
      "wal-status": "Inspect R2 WAL shipper & replay status",
      "wal-replay": "Replay R2 WAL (user, space, or dialog-messages) onto this node",
      migrate: "Migrate account snapshot & deduplicated blobs to another Nolo node",
    }).map(([action, description]) =>
      createContextCommand(["sync", action], description, async (args, ctx) => {
        const { runSyncCommand } = await import("./syncCommands");
        return runSyncCommand(action as any, args, ctx.env);
      }),
    ),
    createContextCommand(["mcp", "local", "authorize"], "Authorize a local HTTP MCP connection (explicit registration only)", async (args, ctx) => {
      const { runMcpLocalAuthorizeCommand } = await import("./mcp/mcpLocalAuthorizeCommand");
      return runMcpLocalAuthorizeCommand(args, ctx.env);
    }),
    createContextCommand(["dialog", "usage"], "Show dialog tokens, recorded duration and speed by basis", async (args, ctx) => {
      const { runDialogUsageCommand } = await import("./dialogUsageCommand");
      return runDialogUsageCommand(args, { env: ctx.env });
    }),
    createContextCommand(["usage"], "Summarize local token usage by day/provider/model/agent (reads DayStats via LevelDB iterator)", async (args, ctx) => {
      const { runUsageCommand } = await import("./usageCommand");
      return runUsageCommand(args, { env: ctx.env });
    }),
    createContextCommand(["auth", "cooldown"], "List / clear credential availability cooldowns", async (_args, ctx) => {
      const { runAuthCooldownCommand } = await import("./cooldownCommands");
      return runAuthCooldownCommand(_args, ctx.env);
    }),
    createArgsCommand(["auth", "cloudflare"], "Authorize Cloudflare OAuth", async (args) => {
      const { runAuthCloudflareCommand } = await import("./oauth/authCommand");
      return runAuthCloudflareCommand(args);
    }),
    createArgsCommand(["auth", "chatgpt"], "Authorize ChatGPT / OpenAI Codex OAuth", async (args) => {
      const { runAuthChatgptCommand } = await import("./oauth/authCommand");
      return runAuthChatgptCommand(args);
    }),
    createArgsCommand(["auth", "xai"], "Authorize xAI Grok OAuth (SuperGrok subscription)", async (args) => {
      const { runAuthXaiCommand } = await import("./oauth/authCommand");
      return runAuthXaiCommand(args);
    }),
    createArgsCommand(["auth", "cursor"], "Authorize Cursor Pro OAuth", async (args) => {
      const { runAuthCursorCommand } = await import("./oauth/authCommand");
      return runAuthCursorCommand(args);
    }),
    createArgsCommand(["auth", "devin"], "Authorize Devin OAuth (Free SWE-2)", async (args) => {
      const { runAuthDevinCommand } = await import("./oauth/authCommand");
      return runAuthDevinCommand(args);
    }),
    createArgsCommand(["login"], "Log in to Nolo", async (args) => {
      const { runLoginCommand } = await import("./authCommands");
      return runLoginCommand(args);
    }),
    createContextCommand(["logout"], "Log out of Nolo", async (args, ctx) => {
      const { runLogoutCommand } = await import("./authCommands");
      return runLogoutCommand({ args, env: ctx.env });
    }),
    createContextCommand(["whoami"], "Show the current login state", async (args, ctx) => {
      const { runWhoamiCommand } = await import("./authCommands");
      return runWhoamiCommand({ args, env: ctx.env });
    }),
    createEntrypointEnvCommand(["connect"], "Hold a connector websocket for this machine", async (args, deps) => {
      const { runMachineConnectCommand } = await import("./machineCommands");
      const { withLocalAutomationShutdown } = await import("./automation/localAutomationRuntime");
      return withLocalAutomationShutdown(signal => runMachineConnectCommand(args, { ...deps, signal }));
    }),
    createDaemonShortcutCommand(["daemon"], "Run the connector daemon shortcut", async (args, deps) => {
      const { runMachineConnectCommand } = await import("./machineCommands");
      const { withLocalAutomationShutdown } = await import("./automation/localAutomationRuntime");
      return withLocalAutomationShutdown(signal => runMachineConnectCommand(args, { ...deps, signal }));
    }),
    createEnvCommand(["machine", "status"], "List machines registered to the current profile", async (args, deps) => {
      const { runMachineStatusCommand } = await import("./machineCommands");
      return runMachineStatusCommand(args, deps);
    }),
    createEnvCommand(["doctor", "runtime"], "Diagnose local-first agent runtime selection", async (args, deps) => {
      const { runDoctorRuntimeCommand } = await import("./runtimeDoctorCommands");
      return runDoctorRuntimeCommand(args, deps);
    }),
    createContextCommand(["doctor"], "Show CLI doctor information", async (args, ctx) => {
      const subcommand = args[0];
      if (subcommand && !subcommand.startsWith("-")) {
        console.error(t("cliUnknownCommand", `doctor ${subcommand}`));
        // `doctor --help` prints diagnostics; the root help lists `doctor runtime`.
        console.error(t("cliCommandHelpHint", "--help"));
        return 1;
      }
      const { buildCliDoctorText, getCliInstallChannel, resolveSelfUpdateServerUrl } = await import("./updateCommands");
      const { isStandaloneBundleInstall } = await import("./cliEnvHelpers");
      const serverUrl = resolveSelfUpdateServerUrl(ctx.env);
      console.log(
        buildCliDoctorText({
          packageName: ctx.packageInfo.name,
          version: ctx.packageInfo.version,
          entrypoint: ctx.entrypointPath,
          serverUrl,
          profileName: ctx.env.NOLO_PROFILE || "local",
          installKind: isStandaloneBundleInstall() ? "standalone-bundle" : "npm-global",
          updateChannel: getCliInstallChannel(serverUrl),
          connectorWorkdir: ctx.env.NOLO_CONNECTOR_WORKDIR,
        })
      );
      return 0;
    }),
    createContextCommand(["update"], t("updateDescription"), async (args, ctx) => {
      const { resolveSelfUpdateServerUrl, runSelfUpdate, buildCliVersionText, getCliInstallChannel } = await import("./updateCommands");
      // Only a bare `nolo update` installs. Everything else is read-only:
      // `status` reports, help flags and unknown args print usage. Before this
      // guard `nolo update --help` (and any stray arg) entered runSelfUpdate and
      // really installed a new version.
      if (args.length > 0) {
        const sub = args[0];
        if (sub === "status") {
          if (process.platform === "win32") {
            const { getWindowsUpdateStatus } = await import("./windowsSelfUpdate");
            console.log(getWindowsUpdateStatus(ctx.env, { currentVersion: ctx.packageInfo.version }).text);
          } else {
            console.log(t("updateStatusText", buildCliVersionText(ctx.packageInfo), getCliInstallChannel(resolveSelfUpdateServerUrl(ctx.env))));
          }
          return 0;
        }
        console.log(t("updateUsage"));
        // `--help` / `-h` is a successful request for help; anything else is a usage error.
        return sub === "--help" || sub === "-h" ? 0 : 1;
      }
      return runSelfUpdate({
        entrypointPath: ctx.entrypointPath,
        serverUrl: resolveSelfUpdateServerUrl(ctx.env),
        env: ctx.env,
      });
    }),
    createArgsCommand(["secret"], "Manage local developer secrets (~/.nolo/credentials/secrets.json)", async (args) => {
      const { runSecretCommand } = await import("./secretCommands");
      await runSecretCommand(args);
      return Number(process.exitCode ?? 0);
    }),
    createContextCommand(["version"], "Show CLI version", async (_args, ctx) => {
      const { buildCliVersionText } = await import("./updateCommands");
      console.log(buildCliVersionText(ctx.packageInfo));
      return 0;
    }),
    createContextCommand(["--version"], "Show CLI version", async (_args, ctx) => {
      const { buildCliVersionText } = await import("./updateCommands");
      console.log(buildCliVersionText(ctx.packageInfo));
      return 0;
    }),
    createContextCommand(["-v"], "Show CLI version", async (_args, ctx) => {
      const { buildCliVersionText } = await import("./updateCommands");
      console.log(buildCliVersionText(ctx.packageInfo));
      return 0;
    }),
    ...["--help", "-h", "help"].map((alias) => createArgsCommand([alias], "Show help", async () => {
      console.log(renderHelpText());
      return 0;
    })),
  ];
}
