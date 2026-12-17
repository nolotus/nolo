const CYCLE_GUARD_DEPTH = 16;

function cloneJsonNode(
  value: unknown,
  depth: number,
  ancestors: WeakSet<object> | undefined,
): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== "object") {
    return undefined;
  }

  const nextDepth = depth + 1;
  let activeAncestors = ancestors;
  let tracked = false;
  if (nextDepth > CYCLE_GUARD_DEPTH) {
    if (!activeAncestors) activeAncestors = new WeakSet<object>();
    if (activeAncestors.has(value)) {
      throw new TypeError("Converting circular structure to JSON");
    }
    activeAncestors.add(value);
    tracked = true;
  }

  try {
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
          const cloned = cloneJsonNode(item, nextDepth, activeAncestors);
          out[i] = cloned === undefined ? null : cloned;
        }
      }
      return out;
    }

    const maybeToJson = (value as { toJSON?: () => unknown }).toJSON;
    if (typeof maybeToJson === "function") {
      return cloneJsonNode(maybeToJson.call(value), nextDepth, activeAncestors);
    }

    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const v = record[key];
      if (v === undefined || typeof v === "function" || typeof v === "symbol") {
        continue;
      }
      const cloned = cloneJsonNode(v, nextDepth, activeAncestors);
      if (cloned === undefined) continue;
      if (key === "__proto__") {
        Object.defineProperty(out, "__proto__", {
          value: cloned,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[key] = cloned;
      }
    }
    return out;
  } finally {
    if (tracked) activeAncestors!.delete(value);
  }
}

/**
 * Zero-dependency deep clone with `JSON.parse(JSON.stringify(value))` semantics:
 * - Normalizes `-0` to `0` and non-finite numbers (`NaN`, `±Infinity`) to `null`.
 * - Converts sparse array holes and non-JSON array elements to `null`.
 * - Strips `undefined`, function, and symbol properties from objects.
 * - Invokes `.toJSON()` when present.
 * - Defines own `"__proto__"` keys via `Object.defineProperty` (no prototype pollution).
 * - Throws `TypeError` on cyclic references instead of overflowing the call stack.
 */
export function cloneJsonValue(value: unknown): unknown {
  return cloneJsonNode(value, 0, undefined);
}
