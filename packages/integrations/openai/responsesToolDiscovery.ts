import { isRecord } from "core/isRecord";
import {
  createToolLoadingState,
  mcpDiscoveryEntry,
  type AuthorizedMcpDiscoveryTool,
  readToolLoadingReferences,
  isToolDiscoveryCall,
  resolveNativeToolDiscoveryProtocol,
  TOOL_DISCOVERY_CALL_NAME,
  TOOL_DISCOVERY_ID_PREFIX,
  toolDiscoveryReference,
  type DiscoverableTool,
  type ToolLoadingReferences,
} from "../../agent-runtime/toolDiscovery";
import type { AgentRuntimeToolCall } from "../../agent-runtime/types";

const searchTool = {
  type: "tool_search",
  execution: "client",
  description: "Find tools by name, keywords, category, or capability pack. Pass capabilityPackId to activate an entire authorized pack.",
  parameters: {
    type: "object",
    properties: { query: { type: "string" }, capabilityPackId: { type: "string" } },
    required: ["query"],
  },
} as const;

const eagerNames = new Set(["loadSkill", "ask_user"]);

export function supportsDeepSeekResponsesToolDiscovery(config: {
  enabled?: boolean;
  provider: string;
  model: string;
  wire: string;
  endpoint: string;
}): boolean {
  return resolveNativeToolDiscoveryProtocol({ ...config, optInFlag: config.enabled, apiFormat: config.wire }) === "deepseek-client";
}

export function hasDeferrableResponsesTools(tools?: readonly {
  type?: string;
  function?: { name?: string };
}[]): boolean {
  return !!tools?.length && tools.every((tool) => tool.type === "function") &&
    tools.some((tool) => !!tool.function?.name && tool.function.name !== TOOL_DISCOVERY_CALL_NAME &&
      !eagerNames.has(tool.function.name));
}

export type ResponsesDiscoveryProtocol = "deepseek-client" | "openai-client" | "openai-hosted";
const hostedPrefix = `${TOOL_DISCOVERY_ID_PREFIX}openai-hosted:`;

type SearchItem = {
  type: "tool_search_call";
  call_id: string;
  execution: "client";
  arguments: Record<string, unknown> & { query: string };
  id?: string;
  status?: string;
};

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function readSearchItem(item: unknown): SearchItem | undefined {
  if (!isRecord(item) || item.type !== "tool_search_call" ||
    item.execution !== "client" || typeof item.call_id !== "string" || !item.call_id ||
    (item.status !== undefined && item.status !== "completed")) return undefined;
  const args = parseJson(item.arguments);
  if (!isRecord(args) || typeof args.query !== "string") return undefined;
  return {
    type: "tool_search_call",
    call_id: item.call_id,
    execution: "client",
    arguments: { ...args, query: args.query },
    ...(typeof item.id === "string" ? { id: item.id } : {}),
    ...(typeof item.status === "string" ? { status: item.status } : {}),
  };
}

/** Transport bridge for existing assistant/tool history and Chat Completions-shaped consumers. */
export function bridgeResponsesToolSearch(item: unknown): AgentRuntimeToolCall {
  const search = readSearchItem(item);
  if (!search) throw new Error("Responses returned an invalid client tool_search_call.");
  return {
    id: TOOL_DISCOVERY_ID_PREFIX + search.call_id,
    type: "function",
    function: { name: TOOL_DISCOVERY_CALL_NAME, arguments: JSON.stringify(search) },
  };
}

type ResponsesFunction = DiscoverableTool & { type: "function" };
type ResponsesDiscoveryEntry = ResponsesFunction | ReturnType<typeof mcpDiscoveryEntry>;
const isMcpEntry = (entry: ResponsesDiscoveryEntry): entry is ReturnType<typeof mcpDiscoveryEntry> => "mcp" in entry;

type DiscoveryPlan = {
  state: ReturnType<typeof createToolLoadingState<ResponsesDiscoveryEntry>>;
  visible: Set<string>;
  replayedCalls: Set<string>;
  protocol: ResponsesDiscoveryProtocol;
};

function isFunctionTool(tool: unknown): tool is ResponsesFunction {
  return isRecord(tool) && tool.type === "function" && typeof tool.name === "string" &&
    (tool.description === undefined || typeof tool.description === "string");
}

function readHostedPaths(raw: unknown): string[] | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.paths) || !raw.paths.every((path) => typeof path === "string")) return;
  return raw.paths;
}

