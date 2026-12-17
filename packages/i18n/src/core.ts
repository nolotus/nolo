// Zero-dependency fast i18n engine (@nolo/i18n).
// - Adaptive WeakMap flat-slot cache (FLATTEN_MISS_THRESHOLD = 12)
// - Lazy zero-AST {{var}} descriptor compilation
// - Cached native Intl.PluralRules for full CLDR plural support (fast path for EN/DE/CJK)
// - Zero-dep injection-safe <tag>...</tag> rich-text formatting via t.rich()
// - Prototype-pollution & Object.prototype DoS hardened (null-prototype store)

import type {
  MessageDictionary,
  MessageKey,
  RichNodeWrapper,
  RichValues,
} from "./types";

export type ResourceKey = string | Record<string, unknown>;
export type ResourceLanguage = Record<string, ResourceKey>;
export type Resource = Record<string, ResourceLanguage>;

export type FallbackLng =
  | false
  | string
  | readonly string[]
  | Record<string, readonly string[]>;

export interface TOptions {
  ns?: string | readonly string[];
  lng?: string;
  defaultValue?: string;
  count?: number;
  returnObjects?: boolean;
  keyPrefix?: string;
  fallbackLng?: FallbackLng;
  [key: string]: unknown;
}

export interface TFunction<_Ns = unknown, _KPrefix = unknown> {
  (key: string | readonly string[], options: TOptions & { returnObjects: true }): any;
  (
    key: string | readonly string[],
    defaultValue: string,
    options: TOptions & { returnObjects: true },
  ): any;
  (key: string | readonly string[], options?: TOptions | string): string;
  (key: string | readonly string[], defaultValue: string, options?: TOptions): string;
  rich?: <TNode = unknown>(
    key: string,
    tags: RichValues<TNode>,
    options?: TOptions,
    wrapNode?: RichNodeWrapper<TNode>,
  ) => string | (string | TNode)[];
}

export interface TypedTFunction<TMessages extends MessageDictionary> {
  (key: MessageKey<TMessages> | (string & {}), options?: TOptions | string): string;
  (
    key: MessageKey<TMessages> | (string & {}),
    defaultValue: string,
    options?: TOptions,
  ): string;
  rich<TNode = unknown>(
    key: MessageKey<TMessages> | (string & {}),
    tags: RichValues<TNode>,
    options?: TOptions,
  ): string | (string | TNode)[];
}

export interface InitOptions {
  lng?: string;
  fallbackLng?: FallbackLng;
  ns?: string | readonly string[];
  defaultNS?: string | readonly string[];
  fallbackNS?: string | readonly string[] | false;
  resources?: Resource;
  interpolation?: { escapeValue?: boolean; [key: string]: unknown };
  react?: { useSuspense?: boolean; [key: string]: unknown };
  initAsync?: boolean;
  returnEmptyString?: boolean;
  returnNull?: boolean;
  wrapRichNode?: RichNodeWrapper;
  [key: string]: unknown;
}

export interface ThirdPartyModule {
  type: "3rdParty";
  init(instance: I18nInstance): void;
}

export interface I18nInstance {
  language: string;
  resolvedLanguage: string | undefined;
  languages: string[];
  isInitialized: boolean;
  options: InitOptions;
  store: { data: Resource };
  services: Record<string, unknown>;
  t: TFunction;
  init(options?: InitOptions): Promise<TFunction>;
  use(module: ThirdPartyModule | Record<string, unknown>): I18nInstance;
  changeLanguage(lng?: string): Promise<TFunction>;
  addResourceBundle(
    lng: string,
    ns: string,
    resources: unknown,
    deep?: boolean,
    overwrite?: boolean,
  ): I18nInstance;
  removeResourceBundle(lng: string, ns: string): I18nInstance;
  hasResourceBundle(lng: string, ns: string): boolean;
  getResourceBundle(lng: string, ns: string): Record<string, unknown> | undefined;
  getFixedT(
    lng?: string | readonly string[] | null,
    ns?: string | readonly string[] | null,
    keyPrefix?: string,
  ): TFunction;
  cloneInstance(options?: InitOptions & { forkResourceStore?: boolean }): I18nInstance;
  createInstance(options?: InitOptions): I18nInstance;
  exists(key: string | readonly string[], options?: TOptions): boolean;
  on(event: string, listener: (...args: any[]) => void): void;
  off(event: string, listener: (...args: any[]) => void): void;
}

export type { I18nInstance as i18n };

interface CompiledTemplate {
  parts: string[];
  vars: string[];
  raw: string;
}

type SlotValue = string | CompiledTemplate;

interface NsBucket {
  flat: boolean;
  misses: number;
  slots: Map<string, SlotValue>;
  stale?: boolean;
}

const FLATTEN_MISS_THRESHOLD = 12;
const SAFE_LNG_RE = /^[a-zA-Z0-9_@.-]{1,128}$/;
const VAR_RE = /\{\{\s*([\w.-]+)\s*\}\}/g;
const RESERVED_OPTS = new Set([
  "ns",
  "lng",
  "defaultValue",
  "returnObjects",
  "keyPrefix",
  "fallbackLng",
]);

// Locales whose CLDR cardinal rule is strictly `|n| === 1 ? one : other`
// (excludes da/es/it which have decimal or million-scale CLDR rules).
const PK_ONE_OTHER = "|en|de|nl|sv|nb|no|fi|el|bg|hu|tr|";
const PK_OTHER_ONLY = "|zh|ja|ko|vi|th|id|";

