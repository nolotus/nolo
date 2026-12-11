const CYCLE_GUARD_DEPTH = 16;
const CYCLE_DETECTED = Symbol("clonePlainValue.cycle");

function cloneNode(
  value: unknown,
  depth: number,
  ancestors: WeakSet<object> | undefined,
): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      return structuredClone(value);
    }
    return value;
  }

  if (Array.isArray(value)) {
    const nextDepth = depth + 1;
    let activeAncestors = ancestors;
    let tracked = false;
    if (nextDepth > CYCLE_GUARD_DEPTH) {
      if (!activeAncestors) activeAncestors = new WeakSet<object>();
      if (activeAncestors.has(value)) throw CYCLE_DETECTED;
      activeAncestors.add(value);
      tracked = true;
    }
    try {
      const len = value.length;
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        if (Object.hasOwn(value, i)) {
          out[i] = cloneNode(value[i], nextDepth, activeAncestors);
        }
      }
      return out;
    } finally {
      if (tracked) activeAncestors!.delete(value);
    }
  }

  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const nextDepth = depth + 1;
    let activeAncestors = ancestors;
    let tracked = false;
    if (nextDepth > CYCLE_GUARD_DEPTH) {
      if (!activeAncestors) activeAncestors = new WeakSet<object>();
      if (activeAncestors.has(value)) throw CYCLE_DETECTED;
      activeAncestors.add(value);
      tracked = true;
    }
    try {
      const out: Record<string, unknown> = proto === null ? Object.create(null) : {};
      const keys = Object.keys(value);
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const cloned = cloneNode(
          (value as Record<string, unknown>)[key],
          nextDepth,
          activeAncestors,
        );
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

  if (proto === Date.prototype && value instanceof Date) {
    return new Date(value.getTime());
  }
  if (proto === Uint8Array.prototype && value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  return structuredClone(value);
}

/**
 * Zero-dependency deep clone for plain runtime payloads matching `structuredClone`
 * semantics, with automatic fallback to `structuredClone` for cyclic graphs and
 * exotic built-ins.
 */
export function clonePlainValue<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    if (typeof value === "function" || typeof value === "symbol") {
      return structuredClone(value);
    }
    return value;
  }
  try {
    return cloneNode(value, 0, undefined) as T;
  } catch (error) {
    if (error === CYCLE_DETECTED) {
      return structuredClone(value);
    }
    throw error;
  }
}
