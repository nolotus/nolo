/**
 * Fast deep clone for plain JSON-like runtime payloads (tickets, recovery
 * records, creation plans, read policies, bindings, arrays, primitives).
 *
 * Semantics intentionally match `structuredClone` for plain data:
 * - Preserves `undefined` own properties (unlike `JSON.parse(JSON.stringify)`).
 * - Does NOT invoke `.toJSON()`.
 * - Preserves `Object.create(null)` null-prototype objects.
 * - Defines own `"__proto__"` properties via `Object.defineProperty` (never mutates prototypes).
 * - Preserves sparse array holes and exact array lengths.
 * - Throws `DataCloneError` via `structuredClone` for non-cloneable `function` and `symbol` values.
 * - Clones `Date` and plain `Uint8Array` directly; delegates exotic built-ins
 *   (`Map`, `Set`, `RegExp`, `Error`, `ArrayBuffer`, other TypedArrays, class
 *   instances) and cyclic object graphs to `structuredClone`.
 * - Activates ancestor `WeakSet` cycle tracking only beyond recursion depth 16,
 *   so hot shallow/medium payloads incur zero `WeakSet` allocation overhead.
 */

const CYCLE_TRACKING_DEPTH = 16;
const CYCLE_DETECTED = Symbol("clonePlainValue.cycle");

function cloneInner(value: unknown, depth: number, seen: WeakSet<object> | undefined): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      return structuredClone(value);
    }
    return value;
  }

  let activeSeen = seen;
  if (activeSeen !== undefined) {
    if (activeSeen.has(value)) {
      throw CYCLE_DETECTED;
    }
  } else if (depth > CYCLE_TRACKING_DEPTH) {
    activeSeen = new WeakSet<object>();
  }

  const nextDepth = depth + 1;

  if (Array.isArray(value)) {
    if (activeSeen !== undefined) activeSeen.add(value);
    const len = value.length;
    const out = new Array(len);
    for (let i = 0; i < len; i++) {
      if (Object.hasOwn(value, i)) {
        out[i] = cloneInner(value[i], nextDepth, activeSeen);
      }
    }
    if (activeSeen !== undefined) activeSeen.delete(value);
    return out;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    if (activeSeen !== undefined) activeSeen.add(value);
    const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const cloned = cloneInner(record[key], nextDepth, activeSeen);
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
    if (activeSeen !== undefined) activeSeen.delete(value);
    return out;
  }

  if (proto === Date.prototype && value instanceof Date) {
    return new Date(value.getTime());
  }

  if (proto === Uint8Array.prototype) {
    return new Uint8Array(value as Uint8Array);
  }

  return structuredClone(value);
}

export function clonePlainValue<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      return structuredClone(value);
    }
    return value;
  }
  try {
    return cloneInner(value, 0, undefined) as T;
  } catch (error) {
    if (error === CYCLE_DETECTED) {
      return structuredClone(value);
    }
    throw error;
  }
}