const bucketCache = new WeakMap<object, NsBucket>();
const compiledCache = new Map<string, CompiledTemplate>();
const pluralRulesCache = new Map<string, Intl.PluralRules>();

function isUnsafeKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export function isSafeLanguageCode(lng: string): boolean {
  return !isUnsafeKey(lng) && SAFE_LNG_RE.test(lng);
}

function invalidateBucket(obj: unknown): void {
  if (!isPlainObject(obj)) return;
  const b = bucketCache.get(obj);
  if (b) b.stale = true;
  bucketCache.delete(obj);
}

function resolvePath(obj: Record<string, unknown>, key: string): unknown {
  if (!isUnsafeKey(key) && Object.hasOwn(obj, key)) return obj[key];
  let dot = key.indexOf(".");
  if (dot === -1) return undefined;
  let cur: unknown = obj;
  let start = 0;
  while (dot !== -1) {
    const seg = key.slice(start, dot);
    if (isUnsafeKey(seg) || !isPlainObject(cur) || !Object.hasOwn(cur, seg)) {
      return undefined;
    }
    cur = cur[seg];
    start = dot + 1;
    dot = key.indexOf(".", start);
  }
  const last = key.slice(start);
  if (isUnsafeKey(last) || !isPlainObject(cur) || !Object.hasOwn(cur, last)) {
    return undefined;
  }
  return cur[last];
}

function flattenStrings(
  obj: Record<string, unknown>,
  prefix: string,
  slots: Map<string, SlotValue>,
): void {
  for (const key of Object.keys(obj)) {
    if (isUnsafeKey(key)) continue;
    const val = obj[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof val === "string") {
      if (!slots.has(path)) slots.set(path, val);
    } else if (isPlainObject(val)) {
      flattenStrings(val, path, slots);
    }
  }
}

function compileTemplate(raw: string): CompiledTemplate {
  const cached = compiledCache.get(raw);
  if (cached) return cached;
  const parts: string[] = [];
  const vars: string[] = [];
  let last = 0;
  VAR_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VAR_RE.exec(raw)) !== null) {
    parts.push(raw.slice(last, match.index));
    vars.push(match[1]!);
    last = match.index + match[0].length;
  }
  parts.push(raw.slice(last));
  const compiled: CompiledTemplate = { parts, vars, raw };
  if (compiledCache.size < 4096) compiledCache.set(raw, compiled);
  return compiled;
}

function readVar(params: Record<string, unknown>, name: string): unknown {
  if (!isUnsafeKey(name) && Object.hasOwn(params, name)) return params[name];
  if (name.includes(".")) return resolvePath(params, name);
  return undefined;
}

function execCompiled(desc: CompiledTemplate, params?: Record<string, unknown>): string {
  if (!params) return desc.raw;
  let out = desc.parts[0]!;
  for (let i = 0; i < desc.vars.length; i++) {
    const name = desc.vars[i]!;
    const val = readVar(params, name);
    out += val === undefined ? `{{${name}}}` : val === null ? "" : String(val);
    out += desc.parts[i + 1]!;
  }
  return out;
}

function interpolateString(raw: string, params?: Record<string, unknown>): string {
  if (!params || !raw.includes("{{")) return raw;
  return execCompiled(compileTemplate(raw), params);
}

function interpolateValue(val: unknown, params?: Record<string, unknown>): unknown {
  if (!params) return val;
  if (typeof val === "string") return interpolateString(val, params);
  if (Array.isArray(val)) return val.map((item) => interpolateValue(item, params));
  if (isPlainObject(val)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val)) {
      if (!isUnsafeKey(k)) out[k] = interpolateValue(val[k], params);
    }
    return out;
  }
  return val;
}

/**
 * Formats a `<tag>...</tag>` rich-text template into an array of strings and
 * rich nodes (e.g. React elements). Parses tags on the raw template first and
 * interpolates `{{var}}` only inside literal text chunks so user-supplied
 * variables cannot inject rich tags or trigger double interpolation.
 */
