import { isRecord } from "core/isRecord";
import { CAPABILITY_PACKS, expandEnabledPacks } from "../ai/tools/toolPacks";
import { stablePromptCacheKey } from "./promptCacheKey";
import { canonicalizeToolName } from "./toolNameAliases";
import type { AgentRuntimeChatMessage, AgentRuntimeResult, AgentRuntimeToolCall, ToolDiscoveryResult } from "./types";

export const TOOL_DISCOVERY_CALL_NAME = "__nolo_tool_discovery";
export const TOOL_DISCOVERY_ID_PREFIX = "nolo_discovery:";

/**
 * 2A: Single-source-of-truth hot/cold tool layering shared by Anthropic and
 * OpenAI/DeepSeek Responses native tool discovery.
 */
export const HOT_EAGER_TOOL_NAMES: ReadonlySet<string> = new Set([
  "execShell",
  "readFile",
  "writeFile",
  "editFile",
  "globFiles",
  "searchFiles",
  "loadSkill",
  "ask_user",
  "callMcpTool",
  "geminiFlashImage",
]);

export function isHotEagerTool(name: string): boolean {
  const stripped = name.trim().replace(/^functions\./, "").trim();
  if (!stripped) return false;
  return HOT_EAGER_TOOL_NAMES.has(stripped) || HOT_EAGER_TOOL_NAMES.has(canonicalizeToolName(stripped));
}

export type DiscoverableTool = {
  name: string;
  description?: string;
  keywords?: readonly string[];
  category?: string;
  capabilityPackId?: string;
  schemaVersion?: string;
  source?: "mcp";
  connectionId?: string;
  searchName?: string;
};

/** A currently authorized snapshot supplied by the host, never model output or persisted history. */
export type AuthorizedMcpDiscoveryTool = {
  connectionId: string;
  connectionRevision: number;
  toolName: string;
  schemaVersion: string;
  description?: string;
  keywords?: readonly string[];
};

export function mcpDiscoveryEntry(tool: AuthorizedMcpDiscoveryTool) {
  return {
    name: JSON.stringify([tool.connectionId, tool.toolName]),
    description: tool.description,
    searchName: tool.toolName,
    keywords: tool.keywords,
    category: "mcp",
    source: "mcp" as const,
    connectionId: tool.connectionId,
    schemaVersion: tool.schemaVersion,
    mcp: tool,
  };
}

export type ToolDiscoveryReference = { name: string; version: string };

export function toolDiscoveryReference(tool: DiscoverableTool): ToolDiscoveryReference {
  return { name: tool.name, version: tool.schemaVersion ?? stablePromptCacheKey([tool], "schema") };
}

function keywords(value: string): string[] {
  return value
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Catalog order breaks ties. Search receives only the current authorized catalog. */
export function discoverTools<T extends DiscoverableTool>(
  catalog: readonly T[],
  query: string,
  unavailable: ReadonlySet<string> = new Set(),
): T[] {
  const terms = [...new Set(keywords(query))];
  if (terms.length === 0) return [];
  const exact = terms.join(" ");
  return catalog
    .filter((tool) => !unavailable.has(tool.name))
    .map((tool) => {
      const name = keywords(tool.searchName ?? tool.name);
      const packs = CAPABILITY_PACKS.filter((pack) => pack.tools.includes(tool.name));
      const tags = new Set(keywords([
        tool.category, tool.capabilityPackId, ...(tool.keywords ?? []),
        ...packs.flatMap(({ id, description }) => [id, description]),
      ].filter(Boolean).join(" ")));
      const description = new Set(keywords(tool.description ?? ""));
      const score = name.join(" ") === exact
        ? 1000
        : terms.reduce((total, term) => total + (name.includes(term) ? 8 : tags.has(term) ? 4 : description.has(term) ? 1 : 0), 0);
      return { tool, score };
    })
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 5)
    .map(({ tool }) => tool);
}

export type ToolDiscoveryStrategy = "native_deferred" | "dynamic_injection" | "static";

export type NativeToolDiscoveryProtocol = "deepseek-client" | "openai-client" | "openai-hosted" | "anthropic-hosted";

type DiscoveryRoute = {
  optInFlag?: boolean;
  provider: string;
  model: string;
  apiFormat: string;
  endpoint: string;
  openAiSearchMode?: "client" | "hosted";
  supportsDynamicInjection?: boolean;
};

// Restrict to official endpoints. Compatible proxies may implement a different search wire.
export function resolveNativeToolDiscoveryProtocol(route: DiscoveryRoute): NativeToolDiscoveryProtocol | undefined {
  if (!route.optInFlag) return;
  if (route.provider === "deepseek" && route.model === "deepseek-flash" &&
    route.apiFormat === "responses" && route.endpoint === "https://api.deepseek.com/responses") return "deepseek-client";
  if (route.provider === "openai" && route.apiFormat === "responses" && route.endpoint === "https://api.openai.com/v1/responses" &&
    /^gpt-(?:5\.[4-9]|6(?:\.\d+)?)(?:-[a-z0-9]+)*$/.test(route.model)) {
    return route.openAiSearchMode === "hosted" ? "openai-hosted" : "openai-client";
  }
  if (route.provider === "anthropic" && route.apiFormat === "anthropic-messages" && route.endpoint === "https://api.anthropic.com/v1/messages" &&
    /^(?:claude-(?:opus-4-[5-8]|sonnet-4-[56]|haiku-4-5)(?:-\d{8})?|claude-(?:opus-5(?:-5)?|sonnet-5(?:-5)?|haiku-5-5|fable-5(?:-[12])?|mythos-(?:5(?:-[12])?|preview)))$/.test(route.model)) return "anthropic-hosted";
}

