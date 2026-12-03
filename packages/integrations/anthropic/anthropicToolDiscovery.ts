import { isRecord } from "core/isRecord";
import {
  createToolLoadingState, readToolLoadingReferences, toolDiscoveryReference,
  TOOL_DISCOVERY_CALL_NAME, TOOL_DISCOVERY_ID_PREFIX, type ToolLoadingReferences,
} from "../../agent-runtime/toolDiscovery";
import type { AgentRuntimeToolCall } from "../../agent-runtime/types";

const searchName = "tool_search_tool_bm25";
const searchType = "tool_search_tool_bm25_20251119";
const bridgePrefix = `${TOOL_DISCOVERY_ID_PREFIX}anthropic:`;
const isEager = (name: string) => name === "loadSkill" || name === "ask_user" || name === "callMcpTool";

type AnthropicTool = { name: string; input_schema: object; description?: string; defer_loading?: boolean };
/** In-memory provenance from the Messages builder; never serialized as a wire field. */
export const ANTHROPIC_FOLDED_USER_CONTENT = Symbol("anthropic-folded-user-content");
type Block = Record<string, any> & { [ANTHROPIC_FOLDED_USER_CONTENT]?: Block[] };
type Search = { type: "server_tool_use"; id: string; name: typeof searchName; input: { query: string; limit?: number } };

function searchUse(value: unknown): Search | undefined {
  if (!isRecord(value) || value.type !== "server_tool_use" || value.name !== searchName ||
      typeof value.id !== "string" || !value.id.startsWith("srvtoolu_") || !isRecord(value.input) ||
      typeof value.input.query !== "string") return;
  return { type: "server_tool_use", id: value.id, name: searchName, input: {
    query: value.input.query, ...(Number.isSafeInteger(value.input.limit) && typeof value.input.limit === "number" ? { limit: value.input.limit } : {}),
  } };
}

function resultBlock(id: string, names: string[], errorCode?: string) {
  return { type: "tool_search_tool_result", tool_use_id: id, content: errorCode
    ? { type: "tool_search_tool_result_error", error_code: errorCode }
    : { type: "tool_search_tool_search_result", tool_references: names.map((name) => ({ type: "tool_reference", tool_name: name })) } };
}

const errorCodes = new Set(["invalid_tool_input", "unavailable", "too_many_requests", "execution_time_exceeded"]);
function searchError(value: unknown) {
  return typeof value === "string" && errorCodes.has(value) ? value : undefined;
}

/** Operates on the Messages projection of the host's current post-policy tool bundle. */
export function prepareAnthropicToolDiscovery(body: Record<string, any>, compacted?: ToolLoadingReferences,
  responsesVersions?: ReadonlyMap<string, string>) {
  const declarations = body.tools ?? [];
  if (!Array.isArray(body.messages) || !Array.isArray(declarations) ||
      !declarations.every((tool: Block) => typeof tool?.name === "string" && isRecord(tool.input_schema))) return;
  const tools: AnthropicTool[] = declarations.filter((tool: Block) => tool.name !== TOOL_DISCOVERY_CALL_NAME);
  const state = createToolLoadingState(tools.map((tool) => {
    const { cache_control: _cache, defer_loading: _defer, ...schema } = tool as AnthropicTool & Block;
    return schema as AnthropicTool;
  }));
  const restored = new Set(compacted ? state.restore(compacted).tools.map((tool) => tool.name) : []);
  const deferred = new Set([...state.authorized.keys()].filter((name) => !isEager(name) && !restored.has(name)));
  const visible = new Set(restored);
  const canSearch = [...state.authorized.keys()].some((name) => !isEager(name));
  const stale = new Set((compacted?.loaded ?? []).filter((ref) =>
    !state.executable(ref) && responsesVersions?.get(ref.name) !== ref.version).map((ref) => ref.name));

  const results = new Map<string, Block>();
  const bridgeIds = new Set<string>(body.messages.flatMap((message: Block) => message.content
    .filter((block: Block) => block.type === "tool_use" && block.name === TOOL_DISCOVERY_CALL_NAME)
    .map((block: Block) => block.id)));
  const seenSearches = new Set<string>();
  const strippedCalls = new Set<string>();
  for (const message of body.messages) {
    if (message.role !== "user") continue;
    for (const block of message.content) {
      if (block.type === "tool_result" && typeof block.tool_use_id === "string") results.set(block.tool_use_id, block);
    }
  }
  body.messages = body.messages.flatMap((message: Block) => {
    const content = message.content.flatMap((block: Block) => {
      if (block.type === "tool_use" && block.name === TOOL_DISCOVERY_CALL_NAME) {
        const result = results.get(block.id);
        if (!result) return [];
        const text = Array.isArray(result.content) ? result.content[0]?.text : result.content;
        const refs = readToolLoadingReferences(text);
        const search = searchUse(block.input);
        const sameWire = search && block.id === bridgePrefix + search.id;
        // Foreign discovery is never put on the wire, but its versioned provenance can
        // still tell us not to replay an ordinary call made against a stale schema.
        for (const ref of refs.loaded) {
          if (state.executable(ref) || (!sameWire && responsesVersions?.get(ref.name) === ref.version)) stale.delete(ref.name);
          else stale.add(ref.name);
        }
        if (!canSearch || !sameWire || seenSearches.has(search.id)) return [];
        seenSearches.add(search.id);
        let metadata: Block = {};
        try { metadata = JSON.parse(text) ?? {}; } catch { /* invalid references are empty */ }
        const error = searchError(metadata.errorCode);
        const names = error ? [] : [...new Set(refs.loaded.flatMap((ref) => {
          const current = state.executable(ref);
          if (!current || !deferred.has(current.name)) return [];
          visible.add(current.name);
          return [current.name];
        }))];
        return [search, resultBlock(search.id, names, error)];
      }
      if (block.type === "tool_use") {
        if (!state.authorized.has(block.name) || stale.has(block.name) || !results.has(block.id)) {
          strippedCalls.add(block.id);
          return [];
        }
        // Static and foreign histories have no Anthropic reference. Preserve the
        // authorized pair and include an eager declaration, not a fabricated reference.
        if (!visible.has(block.name)) deferred.delete(block.name);
      }
      if (block.type === "tool_result" && (strippedCalls.has(block.tool_use_id) ||
        bridgeIds.has(block.tool_use_id))) {
        // Restore only blocks recorded as separate user input by the builder.
        // With no provenance, drop the entire tool result rather than guess.
        return block[ANTHROPIC_FOLDED_USER_CONTENT] ?? [];
      }
      if (block.type === "server_tool_use" || block.type === "tool_search_tool_result" || block.type === "tool_reference") return [];
      // Cache breakpoints inside history move as its tail changes. Keep the tools/system prefix instead.
      const { cache_control: _cache, ...stable } = block;
      return [stable];
    });
    return content.length ? [{ ...message, content }] : [];
  }).reduce((messages: Block[], message: Block) => {
    const last = messages.at(-1);
    if (last?.role === message.role) last!.content.push(...message.content);
    else messages.push(message);
    return messages;
  }, []);
  body.tools = [...state.authorized.values()].map((tool) => {
    const { cache_control: _cache, schemaVersion: _version, ...wire } = tool as AnthropicTool & Block;
    return deferred.has(tool.name) ? { ...wire, defer_loading: true } : wire;
  });
  if (canSearch) body.tools.push({ type: searchType, name: searchName });
  if (body.tools.length === 0) delete body.tools;
  // Even on static fallback the response must be checked against this catalog.
  return { state, deferred, visible, canSearch, replayedSearches: seenSearches };
}

