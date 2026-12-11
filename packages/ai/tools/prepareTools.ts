import i18n from "app/i18n/runtime";
import { toolRegistry } from ".";
import { canonicalizeToolNames } from "./toolNameAliases";
import {
  buildManageMemoryFunctionSchema,
  LEGACY_MEMORY_TOOL_NAMES,
  resolveAllowedManageMemoryActions,
  shouldConsolidateMemoryTools,
} from "./manageMemoryToolSchema";
import { sanitizeToolForProvider } from "./toolSchemaCompatibility";

/** Per (language, toolName) translated function schema — avoids re-walking i18n on every turn. */
const translatedFunctionCache = new Map<string, any>();
const TRANSLATED_FUNCTION_CACHE_LIMIT = 512;
/** Per (language, provider, disabled, toolNames) full prepareTools result. */
const prepareToolsResultCache = new Map<string, any[]>();
const PREPARE_TOOLS_CACHE_LIMIT = 128;
/** 已 warn 过的未知工具名——prepareTools 每 turn 都会调用，去重避免刷屏。 */
const warnedUnknownToolNames = new Set<string>();
const WARNED_UNKNOWN_TOOL_NAMES_LIMIT = 512;

function getTranslation(keys: string[], defaultVal: string): string {
  for (const key of keys) {
    if (i18n.exists(key)) {
      return i18n.t(key);
    }
    const aiKey = key.startsWith("ai:") ? key : `ai:${key}`;
    if (i18n.exists(aiKey)) {
      return i18n.t(aiKey);
    }
  }
  return defaultVal;
}

function cloneJsonValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      if (!(i in value)) {
        out[i] = null;
        continue;
      }
      const item = value[i];
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        out[i] = null;
      } else {
        const cloned = cloneJsonValue(item);
        out[i] = cloned === undefined ? null : cloned;
      }
    }
    return out;
  }
  if (typeof value === "object") {
    const maybeToJson = (value as { toJSON?: () => unknown }).toJSON;
    if (typeof maybeToJson === "function") {
      return cloneJsonValue(maybeToJson.call(value));
    }
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      const v = record[key];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
      const cloned = cloneJsonValue(v);
      if (cloned === undefined) continue;
      if (key === "__proto__") {
        Object.defineProperty(out, key, { value: cloned, enumerable: true, writable: true, configurable: true });
      } else {
        out[key] = cloned;
      }
    }
    return out;
  }
  return undefined;
}

export function translateSchema(schema: any): any {
  if (!schema || typeof schema !== "object") return schema;

  const nextSchema = cloneJsonValue(schema) as any;
  const toolName = nextSchema.name;
  if (!toolName) return nextSchema;

  const walk = (node: any, path: string) => {
    if (!node || typeof node !== "object") return;

    if (typeof node.description === "string") {
      const keysToTry = [
        `${path}.description`,
        `${path}.desc`,
        path,
        node.description,
      ];
      node.description = getTranslation(keysToTry, node.description);
    }

    if (node.parameters && typeof node.parameters === "object") {
      walk(node.parameters, path);
    }

    if (node.properties && typeof node.properties === "object") {
      for (const [key, child] of Object.entries(node.properties)) {
        const nextPath = path.endsWith(".params")
          ? `${path}.${key}`
          : `${path}.params.${key}`;
        walk(child, nextPath);
      }
    }

    if (node.items && typeof node.items === "object") {
      walk(node.items, path);
    }

    const compositions = ["anyOf", "oneOf", "allOf"] as const;
    for (const comp of compositions) {
      if (Array.isArray(node[comp])) {
        node[comp].forEach((child: any, idx: number) => {
          const suffix =
            child.type === "string"
              ? "stringDesc"
              : child.type === "object"
                ? "objectDesc"
                : `${idx}`;
          walk(child, `${path}.${suffix}`);
        });
      }
    }
  };

  walk(nextSchema, `tools.${toolName}`);
  return nextSchema;
}

function currentI18nLanguage(): string {
  return typeof i18n.language === "string" ? i18n.language : "";
}

function translateSchemaCached(schema: any, variantKey?: string): any {
  if (!schema || typeof schema !== "object") return schema;
  const toolName = typeof schema.name === "string" ? schema.name : "";
  if (!toolName) return translateSchema(schema);

  const cacheKey = variantKey
    ? `${currentI18nLanguage()}\0${toolName}\0${variantKey}`
    : `${currentI18nLanguage()}\0${toolName}`;
  const hit = translatedFunctionCache.get(cacheKey);
  if (hit) {
    translatedFunctionCache.delete(cacheKey);
    translatedFunctionCache.set(cacheKey, hit);
    return hit;
  }

  const translated = translateSchema(schema);
  if (translatedFunctionCache.size >= TRANSLATED_FUNCTION_CACHE_LIMIT) {
    const oldestKey = translatedFunctionCache.keys().next().value;
    if (oldestKey !== undefined) {
      translatedFunctionCache.delete(oldestKey);
    }
  }
  translatedFunctionCache.set(cacheKey, translated);
  return translated;
}