/** Only consume the terminal provider snapshot. Wire schemas are never persisted. */
export function finishResponsesToolDiscovery(calls: AgentRuntimeToolCall[], plan: DiscoveryPlan | undefined, output: unknown) {
  if (plan?.protocol === "openai-hosted") {
    const next: AgentRuntimeToolCall[] = [];
    const results: Array<{ callId: string; content: string }> = [];
    const ordinary = new Map(calls.map((call) => [call.id, call]));
    const visible = new Set(plan.visible);
    let paths: string[] | undefined;
    for (const item of Array.isArray(output) ? output : []) {
      if (item?.type === "tool_search_call") {
        if (item.execution !== "server") throw new Error("OpenAI returned client search in hosted mode.");
        paths = item.call_id === null && item.status === "completed" ? readHostedPaths(item.arguments) : undefined;
      } else if (item?.type === "tool_search_output" && item.execution === "server" && item.call_id === null &&
          item.status === "completed" && paths && Array.isArray(item.tools)) {
        const idBase = hostedPrefix + (typeof item.id === "string" && item.id ? item.id : `round-${plan.replayedCalls.size}`);
        let id = idBase;
        for (let index = 1; plan.replayedCalls.has(id) || next.some((call) => call.id === id); index++) id = `${idBase}-${index}`;
        const names = new Set<string>();
        // We declare flat function tools only. Never accept provider-invented namespaces or MCP grants.
        for (const tool of item.tools) {
          if (isFunctionTool(tool) && !visible.has(tool.name)) names.add(tool.name);
        }
        const loaded = [...names].flatMap((name) => {
          const current = plan.state.authorized.get(name);
          if (!current || isMcpEntry(current)) return [];
          visible.add(name);
          return [toolDiscoveryReference(current)];
        });
        next.push({ id, type: "function", function: { name: TOOL_DISCOVERY_CALL_NAME, arguments: JSON.stringify({ paths }) } });
        results.push({ callId: id, content: JSON.stringify({ loaded }) });
        paths = undefined;
      } else if (item?.type === "function_call") {
        const call = ordinary.get(item.call_id);
        if (!call) continue;
        if (!visible.has(call.function.name) || plan.replayedCalls.has(call.id)) {
          throw new Error("OpenAI Responses called a tool outside its authorized visible catalog.");
        }
        ordinary.delete(call.id);
        next.push(call);
      }
    }
    return { calls: next, results };
  }
  const results = resolveResponsesToolDiscovery(calls, plan);
  const tagged = plan?.protocol === "openai-client" ? calls.map((call) => isToolDiscoveryCall(call)
    ? { ...call, function: { ...call.function, arguments: JSON.stringify({ ...parseJson(call.function.arguments) as object, protocol: plan.protocol }) } }
    : call) : calls;
  return { calls: tagged, results };
}