export function formatRich<TNode = unknown>(
  template: string,
  tags: RichValues<TNode>,
  params?: Record<string, unknown>,
  wrapNode?: RichNodeWrapper<TNode>,
): string | (string | TNode)[] {
  if (typeof template !== "string") return "";
  if (!template.includes("<") || !isPlainObject(tags)) {
    return params ? interpolateString(template, params) : template;
  }

  const keyCounter = { n: 0 };

  function parseRange(str: string, start: number, end: number): (string | TNode)[] {
    const out: (string | TNode)[] = [];
    let pos = start;

    const pushRaw = (s: string) => {
      if (!s) return;
      if (out.length > 0 && typeof out[out.length - 1] === "string") {
        out[out.length - 1] = (out[out.length - 1] as string) + s;
      } else {
        out.push(s);
      }
    };

    const pushLiteral = (rawChunk: string) => {
      if (!rawChunk) return;
      pushRaw(params ? interpolateString(rawChunk, params) : rawChunk);
    };

    while (pos < end) {
      const lt = str.indexOf("<", pos);
      if (lt === -1 || lt >= end) {
        pushLiteral(str.slice(pos, end));
        break;
      }
      if (lt > pos) pushLiteral(str.slice(pos, lt));

      const gt = str.indexOf(">", lt + 1);
      if (gt === -1 || gt >= end) {
        pushLiteral(str.slice(lt, end));
        break;
      }

      const nextLt = str.indexOf("<", lt + 1);
      if (nextLt !== -1 && nextLt < gt) {
        pushLiteral(str.slice(lt, nextLt));
        pos = nextLt;
        continue;
      }

      const rawTag = str.slice(lt + 1, gt);
      const selfClosing = rawTag.endsWith("/");
      const tagName = selfClosing ? rawTag.slice(0, -1).trimEnd() : rawTag;

      if (
        !tagName ||
        !/^[a-zA-Z0-9_-]+$/.test(tagName) ||
        isUnsafeKey(tagName) ||
        !Object.hasOwn(tags, tagName) ||
        typeof tags[tagName] !== "function"
      ) {
        pushLiteral("<");
        pos = lt + 1;
        continue;
      }

      const handler = tags[tagName]!;
      if (selfClosing) {
        const rendered = handler([]);
        if (typeof rendered === "string") pushRaw(rendered);
        else {
          const idx = keyCounter.n++;
          out.push(wrapNode ? wrapNode(rendered, idx) : rendered);
        }
        pos = gt + 1;
        continue;
      }

      const openToken = `<${tagName}>`;
      const closeToken = `</${tagName}>`;
      let depth = 1;
      let scan = gt + 1;
      let closeIdx = -1;
      while (scan < end) {
        const nextClose = str.indexOf(closeToken, scan);
        if (nextClose === -1 || nextClose >= end) break;
        const nextOpen = str.indexOf(openToken, scan);
        if (nextOpen !== -1 && nextOpen < nextClose) {
          depth += 1;
          scan = nextOpen + openToken.length;
        } else {
          depth -= 1;
          if (depth === 0) {
            closeIdx = nextClose;
            break;
          }
          scan = nextClose + closeToken.length;
        }
      }

      if (closeIdx === -1) {
        pushLiteral("<");
        pos = lt + 1;
        continue;
      }

      const children = parseRange(str, gt + 1, closeIdx);
      const rendered = handler(children);
      if (typeof rendered === "string") pushRaw(rendered);
      else {
        const idx = keyCounter.n++;
        out.push(wrapNode ? wrapNode(rendered, idx) : rendered);
      }
      pos = closeIdx + closeToken.length;
    }

    return out;
  }

  const result = parseRange(template, 0, template.length);
  if (result.length === 0) return "";
  if (result.length === 1 && typeof result[0] === "string") return result[0];
  return result;
}

function getOrCreateBucket(nsObj: Record<string, unknown>): NsBucket {
  let bucket = bucketCache.get(nsObj);
  if (!bucket) {
    bucket = { flat: false, misses: 0, slots: new Map() };
    bucketCache.set(nsObj, bucket);
  }
  return bucket;
}

function lookupRawInNs(nsObj: Record<string, unknown>, key: string): string | undefined {
  const bucket = getOrCreateBucket(nsObj);
  const slot = bucket.slots.get(key);
  if (typeof slot === "string") return slot;
  if (slot !== undefined) return slot.raw;
  if (bucket.flat) return undefined;

  if (bucket.misses >= FLATTEN_MISS_THRESHOLD) {
    flattenStrings(nsObj, "", bucket.slots);
    bucket.flat = true;
    const flatSlot = bucket.slots.get(key);
    return typeof flatSlot === "string" ? flatSlot : flatSlot?.raw;
  }

  bucket.misses += 1;
  const val = resolvePath(nsObj, key);
  if (typeof val !== "string") return undefined;
  bucket.slots.set(key, val);
  return val;
}

function lookupStringInNs(
  nsObj: Record<string, unknown>,
  key: string,
  params?: Record<string, unknown>,
): string | undefined {
  const bucket = getOrCreateBucket(nsObj);
  const slot = bucket.slots.get(key);
  if (typeof slot === "string") {
    if (!params || !slot.includes("{{")) return slot;
    const desc = compileTemplate(slot);
    bucket.slots.set(key, desc);
    return execCompiled(desc, params);
  }
  if (slot !== undefined) {
    return execCompiled(slot, params);
  }
  if (bucket.flat) return undefined;

  if (bucket.misses >= FLATTEN_MISS_THRESHOLD) {
    flattenStrings(nsObj, "", bucket.slots);
    bucket.flat = true;
    const flatSlot = bucket.slots.get(key);
    if (typeof flatSlot === "string") {
      if (!params || !flatSlot.includes("{{")) return flatSlot;
      const desc = compileTemplate(flatSlot);
      bucket.slots.set(key, desc);
      return execCompiled(desc, params);
    }
    return flatSlot ? execCompiled(flatSlot, params) : undefined;
  }

  bucket.misses += 1;
  const val = resolvePath(nsObj, key);
  if (typeof val !== "string") return undefined;
  if (!params || !val.includes("{{")) {
    bucket.slots.set(key, val);
    return val;
  }
  const desc = compileTemplate(val);
  bucket.slots.set(key, desc);
  return execCompiled(desc, params);
}

function deepMergeSafe(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  overwrite: boolean,
): Record<string, unknown> {
  for (const key of Object.keys(source)) {
    if (isUnsafeKey(key)) continue;
    const srcVal = source[key];
    const tgtVal = target[key];
    if (isPlainObject(srcVal) && isPlainObject(tgtVal)) {
      deepMergeSafe(tgtVal, srcVal, overwrite);
    } else if (overwrite || !Object.hasOwn(target, key)) {
      target[key] = srcVal;
    }
  }
  return target;
}

function normalizeNsList(ns?: string | readonly string[] | false | null): string[] {
  if (!ns) return [];
  return typeof ns === "string" ? [ns] : [...ns];
}

