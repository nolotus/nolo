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
    createEnvCommand(["space", "update"], "Update a space's name, description, or visibility", async (args, deps) => {
      const { runSpaceUpdateCommand } = await import("./spaceCommands");
      return runSpaceUpdateCommand(args, deps);
    }),
    createEnvCommand(["space", "delete"], "Delete a space with item disposition and optional dry-run", async (args, deps) => {
      const { runSpaceDeleteCommand } = await import("./spaceCommands");
      return runSpaceDeleteCommand(args, deps);
    }),
    createEnvCommand(["space", "merge"], "Merge one or more spaces into a target space", async (args, deps) => {
      const { runSpaceMergeCommand } = await import("./spaceCommands");
      return runSpaceMergeCommand(args, deps);
    }),
    createEnvCommand(["space", "items"], "List items in a space", async (args, deps) => {
      const { runSpaceItemsListCommand } = await import("./spaceCommands");
      return runSpaceItemsListCommand(args, deps);
    }),
    createEnvCommand(["space", "move"], "Move items to a target space or unlink them", async (args, deps) => {
      const { runSpaceItemsMoveCommand } = await import("./spaceCommands");
      return runSpaceItemsMoveCommand(args, deps);
    }),
    createEnvCommand(["space", "unlink"], "Unlink items from a space without deleting them", async (args, deps) => {
      const { runSpaceItemsUnlinkCommand } = await import("./spaceCommands");
      return runSpaceItemsUnlinkCommand(args, deps);
    }),
    createEnvCommand(["space", "delete-items"], "Delete owned items and remove them from their space", async (args, deps) => {
      const { runSpaceItemsDeleteCommand } = await import("./spaceCommands");
      return runSpaceItemsDeleteCommand(args, deps);
    }),
  ];
}
