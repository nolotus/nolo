/**
 * Shared client-side (CLI + Desktop) OpenAI tool builder for server-proxied
 * platform tools (`table`, `web`, `read_xhs_profile`, `read_x_post`, and
 * optional `manageMemory` / `startAgentRun`) and Nolo Browser Connector tools.
 *
 * Single source of truth eliminating duplication between:
 * - `packages/cli/client/localRuntimeTools.ts`
 * - `packages/desktop-runtime/handlers/desktopAgentRuntimeToolBuilders.ts`
 */

import { prepareTools } from "./prepareTools";
import { canonicalizeChromeConnectorToolNames } from "./chromeConnectorTools";
import { readXhsProfileFunctionSchema } from "./readXhsProfileTool";
import { readXPostFunctionSchema } from "./readXPostTool";
import {
  buildManageMemoryFunctionSchema,
  type ManageMemoryAction,
} from "./manageMemoryToolSchema";

export interface BuildClientServerPlatformOpenAiToolsArgs {
  readonly toolNames?: readonly string[];
  readonly tableToolNameSet: ReadonlySet<string>;
  readonly webToolNameSet: ReadonlySet<string>;
  readonly includeManageMemory?: boolean;
  readonly includeStartAgentRun?: boolean;
}

export function buildClientServerPlatformOpenAiTools(
  args: BuildClientServerPlatformOpenAiToolsArgs,
) {
  const toolNameSet = new Set(args.toolNames ?? []);
  const tableTools = prepareTools(
    Array.from(toolNameSet).filter((name) => args.tableToolNameSet.has(name)),
  );
  const webTools = prepareTools(
    Array.from(toolNameSet).filter((name) => args.webToolNameSet.has(name)),
  );

  const memoryTools = (() => {
    if (!args.includeManageMemory) return [];
    const memoryActions: ManageMemoryAction[] = [
      ...(toolNameSet.has("queryMemory") ? (["query"] as const) : []),
      ...(toolNameSet.has("rememberMemory") ? (["remember"] as const) : []),
      ...(toolNameSet.has("deleteMemory") ? (["delete"] as const) : []),
    ];
    return memoryActions.length > 0
      ? [
          {
            type: "function",
            function: buildManageMemoryFunctionSchema({ actions: memoryActions }),
          },
        ]
      : [];
  })();

  const startAgentRunTools =
    args.includeStartAgentRun && toolNameSet.has("startAgentRun")
      ? prepareTools(["startAgentRun"])
      : [];

  return [
    ...memoryTools,
    ...(toolNameSet.has("read_xhs_profile")
      ? [
          {
            type: "function",
            function: readXhsProfileFunctionSchema,
          },
        ]
      : []),
    ...(toolNameSet.has("read_x_post")
      ? [
          {
            type: "function",
            function: readXPostFunctionSchema,
          },
        ]
      : []),
    ...startAgentRunTools,
    ...tableTools,
    ...webTools,
  ];
}

/**
 * Removes the optional `_activity` metadata parameter from a prepared OpenAI
 * tool schema without mutating the source object.
 */
export function stripActivityMetadataFromTool(tool: Record<string, any>) {
  const properties = tool?.function?.parameters?.properties;
  if (!properties || typeof properties !== "object" || !("_activity" in properties)) {
    return tool;
  }
  const { _activity, ...nextProperties } = properties;
  void _activity;
  return {
    ...tool,
    function: {
      ...tool.function,
      parameters: {
        ...tool.function.parameters,
        properties: nextProperties,
      },
    },
  };
}

export interface BuildClientChromeConnectorOpenAiToolsArgs {
  readonly toolNames?: readonly string[];
  readonly stripActivityMetadata?: boolean;
}

/**
 * Shared client-side (CLI + Desktop) OpenAI tool builder for Nolo Browser
 * Connector (`browser_*` / legacy `chrome_*`) schemas.
 *
 * Canonicalizes declared names via `canonicalizeChromeConnectorToolNames`,
 * resolves schemas via `prepareTools`, and optionally strips `_activity`
 * metadata (used by Desktop, preserved by CLI).
 */
export function buildClientChromeConnectorOpenAiTools(
  args: BuildClientChromeConnectorOpenAiToolsArgs,
) {
  const tools = prepareTools(
    canonicalizeChromeConnectorToolNames(args.toolNames ? [...args.toolNames] : undefined),
  );
  return args.stripActivityMetadata
    ? tools.map(stripActivityMetadataFromTool)
    : tools;
}

export interface BuildClientServerTableToolExecutorsArgs {
  readonly tableToolNames: readonly string[];
  readonly policyMode: "explicit-only-local" | "explicit-only-desktop";
}

/**
 * Shared client-side (CLI + Desktop) fail-closed server table write executors.
 * Neither client has trusted confirmation replay, so direct table writes are
 * deterministically blocked with `knowledge_capture_requires_confirmation`.
 */