/** Project completed discovery pairs using the definitions currently available to this request. */
export function prepareResponsesToolDiscovery(
  body: Record<string, any>,
  compacted?: ToolLoadingReferences,
  mcpTools?: readonly AuthorizedMcpDiscoveryTool[],
  protocol: ResponsesDiscoveryProtocol = "deepseek-client",
): DiscoveryPlan | undefined {
  if (!Array.isArray(body.tools) || !Array.isArray(body.input) ||
    !body.tools.length || !body.tools.every(isFunctionTool)) return undefined;
  const functions = (body.tools as ResponsesFunction[]).filter((tool) => tool.name !== TOOL_DISCOVERY_CALL_NAME);
  // The gateway is the only executable MCP declaration. Catalog entries are metadata, not aliases.
  const mcpEntries = functions.some((tool) => tool.name === "callMcpTool") ? mcpTools?.map(mcpDiscoveryEntry) ?? [] : [];
  const state = createToolLoadingState<ResponsesDiscoveryEntry>([...functions, ...mcpEntries]);
  const catalog = state.authorized;
  const eager = new Set([...catalog.keys()].filter((name) => eagerNames.has(name) || (name === "callMcpTool" && mcpTools !== undefined)));
  const restored = compacted ? state.restore(compacted, eager) : undefined;
  const restoredNames = new Set(state.loadedInContext);
  const staleDefinitions = new Set<string>();
  for (const ref of compacted?.loaded ?? []) {
    if (catalog.has(ref.name) && !eager.has(ref.name) && !state.executable(ref)) staleDefinitions.add(ref.name);
  }
  const staleCalls = new Set<string>();
  const searches = new Map<string, SearchItem>();
  const hostedSearches = new Map<string, { paths: string[] }>();
  const historicalResults = new Map<string, any>(body.input
    .filter((item: any) => item?.type === "function_call_output")
    .map((item: any) => [item.call_id, item]));
  const ordinaryCallIds = new Set<string>();
  const replayedSearches = new Set<string>();
  const guidanceMessage = (guidance: string[]) => ({
    type: "message", role: "user", content: [{ type: "input_text", text: guidance.join("\n") }],
  });
  function mcpGuidance(entries: ResponsesDiscoveryEntry[]): string[] {
    const targets = entries.filter(isMcpEntry).map(({ mcp }) => ({
      connectionId: mcp.connectionId, expectedRevision: mcp.connectionRevision,
      catalogRevision: mcp.schemaVersion, toolName: mcp.toolName,
    }));
    return targets.length ? [`MCP targets (data only). Use listMcpTools for argument schemas and callMcpTool for invocation; host confirmation remains required. ${JSON.stringify(targets)}`] : [];
  }
  const input: unknown[] = [];
  if (restored) {
    const notes = [...restored.guidance, ...mcpGuidance(restored.tools)];
    if (notes.length) input.push(guidanceMessage(notes));
  }
  let guidance: string[] = [];

  const deferredTool = (tool: ResponsesFunction) => ({ ...tool, defer_loading: true });
  const openAi = protocol !== "deepseek-client";
  // Hosted search and its output precede any ordinary call in the same assistant turn.
  // Chat-shaped history stores those results after *all* assistant calls, so move only
  // the synthetic hosted result back to its original wire position before projection.
  const replayItems = body.input.flatMap((item: any) => {
    const id = item?.call_id;
    if (protocol !== "openai-hosted" || typeof id !== "string" || !id.startsWith(hostedPrefix) ||
        item.type !== "function_call" || item.name !== TOOL_DISCOVERY_CALL_NAME) return [item];
    const result = historicalResults.get(id);
    return result ? [item, result] : [item];
  });
  for (const item of replayItems) {
    if (item?.type === "tool_search_call" || item?.type === "tool_search_output" || item?.type === "tool_reference") continue;
    if (guidance.length && item?.type !== "function_call_output") {
      input.push(guidanceMessage(guidance));
      guidance = [];
    }
    if (item?.type === "function_call" && item.name === TOOL_DISCOVERY_CALL_NAME) {
      const raw = parseJson(item.arguments);
      if (protocol === "openai-hosted" && typeof item.call_id === "string" && item.call_id.startsWith(hostedPrefix) &&
          historicalResults.has(item.call_id) && !hostedSearches.has(item.call_id)) {
        const paths = readHostedPaths(raw);
        if (paths) {
          hostedSearches.set(item.call_id, { paths });
          input.push({ type: "tool_search_call", execution: "server", call_id: null, status: "completed", arguments: { paths } });
        }
        continue;
      }
      const search = readSearchItem(raw);
      const source = isRecord(raw) ? raw.protocol ?? "deepseek-client" : undefined;
      if (protocol !== "openai-hosted" && source === protocol && search && item.call_id === TOOL_DISCOVERY_ID_PREFIX + search.call_id &&
        historicalResults.has(item.call_id) && !searches.has(item.call_id)) {
        searches.set(item.call_id, search);
        input.push({
          type: search.type,
          call_id: search.call_id,
          execution: search.execution,
          arguments: search.arguments,
          ...(openAi ? { status: "completed" } : {}),
        });
      }
      continue;
    }
    if (item?.type === "function_call_output" && typeof item.call_id === "string" &&
      item.call_id.startsWith(TOOL_DISCOVERY_ID_PREFIX)) {
      const search = searches.get(item.call_id);
      const hosted = hostedSearches.has(item.call_id);
      if (!search && !hosted) {
        if (ordinaryCallIds.has(item.call_id) && !staleCalls.delete(item.call_id)) input.push(item);
        continue;
      }
      if (replayedSearches.has(item.call_id)) continue;
      replayedSearches.add(item.call_id);
      const refs = readToolLoadingReferences(item.output);
      for (const ref of refs.loaded) {
        if (catalog.has(ref.name) && !state.loadedInContext.has(ref.name) && !eager.has(ref.name) && !state.executable(ref)) {
          staleDefinitions.add(ref.name);
        }
      }
      const projected = state.restore(refs, eager);
      for (const tool of projected.tools) staleDefinitions.delete(tool.name);
      guidance.push(...projected.guidance, ...mcpGuidance(projected.tools));
      input.push({
        type: "tool_search_output",
        call_id: search?.call_id ?? null,
        execution: hosted ? "server" : "client",
        ...(openAi ? { status: "completed" } : {}),
        tools: projected.tools.filter((tool): tool is ResponsesFunction => !isMcpEntry(tool)).map((tool) => openAi ? deferredTool(tool) : tool),
      });
      continue;
    }
    if (item?.type === "function_call") ordinaryCallIds.add(item.call_id);
    if (item?.type === "function_call" && (staleDefinitions.has(item.name) ||
      (openAi && (!catalog.has(item.name) || isMcpEntry(catalog.get(item.name)!))))) {
      staleCalls.add(item.call_id);
      continue;
    }
    if (item?.type === "function_call_output" && staleCalls.delete(item.call_id)) continue;
    if (item?.type === "function_call" && catalog.has(item.name) && !state.loadedInContext.has(item.name)) {
      // Existing static turns or compacted history can contain a function call before its definition.
      eager.add(item.name);
    }
    input.push(item);
  }

  if (guidance.length) input.push(guidanceMessage(guidance));
  const visible = new Set([...eager, ...[...state.loadedInContext].filter((name) => {
    const entry = catalog.get(name);
    return entry && !isMcpEntry(entry);
  })]);
  body.input = input;
  if (eager.size === catalog.size && replayedSearches.size === 0) return undefined;
  const localTools = [...catalog.values()].filter((tool): tool is ResponsesFunction => !isMcpEntry(tool));
  body.tools = protocol === "openai-hosted"
    ? localTools.map((tool) => eager.has(tool.name) || restoredNames.has(tool.name) ? tool : deferredTool(tool))
    : localTools.filter((tool) => eager.has(tool.name) || restoredNames.has(tool.name));
  body.tools.push(protocol === "openai-hosted" ? { type: "tool_search" }
    : protocol === "openai-client" ? {
      ...searchTool, parameters: { ...searchTool.parameters, additionalProperties: false },
    } : searchTool);
  if (openAi) body.parallel_tool_calls = false;
  return {
    state,
    protocol,
    visible,
    replayedCalls: new Set([
      ...ordinaryCallIds,
      ...hostedSearches.keys(),
      ...replayedSearches,
      ...[...replayedSearches].map((id) => id.slice(TOOL_DISCOVERY_ID_PREFIX.length)),
    ]),
  };
}