/** Only a host with a dynamic adapter wired may opt in to it. */
export function resolveToolDiscoveryStrategy(route: DiscoveryRoute): ToolDiscoveryStrategy {
  if (!route.optInFlag) return "static";
  if (resolveNativeToolDiscoveryProtocol(route)) return "native_deferred";
  return route.supportsDynamicInjection ? "dynamic_injection" : "static";
}

export type ToolLoadingReferences = {
  loaded: ToolDiscoveryReference[];
  packs?: ToolDiscoveryReference[];
};

export function readToolLoadingReferences(content: unknown): ToolLoadingReferences {
  let value: unknown = content;
  if (typeof content === "string") {
    try { value = JSON.parse(content); } catch { value = undefined; }
  }
  const refs = (items: unknown): ToolDiscoveryReference[] => Array.isArray(items)
    ? items.filter((ref): ref is ToolDiscoveryReference =>
        isRecord(ref) && typeof ref.name === "string" && typeof ref.version === "string")
      .map(({ name, version }) => ({ name, version })) : [];
  return isRecord(value) ? { loaded: refs(value.loaded), packs: refs(value.packs) } : { loaded: [] };
}

/** Per request, built only from the host's post-policy catalog. Approval remains at execution. */
export function createToolLoadingState<T extends DiscoverableTool>(authorized: readonly T[]) {
  const catalog = new Map<string, T>();
  const ambiguous = new Set<string>();
  for (const tool of authorized) {
    if (catalog.delete(tool.name)) ambiguous.add(tool.name);
    if (!ambiguous.has(tool.name)) catalog.set(tool.name, tool);
  }
  const loadedInContext = new Set<string>();
  const loadedPacks = new Set<string>();
  function executable(ref: ToolDiscoveryReference): T | undefined {
    const current = catalog.get(ref.name);
    return current && toolDiscoveryReference(current).version === ref.version ? current : undefined;
  }
  function pack(id: string) {
    const entry = CAPABILITY_PACKS.find((candidate) => candidate.id === id);
    if (!entry) return undefined;
    const names = new Set(expandEnabledPacks([id]));
    const tools = [...catalog.values()].filter((tool) => names.has(tool.name));
    if (!tools.length) return undefined;
    const loaded = tools.map(toolDiscoveryReference);
    const ref = { name: id, version: stablePromptCacheKey([entry.description, [...loaded].sort((a, b) => a.name.localeCompare(b.name))], "pack") };
    // Only local usage guidance. Existing promptPatch policy stays in the stable system prompt.
    return { ref, loaded, guidance: `${id}: ${entry.description} Use loadSkill for matching task guidance when available.` };
  }
  return {
    authorized: catalog as ReadonlyMap<string, T>,
    loadedInContext: loadedInContext as ReadonlySet<string>,
    executable,
    search(query: string, unavailable?: ReadonlySet<string>) {
      return discoverTools([...catalog.values()], query, unavailable);
    },
    activatePack(id: string): ToolLoadingReferences {
      const selected = pack(id);
      return selected ? { loaded: selected.loaded, packs: [selected.ref] } : { loaded: [] };
    },
    restore(refs: ToolLoadingReferences, eager: ReadonlySet<string> = new Set()) {
      const tools: T[] = [];
      const guidance: string[] = [];
      for (const ref of refs.loaded) {
        const tool = executable(ref);
        if (!tool || loadedInContext.has(ref.name) || eager.has(ref.name)) continue;
        loadedInContext.add(ref.name);
        tools.push(tool);
      }
      for (const ref of refs.packs ?? []) {
        if (loadedPacks.has(ref.name)) continue;
        const selected = pack(ref.name);
        if (selected?.ref.version !== ref.version) continue;
        if (!selected.loaded.every((tool) => loadedInContext.has(tool.name) || eager.has(tool.name))) continue;
        loadedPacks.add(ref.name);
        guidance.push(selected.guidance);
      }
      return { tools, guidance };
    },
  };
}

/** Extract only completed, paired discovery results from the compacted prefix. */
export function collectToolLoadingReferences(history: AgentRuntimeChatMessage[]): ToolLoadingReferences {
  const loaded = new Map<string, ToolDiscoveryReference>();
  const packs = new Map<string, ToolDiscoveryReference>();
  let paired = new Set<string>();
  for (const message of history) {
    if (message.role !== "tool") {
      paired = new Set(message.tool_calls?.filter(isToolDiscoveryCall).map(({ id }) => id));
    } else if (message.tool_call_id && paired.delete(message.tool_call_id)) {
      const refs = readToolLoadingReferences(message.content);
      for (const ref of refs.loaded) loaded.set(ref.name, ref);
      for (const ref of refs.packs ?? []) packs.set(ref.name, ref);
    }
  }
  return { loaded: [...loaded.values()], ...(packs.size ? { packs: [...packs.values()] } : {}) };
}