export function pluralCategory(lng: string, count: number): string {
  const bcp47 = lng.replace(/_/g, "-");
  const base = bcp47.toLowerCase().split("-")[0] ?? bcp47;
  const tok = `|${base}|`;
  if (PK_OTHER_ONLY.includes(tok)) return "other";
  if (PK_ONE_OTHER.includes(tok)) return Math.abs(count) === 1 ? "one" : "other";
  let pr = pluralRulesCache.get(bcp47);
  if (pr === undefined) {
    try {
      if (typeof Intl !== "undefined" && Intl.PluralRules) {
        pr = new Intl.PluralRules(bcp47);
        if (pluralRulesCache.size < 128) pluralRulesCache.set(bcp47, pr);
      }
    } catch {
      return Math.abs(count) === 1 ? "one" : "other";
    }
  }
  return pr ? pr.select(count) : Math.abs(count) === 1 ? "one" : "other";
}

function ownFallbackEntries(
  map: Record<string, readonly string[]>,
  key: string,
): readonly string[] | undefined {
  if (!Object.hasOwn(map, key)) return undefined;
  const val = map[key];
  return Array.isArray(val) ? val : undefined;
}

function resolveLanguageChain(
  lng: string | undefined,
  fallbackLng: FallbackLng | undefined,
): string[] {
  const chain: string[] = [];
  const add = (code?: string) => {
    if (code && isSafeLanguageCode(code) && !chain.includes(code)) chain.push(code);
  };

  if (lng) {
    add(lng);
    const bcp47 = lng.includes("_") ? lng.replace(/_/g, "-") : lng;
    if (bcp47 !== lng) add(bcp47);
    const dash = bcp47.indexOf("-");
    const base = dash > 0 ? bcp47.slice(0, dash) : undefined;

    if (fallbackLng && typeof fallbackLng === "object" && !Array.isArray(fallbackLng)) {
      const fallbackMap = fallbackLng as Record<string, readonly string[]>;
      const exact = ownFallbackEntries(fallbackMap, lng) ?? (bcp47 !== lng ? ownFallbackEntries(fallbackMap, bcp47) : undefined);
      if (exact) for (const c of exact) add(c);
      if (base) {
        add(base);
        const baseFb = ownFallbackEntries(fallbackMap, base);
        if (baseFb) for (const c of baseFb) add(c);
      }
      const def = ownFallbackEntries(fallbackMap, "default");
      if (def) for (const c of def) add(c);
    } else {
      if (base) add(base);
      if (typeof fallbackLng === "string") add(fallbackLng);
      else if (Array.isArray(fallbackLng)) for (const c of fallbackLng) add(c);
    }
  } else if (fallbackLng) {
    if (typeof fallbackLng === "string") add(fallbackLng);
    else if (Array.isArray(fallbackLng)) for (const c of fallbackLng) add(c);
    else if (typeof fallbackLng === "object") {
      const fallbackMap = fallbackLng as Record<string, readonly string[]>;
      const def = ownFallbackEntries(fallbackMap, "default");
      if (def) for (const c of def) add(c);
    }
  }
  return chain;
}

function hasExtraParams(opts: TOptions): boolean {
  for (const k of Object.keys(opts)) {
    if (!RESERVED_OPTS.has(k)) return true;
  }
  return false;
}

/**
 * Negotiates a locale from an HTTP `Request` or raw `Accept-Language` header
 * against `supportedLocales`, falling back to `defaultLocale`.
 * Caps header length (1024) and segments (32) to prevent DoS on untrusted headers.
 */
export function resolveRequestLocale<T extends string>(
  reqOrHeader: Request | string | null | undefined,
  supportedLocales: readonly T[],
  defaultLocale: T,
): T {
  const rawHeader =
    typeof reqOrHeader === "string"
      ? reqOrHeader
      : reqOrHeader && typeof reqOrHeader === "object" && "headers" in reqOrHeader
        ? reqOrHeader.headers.get("accept-language")
        : null;
  if (!rawHeader) return defaultLocale;

  const header = rawHeader.length > 1024 ? rawHeader.slice(0, 1024) : rawHeader;

  const exactMap = new Map<string, T>();
  const baseMap = new Map<string, T>();
  for (const loc of supportedLocales) {
    const normalized = loc.replace(/_/g, "-").toLowerCase();
    exactMap.set(normalized, loc);
    const base = normalized.split("-")[0]!;
    if (!baseMap.has(base)) baseMap.set(base, loc);
  }

  const parsed: { tag: string; q: number; idx: number }[] = [];
  const parts = header.split(",");
  const limit = Math.min(parts.length, 32);
  for (let i = 0; i < limit; i++) {
    const seg = parts[i]!.trim();
    if (!seg) continue;
    const [rawTag, ...params] = seg.split(";");
    const tag = (rawTag ?? "").trim().replace(/_/g, "-").toLowerCase();
    if (!tag || tag === "*" || !isSafeLanguageCode(tag)) continue;
    let q = 1;
    let validQ = true;
    for (const p of params) {
      const kv = p.trim();
      if (kv.toLowerCase().startsWith("q=")) {
        const valStr = kv.slice(2).trim();
        const n = valStr.length > 0 ? Number(valStr) : Number.NaN;
        if (Number.isFinite(n) && n >= 0 && n <= 1) {
          q = n;
        } else {
          validQ = false;
          break;
        }
      }
    }
    if (validQ && q > 0) parsed.push({ tag, q, idx: i });
  }

  parsed.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.idx - b.idx));

  for (const { tag } of parsed) {
    const exact = exactMap.get(tag);
    if (exact) return exact;
    const subtags = tag.split("-");
    // Progressive right-to-left prefix fallback (e.g. zh-Hant-TW -> zh-Hant).
    for (let len = subtags.length - 1; len >= 2; len--) {
      const prefix = exactMap.get(subtags.slice(0, len).join("-"));
      if (prefix) return prefix;
    }
    // Script-stripped language-region match (e.g. zh-Hant-TW -> zh-TW instead of zh-CN).
    if (subtags.length >= 3 && subtags[1]!.length === 4) {
      const langRegion = exactMap.get(`${subtags[0]}-${subtags[2]}`);
      if (langRegion) return langRegion;
    }
    const base = baseMap.get(subtags[0]!);
    if (base) return base;
  }
  return defaultLocale;
}

