import type { CommandEntry } from "./cliCommandTypes";
import { createEnvCommand } from "./cliCommandFactories";

export function getMemoryInternalCommandEntries(): CommandEntry[] {
  return [
    createEnvCommand(["memory", "list"], "List long-term memories by filter", async (args, deps) => {
      const { runMemoryListCommand } = await import("./memoryCommands");
      return runMemoryListCommand(args, deps);
    }),
    createEnvCommand(["memory", "query"], "Recall relevant long-term memories", async (args, deps) => {
      const { runMemoryQueryCommand } = await import("./parityCommands");
      return runMemoryQueryCommand(args, deps);
    }),
    createEnvCommand(["memory", "remember"], "Store a long-term memory", async (args, deps) => {
      const { runMemoryRememberCommand } = await import("./memoryCommands");
      return runMemoryRememberCommand(args, deps);
    }),
    createEnvCommand(["memory", "export"], "Export memories in Portable Memory Exchange v1 JSON", async (args, deps) => {
      const { runMemoryExportCommand } = await import("./parityCommands");
      return runMemoryExportCommand(args, deps);
    }),
    createEnvCommand(["memory", "import"], "Preview or apply memory import from JSON", async (args, deps) => {
      const { runMemoryImportCommand } = await import("./parityCommands");
      return runMemoryImportCommand(args, deps);
    }),
    createEnvCommand(["memory", "delete"], "Delete long-term memories by filter", async (args, deps) => {
      const { runMemoryDeleteCommand } = await import("./memoryCommands");
      return runMemoryDeleteCommand(args, deps);
    }),
  ];
}