/** Hosted requests cannot authorize a local catalog. Never forward client discovery artifacts. */
export function projectStaticToolDiscoveryBody(body: Record<string, any>): Record<string, any> {
  const isNativeSearch = (item: any) => item?.type === "tool_search_call" || item?.type === "tool_search_output" || item?.type === "tool_reference";
  let projected = body;
  if (Array.isArray(body.input)) {
    const bridgeIds = new Set(body.input.filter((item: any) =>
      item?.type === "function_call" && item.name === TOOL_DISCOVERY_CALL_NAME).map((item: any) => item.call_id));
    const input = body.input.filter((item: any) => !isNativeSearch(item) &&
      !((item?.type === "function_call" || item?.type === "function_call_output") && bridgeIds.has(item.call_id)));
    if (input.length !== body.input.length) projected = { ...projected, input };
  }
  if (Array.isArray(body.messages)) {
    const messages = filterToolDiscoveryHistory(body.messages);
    if (messages !== body.messages) projected = { ...projected, messages };
  }
  if (Array.isArray(body.tools)) {
    const tools = body.tools.filter((tool: any) => tool?.type !== "tool_search" && !/^tool_search_tool_/.test(tool?.type ?? "") &&
      (tool?.function?.name ?? tool?.name) !== TOOL_DISCOVERY_CALL_NAME);
    if (tools.length !== body.tools.length) projected = { ...projected, tools };
  }
  const choice = body.tool_choice;
  if (choice?.type === "tool_search" || (choice?.function?.name ?? choice?.name) === TOOL_DISCOVERY_CALL_NAME) {
    projected = { ...projected, tool_choice: undefined };
  }
  return projected;
}

export function isToolDiscoveryCall(call: AgentRuntimeToolCall): boolean {
  return call?.function?.name === TOOL_DISCOVERY_CALL_NAME;
}

export function splitHostedToolDiscovery(
  calls: AgentRuntimeToolCall[],
  results: ToolDiscoveryResult[],
): { calls: AgentRuntimeToolCall[]; results: ToolDiscoveryResult[]; completed?: AgentRuntimeResult["completedToolDiscovery"] } {
  if (!results.length || calls.some((call) => !isToolDiscoveryCall(call))) return { calls, results };
  const contentById = new Map(results.map(({ callId, content }) => [callId, content]));
  const completed = calls.map((call) => {
    const content = contentById.get(call.id);
    if (content === undefined) throw new Error("Hosted tool discovery is missing its result.");
    return { call, content };
  });
  return { calls: [], results: [], completed };
}

/** Keep discovery pairs only on their own transport and only inside one assistant tool round. */
export function filterToolDiscoveryHistory(
  messages: AgentRuntimeChatMessage[],
  retainPaired = false,
): AgentRuntimeChatMessage[] {
  let changed = false;
  const output: AgentRuntimeChatMessage[] = [];
  let paired = new Set<string>();
  let ordinaryPrefixedCalls = new Set<string>();
  for (const [index, message] of messages.entries()) {
    if (message.role === "tool") {
      const id = message.tool_call_id;
      if (typeof id === "string" && id.startsWith(TOOL_DISCOVERY_ID_PREFIX) &&
        !paired.delete(id) && !ordinaryPrefixedCalls.has(id)) {
        changed = true;
        continue;
      }
    } else {
      paired = new Set();
      ordinaryPrefixedCalls = new Set();
      const calls = message.role === "assistant" && Array.isArray(message.tool_calls) ? message.tool_calls : [];
      for (const call of calls) {
        if (typeof call?.id === "string" && call.id.startsWith(TOOL_DISCOVERY_ID_PREFIX) &&
          !isToolDiscoveryCall(call)) ordinaryPrefixedCalls.add(call.id);
      }
      if (calls.some(isToolDiscoveryCall)) {
        if (retainPaired) {
          const counts = new Map<string, number>();
          for (const call of calls) {
            if (typeof call?.id === "string") counts.set(call.id, (counts.get(call.id) ?? 0) + 1);
          }
          for (let next = index + 1; messages[next]?.role === "tool"; next++) {
            const id = messages[next]?.tool_call_id;
            if (typeof id === "string" && id.startsWith(TOOL_DISCOVERY_ID_PREFIX) && counts.get(id) === 1) paired.add(id);
          }
        }
        const remaining = calls.filter((call) => !isToolDiscoveryCall(call) || paired.has(call.id));
        if (remaining.length !== calls.length) {
          changed = true;
          const { tool_calls, ...rest } = message;
          if (remaining.length) output.push({ ...rest, tool_calls: remaining });
          else if (message.content) output.push(rest);
          continue;
        }
      }
    }
    output.push(message);
  }
  return changed ? output : messages;
}