function buildPrepareToolsCacheKey(
  toolNames: string[],
  disabledToolNames: string[],
  provider: string | undefined,
  selectableRuntimeCount?: number,
): string {
  return [
    currentI18nLanguage(),
    provider ?? "",
    selectableRuntimeCount !== undefined ? String(selectableRuntimeCount) : "",
    disabledToolNames.join("\x1f"),
    toolNames.join("\x1f"),
  ].join("\0");
}

function rememberPrepareToolsResult(key: string, value: any[]) {
  if (prepareToolsResultCache.size >= PREPARE_TOOLS_CACHE_LIMIT) {
    const oldest = prepareToolsResultCache.keys().next().value;
    if (oldest !== undefined) {
      prepareToolsResultCache.delete(oldest);
    }
  }
  prepareToolsResultCache.set(key, value);
}

/**
 * Build OpenAI-style tool definitions for the given tool names.
 *
 * Results are cached per (language, provider, disabled set, ordered names) so the
 * streamAgentChatTurn / agent-loop hot path does not re-deep-clone and re-translate
 * schemas on every request or loop iteration.
 */
export const prepareTools = (
  toolNames: string[],
  options?: {
    provider?: string;
    disabledToolNames?: string[];
    runtimeCatalog?: { selectableCount: number } | null;
    selectableRuntimeCount?: number | null;
  },
) => {
  const disabledList = canonicalizeToolNames(options?.disabledToolNames ?? []);
  const disabledToolNames = new Set(disabledList);
  const selectableCount =
    typeof options?.selectableRuntimeCount === "number"
      ? options.selectableRuntimeCount
      : typeof options?.runtimeCatalog?.selectableCount === "number"
        ? options.runtimeCatalog.selectableCount
        : undefined;

  const canonicalNames = canonicalizeToolNames(toolNames)
    .filter((toolName) => !disabledToolNames.has(toolName))
    .filter(
      (toolName) =>
        !(selectableCount !== undefined && selectableCount <= 1 && toolName === "listRuntimes"),
    );
  const cacheKey = buildPrepareToolsCacheKey(
    canonicalNames,
    disabledList,
    options?.provider,
    selectableCount,
  );
  const cached = prepareToolsResultCache.get(cacheKey);
  if (cached) {
    // Refresh LRU order on hit.
    prepareToolsResultCache.delete(cacheKey);
    prepareToolsResultCache.set(cacheKey, cached);
    // Shallow-copy the array so callers cannot poison the cache via push/splice.
    return cached.slice();
  }

  const consolidateMemory = shouldConsolidateMemoryTools(canonicalNames, disabledToolNames);
  const allowedMemoryActions = consolidateMemory
    ? resolveAllowedManageMemoryActions(canonicalNames, disabledToolNames)
    : [];
  const legacyMemorySet = new Set<string>(LEGACY_MEMORY_TOOL_NAMES);
  let emittedManageMemory = false;
  const effectiveNames: string[] = [];
  for (const toolName of canonicalNames) {
    if (consolidateMemory && (toolName === "manageMemory" || legacyMemorySet.has(toolName))) {
      if (!emittedManageMemory && allowedMemoryActions.length > 0) {
        effectiveNames.push("manageMemory");
        emittedManageMemory = true;
      }
      continue;
    }
    effectiveNames.push(toolName);
  }

  const prepared = effectiveNames
    .map((toolName: string) => {
      if (toolName === "manageMemory" && consolidateMemory && allowedMemoryActions.length > 0) {
        const regTool = toolRegistry.manageMemory;
        if (!regTool) return regTool;
        const narrowedSchema = buildManageMemoryFunctionSchema({ actions: allowedMemoryActions });
        return {
          ...regTool,
          function: translateSchemaCached(narrowedSchema, allowedMemoryActions.join(",")),
        };
      }
      const regTool = toolRegistry[toolName];
      if (!regTool) {
        // 未知/已废弃工具名（如改名后的历史遗留配置）被静默忽略。
        // 每名字只 warn 一次，让这类配置问题可见而不刷屏。
        if (!warnedUnknownToolNames.has(toolName)) {
          if (warnedUnknownToolNames.size >= WARNED_UNKNOWN_TOOL_NAMES_LIMIT) {
            const oldestName = warnedUnknownToolNames.keys().next().value;
            if (oldestName !== undefined) {
              warnedUnknownToolNames.delete(oldestName);
            }
          }
          warnedUnknownToolNames.add(toolName);
          console.warn(
            `[prepareTools] unknown tool name "${toolName}" ignored (not in toolRegistry); likely stale agent config from a renamed/deprecated tool.`,
          );
        }
        return regTool;
      }
      return {
        ...regTool,
        function: translateSchemaCached(regTool.function),
      };
    })
    .map((tool) => sanitizeToolForProvider(tool, options?.provider))
    .filter(Boolean);

  rememberPrepareToolsResult(cacheKey, prepared);
  return prepared.slice();
};

/** Test-only: drop prepareTools caches between cases. */
export const __clearPrepareToolsCacheForTests = () => {
  translatedFunctionCache.clear();
  prepareToolsResultCache.clear();
  warnedUnknownToolNames.clear();
};

export const __getPrepareToolsCacheSizesForTests = () => ({
  translatedFunctions: translatedFunctionCache.size,
  prepareResults: prepareToolsResultCache.size,
  warnedUnknownTools: warnedUnknownToolNames.size,
});
