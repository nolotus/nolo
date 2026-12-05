import { createArgsCommand, createEnvCommand } from "./cliCommandFactories";
import type { CommandEntry } from "./cliCommandTypes";
import { CHROME_OPS_SPEC_LIST, type ChromeOpsSpecEntry } from "./chromeOpsSpec";

/**
 * `nolo browser ...` (legacy alias: `nolo chrome ...`) — machine-local Nolo Browser Connector commands, in two halves:
 *
 * - setup (status / install / reload): run once per machine, outside any agent run;
 *   implementation in chromeCommands.ts.
 * - operations (list-tabs / read-page / click / ...): drive the user's live browser from
 *   scripts and the TUI; implementation in chromeOpsCommands.ts.
 */

/**
 * The user-facing `nolo browser <op>` subcommands, derived from the single metadata source in
 * chromeOpsSpec.ts (a pure-data module — importing it does not pull in the connector / i18n / fs
 * graph, so `nolo --help` stays cheap). `internal: true` entries are reachable through the ops
 * entry point but deliberately not advertised as commands.
 */
const CHROME_OPS_COMMANDS: readonly ChromeOpsSpecEntry[] = CHROME_OPS_SPEC_LIST.filter(
  (entry) => entry.internal !== true,
);

function getBrowserFamilyEntries(): CommandEntry[] {
  return [
    createEnvCommand(
      ["browser", "status"],
      "Show Nolo Browser Connector status (native host manifest, token, live connection)",
      async (args, deps) => {
        const { runChromeStatusCommand } = await import("./chromeCommands");
        return runChromeStatusCommand(args, deps);
      },
    ),
    createEnvCommand(
      ["browser", "install"],
      "Install the native messaging host manifest for this user (--browser chrome|firefox)",
      async (args, deps) => {
        const { runChromeInstallCommand } = await import("./chromeCommands");
        return runChromeInstallCommand(args, deps);
      },
    ),
    createEnvCommand(
      ["browser", "reload"],
      "Reload the connector extension through the running native host",
      async (args, deps) => {
        const { runChromeReloadCommand } = await import("./chromeCommands");
        return runChromeReloadCommand(args, deps);
      },
    ),
    // The one command for "I installed it from the Web Store and nothing works": walks the whole
    // chain and prints recovery steps instead of one status line per layer.
    createEnvCommand(
      ["browser", "doctor"],
      "Run end-to-end Browser Connector diagnostics and print recovery steps (--browser chrome|firefox [--json])",
      async (args, deps) => {
        const { runChromeDoctorCommand } = await import("./chromeCommands");
        return runChromeDoctorCommand(args, deps);
      },
    ),
    ...CHROME_OPS_COMMANDS.map(({ name, summary }) =>
      createArgsCommand(["browser", name], summary, async (args) => {
        const { runChromeOpsCommand } = await import("./chromeOpsCommands");
        return runChromeOpsCommand(name, args);
      }),
    ),
  ];
}

/**
 * `nolo browser ...` (main) plus its full-equivalent compatibility alias `nolo chrome ...`. The alias entries
 * reuse the very same handler function objects as their browser counterparts (one implementation).
 */
export function getChromeInternalCommandEntries(): CommandEntry[] {
  const browserEntries = getBrowserFamilyEntries();
  const chromeEntries: CommandEntry[] = browserEntries.map((entry) => ({
    ...entry,
    path: ["chrome", ...entry.path.slice(1)],
    description: `${entry.description} (Compatibility alias of \`nolo browser ${entry.path.slice(1).join(" ")}\`)`,
  }));
  return [...browserEntries, ...chromeEntries];
}
