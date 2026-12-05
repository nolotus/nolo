/**
 * Single source of truth for the `nolo browser <op>` subcommands (legacy alias: `nolo chrome <op>`):
 * name, connector action, usage line and the human-readable summary.
 *
 * This module is deliberately **pure data** — no imports of the connector client, i18n or fs — because
 * `chromeInternalCommandEntries.ts` needs the names + summaries while building the command table at CLI
 * startup, and pulling the ops implementation in would drag the whole browser-connector graph along.
 * `chromeOpsCommands.ts` adds the behaviour (payload constructors) on top of this list.
 *
 * Adding a subcommand means adding it here *and* giving it a payload constructor; the
 * `Record<ChromeOpsName, ...>` type on that constructor table turns a forgotten half into a compile error.
 */

export type ChromeOpsSpec = {
  /** Connector RPC action (see packages/desktop-chrome-connector). */
  action: string;
  /** One-line usage shown in help output and missing-flag errors. */
  usage: string;
  /** Human-readable one-liner used by the command table and help listings. */
  summary: string;
  /**
   * Internal subcommands are reachable through the ops entry point but are not exposed as
   * `nolo browser <name>` (see the coverage test in chromeOpsCommands.test.ts).
   */
  internal?: true;
};

export const CHROME_OPS_SPECS = {
  "list-tabs": {
    action: "list_tabs",
    usage: "nolo browser list-tabs",
    summary: "List controllable browser tabs",
  },
  "open-tab": {
    action: "open_tab",
    usage:
      "nolo browser open-tab --url <url> [--active | --active true|false | --no-active] [--wait] [--wait-timeout-ms N]",
    summary:
      "Open a URL in a new tab (--url <url> [--active|--active true|false|--no-active] [--wait] [--wait-timeout-ms N]; active by default)",
  },
  "close-tab": {
    action: "close_tab",
    usage: "nolo browser close-tab --tab <id>",
    summary: "Close a tab (--tab <id>)",
  },
  "read-page": {
    action: "read_page",
    usage:
      "nolo browser read-page --tab <id> [--selector <css> | --region <css>] [--detail compact|full] [--max-elements N (<=35)] [--offset N] [--filter <text>] [--viewport] [--no-text | --include-text]",
    summary:
      "Read a tab's text and interactive elements as elementRefs (--tab <id> [--region <css>] [--offset N] [--filter <text>] [--viewport] [--max-elements N (<=35)] [--no-text|--include-text])",
  },
  click: {
    action: "click",
    usage:
      "nolo browser click --tab <id> (--ref <elementRef> | --selector <css>) [--settle-ms N (0..2000)] [--approval-id <id>]",
    summary: "Click an element (--tab <id> --ref|--selector [--settle-ms N (0..2000)])",
  },
  type: {
    action: "type",
    usage:
      "nolo browser type --tab <id> (--ref <elementRef> | --selector <css>) --text <text> [--append] [--approval-id <id>]",
    summary: "Type text into an element (--tab <id> --ref|--selector --text <text>)",
  },
  select: {
    action: "set_select_value",
    usage:
      "nolo browser select --tab <id> (--ref <elementRef> | --selector <css>) (--value <v> | --label <l>) [--approval-id <id>]",
    summary:
      "Set a native <select> value and verify it (--tab <id> --ref|--selector --value <v>|--label <l>)",
  },
  "list-options": {
    action: "read_select_options_list",
    usage: "nolo browser list-options --tab <id> (--ref <elementRef> | --selector <css>)",
    summary:
      "List a native <select>'s options without changing it (--tab <id> --ref|--selector)",
  },
  upload: {
    action: "set_files",
    usage:
      "nolo browser upload --tab <id> (--ref <elementRef> | --selector <css>) --file <path> [--file <path>...]",
    summary: "Upload files to a file input element (--tab <id> --ref|--selector --file <path>)",
  },
  press: {
    action: "press",
    usage: "nolo browser press --tab <id> --key <key> [--approval-id <id>]",
    summary: "Press a keyboard key (--tab <id> --key <key>)",
  },
  "prepare-action": {
    action: "prepare_browser_action",
    usage:
      "nolo browser prepare-action --tab <id> --action click|type|press (--selector <css> | --active) [--text <text>] [--key <key>] [--owner <id>] [--dialog <id>]",
    summary:
      "Stage a browser action for the tool layer (internal; not a user-facing command)",
    internal: true,
  },
  scroll: {
    action: "scroll",
    usage: "nolo browser scroll --tab <id> [--selector <css>] [--delta-x N] [--delta-y N]",
    summary:
      "Scroll a tab or observe a container (--tab <id> [--selector <css>] [--delta-x N] [--delta-y N])",
  },
  screenshot: {
    action: "screenshot",
    usage: "nolo browser screenshot --tab <id> [--out <path>] [--full-page]",
    summary: "Capture a screenshot (--tab <id> [--out <path>])",
  },
  "read-console": {
    action: "read_console",
    usage: "nolo browser read-console --tab <id> [--limit N]",
    summary: "Read recent console entries (--tab <id>)",
  },
  "read-network": {
    action: "read_network",
    usage: "nolo browser read-network --tab <id> [--limit N] [--include-assets]",
    summary: "Read recent network entries (--tab <id>)",
  },
  eval: {
    action: "eval_script",
    usage:
      "nolo browser eval --tab <id> --expr <js> [--await] [--timeout-ms N] [--approval-id <id>]",
    summary:
      "Evaluate JS in a tab, user-approved per call (--tab <id> --expr <js> [--await] [--timeout-ms N])",
  },
} as const satisfies Record<string, ChromeOpsSpec>;

/** Every ops subcommand name; `keyof` (not a hand-kept union) so the table above stays the only list. */
export type ChromeOpsName = keyof typeof CHROME_OPS_SPECS;

export type ChromeOpsSpecEntry = ChromeOpsSpec & { name: ChromeOpsName };

/** Spec entries in declaration order — the order `nolo browser --help` and the command table use. */
export const CHROME_OPS_SPEC_LIST: readonly ChromeOpsSpecEntry[] = (
  Object.keys(CHROME_OPS_SPECS) as ChromeOpsName[]
).map((name) => ({ name, ...CHROME_OPS_SPECS[name] }));