export function buildClientServerTableToolExecutors(
  args: BuildClientServerTableToolExecutorsArgs,
) {
  const blockedPayload = JSON.stringify({
    error: "knowledge_capture_requires_confirmation",
    message:
      "当前执行面没有可信确认重放能力；请在支持确认的界面核对具体内容和目标后保存。",
    policy: {
      capability: "knowledge_capture",
      target: "table",
      mode: args.policyMode,
    },
  });

  return Object.fromEntries(
    args.tableToolNames.map((toolName) => [
      toolName,
      async (_call: { arguments?: unknown }) => ({
        content: blockedPayload,
        metadata: { serverPlatformTool: true, tableWriteBlocked: true },
      }),
    ]),
  );
}

/**
 * Formats a delegated agent task prompt with an optional structured INPUT block.
 * Single source of truth shared across Server (`agentDelegationServerTools`) and
 * Desktop (`desktopAgentRuntimeToolBuilders`).
 */
export function buildDelegatedAgentInput(task: string, input: unknown): string {
  if (input === undefined || input === null) return task;
  if (typeof input === "string") {
    return `${task}\n\n--- INPUT (text) ---\n${input}`;
  }
  return `${task}\n\n--- INPUT (json) ---\n${JSON.stringify(input, null, 2)}`;
}

export interface CreateClientServerPlatformPostArgs {
  readonly resolveServerUrl: () => string | undefined | null;
  readonly resolveAuthToken: () => string | undefined | null;
  readonly missingServerUrlMessage: string;
  readonly missingAuthTokenMessage: string;
  readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  readonly retryFetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
}

/**
 * Shared client-side (CLI + Desktop) authenticated JSON POST bridge to nolo
 * server platform routes (`/api/fetch-webpage`, `/api/exa-search`, memory APIs, etc.).
 */
export function createClientServerPlatformPost(
  args: CreateClientServerPlatformPostArgs,
) {
  return async (
    path: string,
    body: object,
    opts?: { retryTransient?: boolean },
  ): Promise<string> => {
    const serverUrl = args.resolveServerUrl();
    const authToken = args.resolveAuthToken();
    if (!serverUrl) {
      throw new Error(args.missingServerUrlMessage);
    }
    if (!authToken) {
      throw new Error(args.missingAuthTokenMessage);
    }
    const url = `${serverUrl}${path}`;
    const init: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(body),
    };
    const response =
      opts?.retryTransient && args.retryFetchImpl
        ? await args.retryFetchImpl(url, init)
        : await args.fetchImpl(url, init);
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      throw new Error(
        `server platform tool bridge failed: HTTP ${response.status} ${text.slice(0, 500)}`,
      );
    }
    return text;
  };
}

/**
 * Shared server-proxied table write tool names across CLI and Desktop.
 */
export const CLIENT_SERVER_TABLE_TOOL_NAMES = [
  "createTable",
  "addTableRow",
  "addTableRows",
  "updateTableRow",
  "updateTableRows",
] as const;

export const CLIENT_SERVER_TABLE_TOOL_NAME_SET = new Set<string>(
  CLIENT_SERVER_TABLE_TOOL_NAMES,
);

export type ClientServerWebToolName =
  | "fetchWebpage"
  | "exa_search"
  | "firecrawl_scrape"
  | "firecrawl_search";

export const CLIENT_SERVER_WEB_TOOL_PATHS: Record<ClientServerWebToolName, string> = {
  fetchWebpage: "/api/fetch-webpage",
  exa_search: "/api/exa-search",
  firecrawl_scrape: "/api/firecrawl-scrape",
  firecrawl_search: "/api/firecrawl-search",
};

/**
 * Resolves the server platform API route for a client-proxied web tool.
 */
export function resolveClientServerWebToolPath(toolName: ClientServerWebToolName): string {
  return CLIENT_SERVER_WEB_TOOL_PATHS[toolName];
}

/**
 * Builds the `/api/exa-search` request payload matching the server's plan-v3
 * contract: forwards optional fields only when provided and omits deprecated
 * `useAutoprompt` / default `type`.
 */
export function buildClientExaSearchRequestBody(
  parsed: Record<string, any>,
  origin?: unknown,
): Record<string, any> {
  const body: Record<string, any> = {
    query: parsed.query,
    ...(parsed.numResults !== undefined ? { numResults: parsed.numResults } : {}),
  };
  if (typeof parsed.intent === "string" && parsed.intent) {
    body.intent = parsed.intent;
  }
  if (typeof parsed.category === "string" && parsed.category) {
    body.category = parsed.category;
  }
  if (typeof parsed.timeRange === "string" && parsed.timeRange) {
    body.timeRange = parsed.timeRange;
  }
  if (Array.isArray(parsed.includeDomains) && parsed.includeDomains.length > 0) {
    body.includeDomains = parsed.includeDomains;
  }
  if (Array.isArray(parsed.excludeDomains) && parsed.excludeDomains.length > 0) {
    body.excludeDomains = parsed.excludeDomains;
  }
  if (typeof parsed.includeContent === "boolean") {
    body.includeContent = parsed.includeContent;
  }
  if (origin) {
    body.origin = origin;
  }
  return body;
}
