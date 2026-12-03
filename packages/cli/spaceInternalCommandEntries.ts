import { createEnvCommand } from "./cliCommandFactories";
import type { CommandEntry } from "./cliCommandTypes";

export function getSpaceInternalCommandEntries(): CommandEntry[] {
  return [
    createEnvCommand(["space", "list"], "List spaces", async (args, deps) => {
      const { runSpaceListCommand } = await import("./parityCommands");
      return runSpaceListCommand(args, deps);
    }),
    createEnvCommand(["space", "search"], "Search across spaces, docs, tables, and dialogs", async (args, deps) => {
      const { runSpaceSearchCommand } = await import("./parityCommands");
      return runSpaceSearchCommand(args, deps);
    }),
    createEnvCommand(["space", "create"], "Create a space", async (args, deps) => {
      const { runSpaceCreateCommand } = await import("./spaceCommands");
      return runSpaceCreateCommand(args, deps);
    }),
    createEnvCommand(["space", "invite"], "Invite an existing user to a space", async (args, deps) => {
      const { runSpaceInviteCommand } = await import("./spaceCommands");
      return runSpaceInviteCommand(args, deps);
    }),
    createEnvCommand(["space", "accept-invite"], "Accept a space invite", async (args, deps) => {
      const { runSpaceAcceptInviteCommand } = await import("./spaceCommands");
      return runSpaceAcceptInviteCommand(args, deps);
    }),
    createEnvCommand(["space", "upload"], "Upload a file to a space", async (args, deps) => {
      const { runSpaceUploadCommand } = await import("./spaceCommands");
      return runSpaceUploadCommand(args, deps);
    }),
    createEnvCommand(["space", "prune"], "Inspect or prune dangling references in a space", async (args, deps) => {
      const { runSpacePruneCommand } = await import("./spacePruneCommand");
      return runSpacePruneCommand(args, deps);
    }),
  ];
}