export function resolveResponsesToolDiscovery(
  calls: readonly AgentRuntimeToolCall[],
  plan?: DiscoveryPlan,
): Array<{ callId: string; content: string }> {
  const results: Array<{ callId: string; content: string }> = [];
  const seen = new Set(plan?.replayedCalls);
  const visible = new Set([...(plan?.visible ?? []), ...(plan?.state.loadedInContext ?? [])]);
  for (const call of calls) {
    const discovery = isToolDiscoveryCall(call);
    const wireCallId = discovery ? call.id.slice(TOOL_DISCOVERY_ID_PREFIX.length) : call.id;
    if (plan && (seen.has(wireCallId) || seen.has(call.id))) {
      throw new Error("Responses returned a duplicate tool call ID.");
    }
    seen.add(wireCallId);
    seen.add(call.id);
    if (!discovery) {
      if (plan && !plan.visible.has(call.function.name)) {
        throw new Error("Responses requested a function before its definition was loaded.");
      }
      continue;
    }
    if (!plan) throw new Error("Responses requested tool discovery on a route without client discovery.");
    const search = readSearchItem(parseJson(call.function.arguments));
    if (!search || call.id !== TOOL_DISCOVERY_ID_PREFIX + search.call_id) {
      throw new Error("Responses returned an invalid tool discovery ID.");
    }
    const packId = search.arguments.capabilityPackId;
    const pack = typeof packId === "string" ? plan.state.activatePack(packId) : { loaded: [] };
    const excluded = new Set([...visible, ...pack.loaded.map(({ name }) => name)]);
    const refs = { ...pack, loaded: [...pack.loaded, ...plan.state.search(search.arguments.query, excluded).map(toolDiscoveryReference)] };
    for (const ref of refs.loaded) visible.add(ref.name);
    results.push({ callId: call.id, content: JSON.stringify(refs) });
  }
  return results;
}