export function createInstance(initialOptions?: InitOptions): I18nInstance {
  let options: InitOptions = { ...(initialOptions ?? {}) };
  let data: Resource = Object.create(null);
  let language = options.lng && isSafeLanguageCode(options.lng) ? options.lng : "";
  let languages: string[] = [];
  let isInitialized = false;
  const plugins: ThirdPartyModule[] = [];
  const listeners = new Map<string, Set<(...args: any[]) => void>>();

  const emit = (event: string, ...args: any[]) => {
    const set = listeners.get(event);
    if (!set) return;
    for (const fn of set) fn(...args);
  };

  const getDefaultNs = (): string => {
    const d = options.defaultNS;
    if (typeof d === "string") return d;
    if (Array.isArray(d) && d.length > 0) return d[0]!;
    return "translation";
  };

  const getFallbackNs = (): string[] => normalizeNsList(options.fallbackNS);

  const isKnownNs = (candidate: string, lngChain: string[]): boolean => {
    if (isUnsafeKey(candidate)) return false;
    if (candidate === getDefaultNs()) return true;
    const configured = normalizeNsList(options.ns);
    if (configured.includes(candidate)) return true;
    if (getFallbackNs().includes(candidate)) return true;
    for (const l of lngChain) {
      if (Object.hasOwn(data, l) && data[l] && Object.hasOwn(data[l]!, candidate)) return true;
    }
    return false;
  };

  const resolveKey = (
    rawKey: string,
    lngChain: string[],
    nsList: string[],
    opts?: TOptions,
    keyPrefix?: string,
    skipInterpolation = false,
  ): { found: boolean; value: unknown } => {
    let key = rawKey;
    let namespaces = nsList;

    const colon = key.indexOf(":");
    if (colon > 0) {
      const prefix = key.slice(0, colon);
      if (!/\s/.test(prefix) && isKnownNs(prefix, lngChain)) {
        const fbNs = getFallbackNs();
        namespaces = fbNs.length > 0 ? [prefix, ...fbNs.filter((n) => n !== prefix)] : [prefix];
        key = key.slice(colon + 1);
      }
    }
    if (keyPrefix) key = `${keyPrefix}.${key}`;

    const returnObjects = opts?.returnObjects === true && !skipInterpolation;
    const hasCount = typeof opts?.count === "number";
    const params = skipInterpolation ? undefined : (opts as Record<string, unknown> | undefined);

    for (const lng of lngChain) {
      if (!Object.hasOwn(data, lng)) continue;
      const lngStore = data[lng];
      if (!lngStore) continue;
      for (const ns of namespaces) {
        if (!Object.hasOwn(lngStore, ns)) continue;
        const nsObj = lngStore[ns];
        if (!isPlainObject(nsObj)) continue;

        if (returnObjects) {
          const raw = resolvePath(nsObj, key);
          if (raw !== undefined) {
            return {
              found: true,
              value: opts && hasExtraParams(opts) ? interpolateValue(raw, params) : raw,
            };
          }
          continue;
        }

        if (hasCount) {
          const suffix = pluralCategory(lng, opts!.count!);
          const pluralHit = skipInterpolation
            ? lookupRawInNs(nsObj, `${key}_${suffix}`)
            : lookupStringInNs(nsObj, `${key}_${suffix}`, params);
          if (pluralHit !== undefined && (pluralHit !== "" || options.returnEmptyString !== false)) {
            return { found: true, value: pluralHit };
          }
          if (suffix !== "other") {
            const otherHit = skipInterpolation
              ? lookupRawInNs(nsObj, `${key}_other`)
              : lookupStringInNs(nsObj, `${key}_other`, params);
            if (otherHit !== undefined && (otherHit !== "" || options.returnEmptyString !== false)) {
              return { found: true, value: otherHit };
            }
          }
        }

        const hit = skipInterpolation
          ? lookupRawInNs(nsObj, key)
          : lookupStringInNs(nsObj, key, params);
        if (hit !== undefined) {
          if (hit === "" && options.returnEmptyString === false) continue;
          return { found: true, value: hit };
        }
      }
    }

    return { found: false, value: undefined };
  };

  const buildNsList = (
    fixedNs?: string | readonly string[] | null,
    optNs?: string | readonly string[],
  ): string[] => {
    const out: string[] = [];
    const add = (n: string) => {
      if (n && !isUnsafeKey(n) && !out.includes(n)) out.push(n);
    };
    if (optNs) {
      for (const n of normalizeNsList(optNs)) add(n);
    } else if (fixedNs) {
      for (const n of normalizeNsList(fixedNs)) add(n);
    } else {
      add(getDefaultNs());
    }
    for (const n of getFallbackNs()) add(n);
    return out;
  };

  const makeT = (
    fixedLng?: string | readonly string[] | null,
    fixedNs?: string | readonly string[] | null,
    fixedKeyPrefix?: string,
  ): TFunction => {
    const defaultFixedNs =
      typeof fixedNs === "string"
        ? fixedNs
        : Array.isArray(fixedNs) && fixedNs.length > 0
          ? fixedNs[0]!
          : undefined;
    const defaultFixedLng =
      typeof fixedLng === "string"
        ? fixedLng
        : Array.isArray(fixedLng) && fixedLng.length > 0
          ? fixedLng[0]!
          : undefined;
    let cachedNsObj: Record<string, unknown> | undefined;
    let cachedBucket: NsBucket | undefined;

    const resolveLngChainForOpts = (opts?: TOptions): string[] => {
      const fbLng = opts?.fallbackLng !== undefined ? opts.fallbackLng : options.fallbackLng;
      if (opts?.lng) return resolveLanguageChain(opts.lng, fbLng);
      if (typeof fixedLng === "string") return resolveLanguageChain(fixedLng, fbLng);
      if (Array.isArray(fixedLng) && fixedLng.length > 0) {
        const chain: string[] = [];
        for (const l of fixedLng) {
          for (const c of resolveLanguageChain(l, fbLng)) {
            if (!chain.includes(c)) chain.push(c);
          }
        }
        return chain;
      }
      return languages.length > 0 ? languages : resolveLanguageChain(language, fbLng);
    };

    const tFn = ((
      keyInput: string | readonly string[],
      second?: TOptions | string,
      third?: TOptions,
    ): any => {
      if (typeof keyInput === "string" && !fixedKeyPrefix && keyInput.indexOf(":") === -1) {
        const isPlain = second === undefined;
        const isSimpleInterp =
          !isPlain &&
          third === undefined &&
          typeof second === "object" &&
          second !== null &&
          second.ns === undefined &&
          second.lng === undefined &&
          second.returnObjects !== true &&
          second.count === undefined &&
          second.keyPrefix === undefined;
        if (isPlain || isSimpleInterp) {
          const primaryLng = defaultFixedLng ?? (language || languages[0]);
          const primaryNs = defaultFixedNs ?? getDefaultNs();
          const lngStore =
            primaryLng && Object.hasOwn(data, primaryLng) ? data[primaryLng] : undefined;
          const nsObj =
            lngStore && Object.hasOwn(lngStore, primaryNs) ? lngStore[primaryNs] : undefined;
          if (isPlainObject(nsObj)) {
            let bucket: NsBucket;
            if (nsObj === cachedNsObj && cachedBucket !== undefined && !cachedBucket.stale) {
              bucket = cachedBucket;
            } else {
              bucket = getOrCreateBucket(nsObj);
              cachedNsObj = nsObj;
              cachedBucket = bucket;
            }
            const slot = bucket.slots.get(keyInput);
            if (isPlain) {
              if (typeof slot === "string") {
                if (slot !== "" || options.returnEmptyString !== false) return slot;
              } else if (slot !== undefined) {
                return slot.raw;
              } else if (!bucket.flat) {
                const hit = lookupStringInNs(nsObj, keyInput);
                if (hit !== undefined && (hit !== "" || options.returnEmptyString !== false)) {
                  return hit;
                }
              }
            } else {
              const params = second as Record<string, unknown>;
              if (typeof slot === "string") {
                if (!slot.includes("{{")) {
                  if (slot !== "" || options.returnEmptyString !== false) return slot;
                } else {
                  const desc = compileTemplate(slot);
                  bucket.slots.set(keyInput, desc);
                  return execCompiled(desc, params);
                }
              } else if (slot !== undefined) {
                return execCompiled(slot, params);
              } else if (!bucket.flat) {
                const hit = lookupStringInNs(nsObj, keyInput, params);
                if (hit !== undefined && (hit !== "" || options.returnEmptyString !== false)) {
                  return hit;
                }
              }
            }
          }
        }
      }

      let opts: TOptions | undefined;
      if (typeof second === "string") {
        opts = third ? { ...third, defaultValue: second } : { defaultValue: second };
      } else {
        opts = second;
      }

      const keyPrefix = opts?.keyPrefix ?? fixedKeyPrefix;
      const lngChain = resolveLngChainForOpts(opts);
      const nsList = buildNsList(fixedNs, opts?.ns);
      const keys: readonly string[] =
        typeof keyInput === "string"
          ? [keyInput]
          : Array.isArray(keyInput)
            ? keyInput.filter((k): k is string => typeof k === "string")
            : [];
      for (const k of keys) {
        const res = resolveKey(k, lngChain, nsList, opts, keyPrefix);
        if (res.found) return res.value;
      }

      if (opts?.defaultValue !== undefined) {
        return interpolateString(opts.defaultValue, opts as Record<string, unknown>);
      }
      if (keys.length === 0) return "";
      let lastKey = keys[keys.length - 1] ?? "";
      const colon = lastKey.indexOf(":");
      if (colon > 0) {
        const prefix = lastKey.slice(0, colon);
        if (!/\s/.test(prefix) && isKnownNs(prefix, lngChain)) {
          lastKey = lastKey.slice(colon + 1);
        }
      }
      return keyPrefix ? `${keyPrefix}.${lastKey}` : lastKey;
    }) as TFunction;

    tFn.rich = <TNode = unknown>(
      key: string,
      tags: RichValues<TNode>,
      opts?: TOptions,
      wrapNode?: RichNodeWrapper<TNode>,
    ): string | (string | TNode)[] => {
      if (typeof key !== "string") {
        const fallback = opts?.defaultValue !== undefined ? String(opts.defaultValue) : "";
        return formatRich<TNode>(
          fallback,
          tags,
          opts as Record<string, unknown> | undefined,
          wrapNode ?? (options.wrapRichNode as RichNodeWrapper<TNode> | undefined),
        );
      }
      const keyPrefix = opts?.keyPrefix ?? fixedKeyPrefix;
      const lngChain = resolveLngChainForOpts(opts);
      const nsList = buildNsList(fixedNs, opts?.ns);
      const res = resolveKey(key, lngChain, nsList, opts, keyPrefix, true);
      let fallbackKey = key;
      if (!res.found && opts?.defaultValue === undefined) {
        const colon = fallbackKey.indexOf(":");
        if (colon > 0) {
          const prefix = fallbackKey.slice(0, colon);
          if (!/\s/.test(prefix) && isKnownNs(prefix, lngChain)) {
            fallbackKey = fallbackKey.slice(colon + 1);
          }
        }
      }
      const rawTemplate = res.found
        ? String(res.value)
        : opts?.defaultValue !== undefined
          ? opts.defaultValue
          : keyPrefix
            ? `${keyPrefix}.${fallbackKey}`
            : fallbackKey;
      return formatRich<TNode>(
        rawTemplate,
        tags,
        opts as Record<string, unknown> | undefined,
        wrapNode ?? (options.wrapRichNode as RichNodeWrapper<TNode> | undefined),
      );
    };

    return tFn;
  };

  const refreshLanguages = () => {
    languages = resolveLanguageChain(language, options.fallbackLng);
    instance.language = language;
    instance.languages = languages;
    instance.resolvedLanguage =
      languages.find((l) => Object.hasOwn(data, l) && Boolean(data[l])) ?? languages[0];
  };

  const instance: I18nInstance = {
    language,
    resolvedLanguage: undefined,
    languages,
    isInitialized,
    options,
    store: { data },
    services: {},
    t: makeT(),

    use(mod) {
      if (
        mod &&
        (mod as ThirdPartyModule).type === "3rdParty" &&
        typeof (mod as ThirdPartyModule).init === "function"
      ) {
        plugins.push(mod as ThirdPartyModule);
      }
      return instance;
    },

    init(initOpts?: InitOptions) {
      if (initOpts) {
        options = { ...options, ...initOpts };
        instance.options = options;
      }
      if (options.resources) {
        for (const lng of Object.keys(options.resources)) {
          if (isUnsafeKey(lng)) continue;
          const namespaces = options.resources[lng];
          if (!isPlainObject(namespaces)) continue;
          if (!Object.hasOwn(data, lng)) data[lng] = Object.create(null);
          for (const ns of Object.keys(namespaces)) {
            if (isUnsafeKey(ns)) continue;
            const bundle = namespaces[ns];
            if (isPlainObject(bundle)) {
              invalidateBucket(data[lng]![ns]);
              data[lng]![ns] = bundle;
            }
          }
        }
      }
      const hasValidOptionLng = Boolean(
        options.lng && (isSafeLanguageCode(options.lng) || Object.hasOwn(data, options.lng)),
      );
      if (hasValidOptionLng) {
        language = options.lng!;
      } else {
        const hasValidCurrentLng = Boolean(
          language && (isSafeLanguageCode(language) || Object.hasOwn(data, language)),
        );
        if (!hasValidCurrentLng) {
          const chain = options.fallbackLng
            ? resolveLanguageChain(undefined, options.fallbackLng)
            : [];
          language = chain[0] ?? "";
        }
      }
      refreshLanguages();
      isInitialized = true;
      instance.isInitialized = true;
      for (const p of plugins) p.init(instance);
      instance.t = makeT();
      emit("initialized", options);
      return Promise.resolve(instance.t);
    },

    changeLanguage(lng?: string) {
      if (lng && (isSafeLanguageCode(lng) || Object.hasOwn(data, lng))) {
        language = lng;
        refreshLanguages();
        emit("languageChanged", language);
      }
      return Promise.resolve(instance.t);
    },

    addResourceBundle(lng, ns, bundle, deep = false, overwrite = false) {
      if (isUnsafeKey(lng) || isUnsafeKey(ns)) return instance;
      if (!Object.hasOwn(data, lng)) data[lng] = Object.create(null);
      const existing = Object.hasOwn(data[lng]!, ns) ? data[lng]![ns] : undefined;
      if (deep && isPlainObject(existing) && isPlainObject(bundle)) {
        deepMergeSafe(existing, bundle, overwrite);
        invalidateBucket(existing);
      } else if (overwrite || !existing) {
        invalidateBucket(existing);
        data[lng]![ns] = isPlainObject(bundle) ? { ...bundle } : (bundle as ResourceKey);
      }
      refreshLanguages();
      emit("added", lng, ns);
      return instance;
    },

    removeResourceBundle(lng, ns) {
      if (isUnsafeKey(lng) || isUnsafeKey(ns)) return instance;
      if (Object.hasOwn(data, lng) && data[lng] && Object.hasOwn(data[lng]!, ns)) {
        invalidateBucket(data[lng]![ns]);
        delete data[lng]![ns];
        if (Object.keys(data[lng]!).length === 0) {
          delete data[lng];
        }
        refreshLanguages();
      }
      emit("removed", lng, ns);
      return instance;
    },

    hasResourceBundle(lng, ns) {
      if (isUnsafeKey(lng) || isUnsafeKey(ns)) return false;
      return Object.hasOwn(data, lng) && Boolean(data[lng]) && Object.hasOwn(data[lng]!, ns);
    },

    getResourceBundle(lng, ns) {
      if (isUnsafeKey(lng) || isUnsafeKey(ns)) return undefined;
      const lngStore = Object.hasOwn(data, lng) ? data[lng] : undefined;
      const val = lngStore && Object.hasOwn(lngStore, ns) ? lngStore[ns] : undefined;
      return isPlainObject(val) ? val : undefined;
    },

    getFixedT(lng, ns, keyPrefix) {
      return makeT(lng, ns, keyPrefix);
    },

    cloneInstance(cloneOpts) {
      const { resources: _omitResources, ...baseWithoutResources } = options;
      const nextOpts: InitOptions = {
        ...baseWithoutResources,
        ...(language ? { lng: language } : {}),
        ...(cloneOpts ?? {}),
      };
      const cloned = createInstance(nextOpts);
      if (!cloneOpts?.forkResourceStore) {
        (cloned as any)._setSharedData(data);
      } else {
        const forked: Resource = Object.create(null);
        for (const l of Object.keys(data)) {
          if (isUnsafeKey(l)) continue;
          const nsMap = data[l];
          if (!nsMap) continue;
          const copy: ResourceLanguage = Object.create(null);
          for (const ns of Object.keys(nsMap)) {
            if (!isUnsafeKey(ns)) copy[ns] = nsMap[ns]!;
          }
          forked[l] = copy;
        }
        (cloned as any)._setSharedData(forked);
      }
      if (
        cloneOpts?.lng &&
        (isSafeLanguageCode(cloneOpts.lng) || Object.hasOwn(data, cloneOpts.lng))
      ) {
        cloned.language = cloneOpts.lng;
      }
      return cloned;
    },

    createInstance(opts) {
      return createInstance(opts);
    },

    exists(keyInput, opts) {
      const effectiveLng = opts?.lng;
      const fbLng = opts?.fallbackLng !== undefined ? opts.fallbackLng : options.fallbackLng;
      const lngChain = effectiveLng
        ? resolveLanguageChain(effectiveLng, fbLng)
        : languages.length > 0
          ? languages
          : resolveLanguageChain(language, fbLng);
      const nsList = buildNsList(undefined, opts?.ns);
      const keys: readonly string[] =
        typeof keyInput === "string"
          ? [keyInput]
          : Array.isArray(keyInput)
            ? keyInput.filter((k): k is string => typeof k === "string")
            : [];
      return keys.some((k) => resolveKey(k, lngChain, nsList, opts, opts?.keyPrefix).found);
    },

    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
    },

    off(event, listener) {
      listeners.get(event)?.delete(listener);
    },
  };

  (instance as any)._setSharedData = (shared: Resource) => {
    data = shared;
    instance.store.data = shared;
  };

  return instance;
}

