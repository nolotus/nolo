import type { CommandEntry } from "./cliCommandTypes";
import {
  createContextCommand,
  createEnvCommand,
  createEnvScriptDirCommand,
} from "./cliCommandFactories";

export function getAgentInternalCommandEntries(): CommandEntry[] {
  const createAgentRunCommand = (path: string[], description: string): CommandEntry =>
    createContextCommand(path, description, async (args, ctx) => {
      const { runAgentRunCommand } = await import("./agentRunCommand");
      return runAgentRunCommand(args, {
        env: ctx.env,
        scriptDir: ctx.scriptDir,
        cliEntrypointPath: ctx.entrypointPath,
        commandPath: path,
      });
    });

  return [
    createAgentRunCommand(["run"], "Run a no-login local agent in this workspace"),
    createAgentRunCommand(["chat"], "Chat with an agent"),
    createEnvCommand(["agent", "list"], "List owned agents", async (args, deps) => {
      const { runAgentListCommand } = await import("./agentListCommands");
      return runAgentListCommand(args, deps);
    }),
    createEnvCommand(["agent", "create"], "Create a new agent", async (args, deps) => {
      const { runAgentCreateCommand } = await import("./agentRecordCommands");
      return runAgentCreateCommand(args, deps);
    }),
    createEnvCommand(
      ["agent", "adopt-local"],
      "Scan installed local CLIs and idempotently adopt them as Nolo agents (--dry-run, --auth, --include-fast-tier, --json)",
      async (args, deps) => {
        const { runAgentAdoptLocalCommand } = await import("./agentAdoptLocalCommand");
        return runAgentAdoptLocalCommand(args, deps);
      },
    ),
    createEnvCommand(["agent", "models"], "List models: --preset <id> (server discovery, exit 1 on static fallback) or --url <base> --api-key <key> (OpenAI-compatible /models)", async (args, deps) => {
      const { runAgentModelsCommand } = await import("./agentProviderCommands");
      return runAgentModelsCommand(args, deps);
    }),
    createEnvCommand(["agent", "providers"], "List agent-creation provider presets (subscription / metered / oauth)", async (args, deps) => {
      const { runAgentProvidersCommand } = await import("./agentProviderCommands");
      return runAgentProvidersCommand(args, deps);
    }),
    createEnvCommand(["agent", "pull"], "Cache an agent for local runs", async (args, deps) => {
      const { runAgentPullCommand } = await import("./agentPullCommand");
      return runAgentPullCommand(args, deps);
    }),
    createEnvCommand(["agent", "read"], "Read a single agent", async (args, deps) => {
      const { runAgentReadCommand } = await import("./agentRecordCommands");
      return runAgentReadCommand(args, deps);
    }),
    createAgentRunCommand(["agent", "run"], "Run an agent"),
    createEnvCommand(["agent", "recover-prepared-writer"], "Revoke an exact fenced-launch-v1 prepared writer attempt (--attempt-id required; no force)", async (args, deps) => {
      const { runAgentRecoverPreparedWriterCommand } = await import("./agentRunControl");
      return runAgentRecoverPreparedWriterCommand(args, { ...deps, output: process.stdout });
    }),
    createEnvCommand(["agent", "run-status"], "Get remote agent run status and events", async (args, deps) => {
      const { runAgentRemoteRunStatusCommand } = await import("./parityCommands");
      return runAgentRemoteRunStatusCommand(args, deps);
    }),
    createEnvCommand(["agent", "run-append"], "Append an instruction to an active remote agent run", async (args, deps) => {
      const { runAgentRemoteRunAppendCommand } = await import("./parityCommands");
      return runAgentRemoteRunAppendCommand(args, deps);
    }),
    createEnvCommand(["agent", "ps"], "List active and recent local agent runs (--json for machine-readable output)", async (_args, deps) => {
      const { runAgentPsCommand } = await import("./agentRunControl");
      return runAgentPsCommand(_args, { ...deps, output: process.stdout });
    }),
    createEnvCommand(["agent", "status"], "Show status of a local agent run (--json, --include-checkpoint, --watch, --interval-ms N)", async (args, deps) => {
      const { runAgentStatusCommand } = await import("./agentRunControl");
      return runAgentStatusCommand(args, { ...deps, output: process.stdout });
    }),
    createEnvCommand(["agent", "logs"], "Show logs of a local agent run", async (args, deps) => {
      const { runAgentLogsCommand } = await import("./agentRunControl");
      return runAgentLogsCommand(args, { ...deps, output: process.stdout });
    }),
    createEnvCommand(["agent", "stop"], "Stop a local agent run", async (args, deps) => {
      const { runAgentStopCommand } = await import("./agentRunControl");
      return runAgentStopCommand(args, { ...deps, output: process.stdout });
    }),
    createEnvCommand(["agent", "kill"], "Kill a local agent run", async (args, deps) => {
      const { runAgentKillCommand } = await import("./agentRunControl");
      return runAgentKillCommand(args, { ...deps, output: process.stdout });
    }),
    createEnvCommand(["agent", "setup-offline-marxists"], "Create or update the Marxists.org offline book agent", async (args, deps) => {
      const { runSetupOfflineMarxistsAgentCommand } = await import("./offlineMarxistsAgentCommand");
      return runSetupOfflineMarxistsAgentCommand(args, deps);
    }),
    createEnvCommand(["agent", "setup-ebook-downloader"], "Create or update the ebook downloader agent", async (args, deps) => {
      const { runSetupEbookDownloaderAgentCommand } = await import("./ebookDownloaderAgentCommand");
      return runSetupEbookDownloaderAgentCommand(args, deps);
    }),
    createEnvCommand(["agent", "update"], "Update agent fields", async (args, deps) => {
      const { runAgentUpdateCommand } = await import("./agentRecordCommands");
      return runAgentUpdateCommand(args, deps);
    }),
    createEnvCommand(
      ["agent", "sync-credential"],
      "Sync local custom agent API key(s) to encrypted cloud storage (--all, --revoke, --dry-run, --json)",
      async (args, deps) => {
        const { runAgentSyncCredentialCommand } = await import("./agentSyncCredentialCommand");
        return runAgentSyncCredentialCommand(args, deps);
      },
    ),
    createEnvCommand(["agent", "email", "provision"], "Provision a controlled inbox for an agent", async (args, deps) => {
      const { runAgentEmailProvisionCommand } = await import("./agentEmailCommands");
      return runAgentEmailProvisionCommand(args, deps);
    }),
    createEnvCommand(["agent", "email", "bind"], "Bind an existing email address to an agent", async (args, deps) => {
      const { runAgentEmailBindCommand } = await import("./agentEmailCommands");
      return runAgentEmailBindCommand(args, deps);
    }),
    createEnvCommand(["agent", "email", "transfer"], "Transfer an email identity from one agent to another (cross-account)", async (args, deps) => {
      const { runAgentEmailTransferCommand } = await import("./agentEmailCommands");
      return runAgentEmailTransferCommand(args, deps);
    }),
    createEnvCommand(
      ["agent", "email", "create-and-provision"],
      "Create an agent and provision its controlled inbox",
      async (args, deps) => {
        const { runAgentEmailCreateAndProvisionCommand } = await import("./agentEmailCommands");
        return runAgentEmailCreateAndProvisionCommand(args, deps);
      }
    ),
    createEnvCommand(["agent", "delete"], "Hard-delete an agent's private and public records", async (args, deps) => {
      const { runAgentDeleteCommand } = await import("./agentDeleteCommand");
      return runAgentDeleteCommand(args, deps);
    }),
    createEnvCommand(["agent", "grant"], "Grant another user access to this agent's owner credentials", async (args, deps) => {
      const { runAgentGrantCommand } = await import("./agentGrantCommands");
      return runAgentGrantCommand(args, deps);
    }),
    createEnvCommand(["agent", "grants"], "List active credential grants for an agent", async (args, deps) => {
      const { runAgentGrantsListCommand } = await import("./agentGrantCommands");
      return runAgentGrantsListCommand(args, deps);
    }),
    createEnvCommand(["agent", "revoke-grant"], "Revoke a credential grant for an agent", async (args, deps) => {
      const { runAgentRevokeGrantCommand } = await import("./agentGrantCommands");
      return runAgentRevokeGrantCommand(args, deps);
    }),
    createEnvCommand(["agent", "bind-current"], "Bind an agent to this machine", async (args, deps) => {
      const { runAgentBindCurrentCommand } = await import("./agentMachineCommands");
      return runAgentBindCurrentCommand(args, deps);
    }),
    createEnvCommand(["agent", "smoke-current"], "Smoke test a bound agent through this machine", async (args, deps) => {
      const { runAgentSmokeCurrentCommand } = await import("./agentMachineCommands");
      return runAgentSmokeCurrentCommand(args, deps);
    }),
    createEnvCommand(["agent", "runtime-doctor"], "Diagnose current machine runtime compatibility", async (args, deps) => {
      const { runAgentRuntimeDoctorCommand } = await import("./agentMachineCommands");
      return runAgentRuntimeDoctorCommand(args, deps);
    }),
    createAgentRunCommand(["agent", "chat"], "Chat with an agent"),
  ];
}