type Plan = NonNullable<ReturnType<typeof prepareAnthropicToolDiscovery>>;

/** Extract only completed, paired server searches, in order with ordinary calls. */
export function resolveAnthropicToolDiscovery(content: unknown, calls: AgentRuntimeToolCall[], plan: Plan) {
  const nativeCalls = new Map(calls.map((call) => [call.id, call]));
  const toolCalls: AgentRuntimeToolCall[] = [];
  const results: Array<{ callId: string; content: string }> = [];
  const pending = new Map<string, Search>();
  const seen = new Set(plan.replayedSearches);
  const visible = new Set(plan.visible);
  for (const block of Array.isArray(content) ? content : []) {
    const use = searchUse(block);
    if (block?.type === "server_tool_use" && (!plan.canSearch || !use || seen.has(use.id))) {
      throw new Error("Anthropic Messages returned an invalid or duplicate server_tool_use.");
    }
    if (use) {
      pending.set(use.id, use);
      seen.add(use.id);
    } else if (block?.type === "tool_search_tool_result") {
      const search = pending.get(block.tool_use_id);
      if (!search) throw new Error("Anthropic Messages returned an unpaired tool_search_tool_result.");
      pending.delete(search.id);
      const output = block.content;
      const errorCode = output?.type === "tool_search_tool_result_error" ? searchError(output.error_code) : undefined;
      if (!errorCode && (output?.type !== "tool_search_tool_search_result" || !Array.isArray(output.tool_references))) {
        throw new Error("Anthropic Messages returned an invalid tool_search_tool_result.");
      }
      const names = new Set<string>();
      const refs = output?.type === "tool_search_tool_search_result" && Array.isArray(output.tool_references)
        ? output.tool_references : [];
      for (const ref of refs) {
        if (ref?.type === "tool_reference" && plan.deferred.has(ref.tool_name)) names.add(ref.tool_name);
      }
      const loaded = [...names].flatMap((name) => {
        const tool = plan.state.authorized.get(name);
        if (!tool) return [];
        visible.add(name);
        return [toolDiscoveryReference(tool)];
      });
      const id = bridgePrefix + search.id;
      toolCalls.push({ id, type: "function", function: { name: TOOL_DISCOVERY_CALL_NAME, arguments: JSON.stringify(search) } });
      results.push({ callId: id, content: JSON.stringify({ loaded, ...(errorCode ? { errorCode } : {}) }) });
    } else if (block?.type === "tool_use") {
      const call = nativeCalls.get(block.id);
      if (!call || !isRecord(block.input)) throw new Error("Anthropic Messages returned an incomplete tool_use.");
      nativeCalls.delete(block.id);
      const name = call.function.name;
      if (!plan.state.authorized.has(name) || (plan.deferred.has(name) && !visible.has(name))) {
        throw new Error("Anthropic Messages called a tool outside its authorized visible catalog.");
      }
      toolCalls.push(call);
    }
  }
  if (pending.size) throw new Error("Anthropic Messages returned an unpaired server_tool_use.");
  return { toolCalls, results };
}