export interface CreateI18nOptions<
  TLocale extends string,
  TMessages extends MessageDictionary,
> {
  defaultLocale: TLocale;
  locales?: readonly TLocale[];
  messages: Record<TLocale, TMessages>;
  wrapRichNode?: RichNodeWrapper;
}

/**
 * Clean, zero-config factory for Nolo Apps & websites.
 * Pre-warms a bounded read-only per-locale pool for O(1) SSR & client lookups
 * with TS 7 key autocomplete, `t.rich()`, and cached `Intl.PluralRules`.
 * Callers must treat pooled instances returned by `getInstance()` as read-only.
 */
export function createI18n<
  TLocale extends string,
  TMessages extends MessageDictionary,
>(config: CreateI18nOptions<TLocale, TMessages>) {
  const rawLocales = (config.locales ?? (Object.keys(config.messages) as TLocale[])) as readonly TLocale[];
  const locales: TLocale[] = [];
  for (const loc of rawLocales) {
    if (!isUnsafeKey(loc) && !locales.includes(loc)) locales.push(loc);
  }
  if (!isUnsafeKey(config.defaultLocale) && !locales.includes(config.defaultLocale)) {
    locales.push(config.defaultLocale);
  }

  const resources: Resource = Object.create(null);
  for (const loc of locales) {
    const dict = Object.hasOwn(config.messages, loc) ? config.messages[loc] : undefined;
    if (isPlainObject(dict)) {
      resources[loc] = { translation: dict as Record<string, unknown> };
    }
  }

  const base = createInstance();
  base.init({
    lng: config.defaultLocale,
    fallbackLng: config.defaultLocale,
    defaultNS: "translation",
    resources,
    wrapRichNode: config.wrapRichNode,
  });

  const pool = new Map<TLocale, I18nInstance>();
  const tPool = new Map<TLocale, TypedTFunction<TMessages>>();

  for (const loc of locales) {
    const inst = base.cloneInstance({ lng: loc });
    inst.init();
    pool.set(loc, inst);
    tPool.set(loc, inst.getFixedT(loc, "translation") as TypedTFunction<TMessages>);
  }

  const resolveLocale = (reqOrHeader?: Request | string | null): TLocale =>
    resolveRequestLocale(reqOrHeader, locales, config.defaultLocale);

  const getInstance = (locale?: string | null): I18nInstance => {
    const resolved = locale ? resolveLocale(locale) : config.defaultLocale;
    return pool.get(resolved) ?? pool.get(config.defaultLocale) ?? base;
  };

  const getT = (locale?: string | null): TypedTFunction<TMessages> => {
    const resolved = locale ? resolveLocale(locale) : config.defaultLocale;
    return (
      tPool.get(resolved) ??
      tPool.get(config.defaultLocale) ??
      (base.getFixedT(config.defaultLocale, "translation") as TypedTFunction<TMessages>)
    );
  };

  return {
    defaultLocale: config.defaultLocale,
    locales: locales as readonly TLocale[],
    base,
    resolveLocale,
    getInstance,
    getT,
  };
}

const defaultInstance = createInstance();
export default defaultInstance;
