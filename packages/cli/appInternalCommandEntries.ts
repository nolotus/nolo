import type { CommandEntry } from "./cliCommandTypes";
import { createEnvCommand } from "./cliCommandFactories";

export function getAppInternalCommandEntries(): CommandEntry[] {
  return [
    createEnvCommand(["app", "list"], "List your apps", async (args, deps) => {
      const { runAppListCommand } = await import("./appListCommands");
      return runAppListCommand(args, deps);
    }),
    createEnvCommand(["app", "get"], "Get app details", async (args, deps) => {
      const { runAppGetCommand } = await import("./appGetCommands");
      return runAppGetCommand(args, deps);
    }),
    createEnvCommand(["app", "create"], "Create a private Managed Git or external Git app", async (args, deps) => {
      const { runAppCreateCommand } = await import("./appSourceCommands");
      return runAppCreateCommand(args, deps);
    }),
    createEnvCommand(["app", "guide"], "Print the shared Nolo App creation & UI design spec", async (args) => {
      const { runAppGuideCommand } = await import("./appSourceCommands");
      return runAppGuideCommand(args);
    }),
    ...(["list", "read", "search", "update"] as const).map((mode) =>
      createEnvCommand(["app", "source", mode], `App source ${mode}`, async (args, deps) => {
        const { runAppSourceCommand } = await import("./appSourceCommands");
        return runAppSourceCommand(mode, args, deps);
      }),
    ),
    createEnvCommand(["app", "metadata"], "Update app name or Space assignment", async (args, deps) => {
      const { runAppMetadataCommand } = await import("./appConfigCommands");
      return runAppMetadataCommand(args, deps);
    }),
    createEnvCommand(["app", "visibility"], "Check publish readiness or update app visibility", async (args, deps) => {
      const { runAppVisibilityCommand } = await import("./appConfigCommands");
      return runAppVisibilityCommand(args, deps);
    }),
    createEnvCommand(["app", "share-links"], "List, create, or revoke app share links", async (args, deps) => {
      const { runAppShareLinksCommand } = await import("./appConfigCommands");
      return runAppShareLinksCommand(args, deps);
    }),
    createEnvCommand(["app", "assets", "push"], "Upload a static binary asset for an app (reusing fileService)", async (args, deps) => {
      const { runAppAssetPushCommand } = await import("./appConfigCommands");
      return runAppAssetPushCommand(args, deps);
    }),
    ...(["list", "bind", "unbind"] as const).map((action) =>
      createEnvCommand(["app", "bindings", action], `Manage app resource bindings (${action})`, async (args, deps) => {
        const { runAppBindingsCommand } = await import("./appConfigCommands");
        return runAppBindingsCommand(action, args, deps);
      }),
    ),
    createEnvCommand(["app", "deploy"], "Deploy an app", async (args, deps) => {
      const { runAppDeployCommand } = await import("./appDeployCommands");
      return runAppDeployCommand(args, deps);
    }),
    createEnvCommand(["app", "deploy", "status"], "Check app deploy status", async (args, deps) => {
      const { runAppDeployStatusCommand } = await import("./appDeployStatusCommands");
      return runAppDeployStatusCommand(args, deps);
    }),
    createEnvCommand(["app", "deploy", "list"], "List app deployments (live & preview)", async (args, deps) => {
      const { runAppDeployListCommand } = await import("./appConfigCommands");
      return runAppDeployListCommand(args, deps);
    }),
    createEnvCommand(["app", "deploy", "promote"], "Promote or roll back a deployment to live (0ms)", async (args, deps) => {
      const { runAppDeployPromoteCommand } = await import("./appConfigCommands");
      return runAppDeployPromoteCommand(args, deps);
    }),
    createEnvCommand(["app", "screenshot"], "Capture a live screenshot of an owned app", async (args, deps) => {
      const { runAppScreenshotCommand } = await import("./appScreenshotCommand");
      return runAppScreenshotCommand(args, deps);
    }),
    createEnvCommand(["app", "delete"], "Delete an app", async (args, deps) => {
      const { runAppDeleteCommand } = await import("./appDeleteCommands");
      return runAppDeleteCommand(args, deps);
    }),
    createEnvCommand(["app", "migrate"], "Migrate a legacy app to an independent repository", async (args, deps) => {
      const { runAppMigrateCommand } = await import("./appMigrateCommands");
      return runAppMigrateCommand(args, deps);
    }),
  ];
}
