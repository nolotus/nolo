import * as v from "valibot";
import { parseArgs } from "node:util";

function isShortFlag(flag: string): boolean {
  return flag.startsWith("-") && !flag.startsWith("--") && flag.length === 2;
}

function normalizeLongName(flag: string): string {
  return flag.replace(/^--/, "");
}

/**
 * Check whether a boolean flag is present in `args` using Bun/Node built-in `node:util` `parseArgs`
 * with `tokens: true` so short-flag clusters (e.g. `-hello`) never falsely match `-h`, and
 * tokens after `--` are ignored.
 */
export function hasCliFlag(args: readonly string[], flag: string): boolean {
  const short = isShortFlag(flag);
  const { tokens } = parseArgs({
    args: [...args],
    strict: false,
    allowPositionals: true,
    tokens: true,
    options: short
      ? { __target: { type: "boolean", short: flag.slice(1) } }
      : { [normalizeLongName(flag)]: { type: "boolean" } },
  });
  return tokens.some(
    (t) =>
      t.kind === "option" &&
      t.rawName === flag &&
      (!short || args[t.index] === flag),
  );
}

/**
 * Read a single optional string option (`--flag value` or `--flag=value`) via built-in `node:util` `parseArgs`.
 * Returns `undefined` when absent (preserving explicit empty string `--flag ""` or `--flag=`).
 * Preserves dash-prefixed values when explicitly bound via `--flag=-value` (`inlineValue: true`),
 * and guards space-separated `--flag --other` so another flag is not consumed as a value.
 */
export function readCliOptionOptional(
  args: readonly string[],
  flag: string,
  options?: { allowLeadingDash?: boolean },
): string | undefined {
  const short = isShortFlag(flag);
  const { tokens } = parseArgs({
    args: [...args],
    strict: false,
    allowPositionals: true,
    tokens: true,
    options: short
      ? { __target: { type: "string", short: flag.slice(1) } }
      : { [normalizeLongName(flag)]: { type: "string" } },
  });
  for (const t of tokens) {
    if (t.kind !== "option" || t.rawName !== flag) continue;
    if (typeof t.value !== "string") continue;
    if (!options?.allowLeadingDash && !t.inlineValue && t.value.startsWith("-")) {
      continue;
    }
    return t.value;
  }
  return undefined;
}

/**
 * Read a single string option (`--flag value` or `--flag=value`) via built-in `node:util` `parseArgs`.
 * Returns `""` when absent.
 */
export function readCliOption(args: readonly string[], flag: string): string {
  return readCliOptionOptional(args, flag) ?? "";
}

/**
 * Read a repeatable string option (`--tag a --tag b` or `--tag=a`) via built-in `node:util` `parseArgs`.
 */
export function readRepeatedCliOption(
  args: readonly string[],
  flag: string,
): string[] {
  const short = isShortFlag(flag);
  const { tokens } = parseArgs({
    args: [...args],
    strict: false,
    allowPositionals: true,
    tokens: true,
    options: short
      ? { __target: { type: "string", short: flag.slice(1), multiple: true } }
      : { [normalizeLongName(flag)]: { type: "string", multiple: true } },
  });
  const out: string[] = [];
  for (const t of tokens) {
    if (t.kind !== "option" || t.rawName !== flag) continue;
    if (typeof t.value !== "string") continue;
    if (!t.inlineValue && t.value.startsWith("-")) continue;
    const trimmed = t.value.trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}


export type CliFlagSpec = {
  flag: string;
  type: "string" | "nullableString" | "number" | "boolean" | "json" | "csv";
  positionalFallback?: boolean;
};

/**
 * Declaratively parse CLI flags via built-in `node:util` `parseArgs` primitives
 * and validate/type the resulting object with a Valibot schema.
 */
export function parseCliInput<TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>>(
  args: readonly string[],
  schema: TSchema,
  flags: Record<string, CliFlagSpec>,
): v.InferOutput<TSchema> {
  const raw: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(flags)) {
    if (spec.type === "boolean") {
      if (hasCliFlag(args, spec.flag)) raw[key] = true;
      continue;
    }
    let val = readCliOptionOptional(args, spec.flag);
    if (val === undefined && spec.positionalFallback) {
      val = args.find((a) => !a.startsWith("-"));
    }
    if (val === undefined) continue;
    if (spec.type === "string") {
      raw[key] = val;
    } else if (spec.type === "nullableString") {
      raw[key] = val === "null" ? null : val;
    } else if (spec.type === "number") {
      const n = Number(val);
      if (!Number.isFinite(n)) throw new Error(`Invalid number for ${spec.flag}: ${val}`);
      raw[key] = n;
    } else if (spec.type === "csv") {
      raw[key] = val.split(",").map((item) => item.trim()).filter(Boolean);
    } else if (spec.type === "json") {
      try {
        raw[key] = JSON.parse(val);
      } catch {
        throw new Error(`Invalid JSON for ${spec.flag}`);
      }
    }
  }
  const parsed = v.safeParse(schema, raw);
  if (!parsed.success) {
    const issue = parsed.issues[0];
    const path = issue?.path?.map((seg) => String(seg.key)).join(".");
    const flagHint = path && flags[path] ? ` (${flags[path].flag})` : "";
    throw new Error(`Invalid argument${flagHint}: ${issue?.message ?? "validation failed"}`);
  }
  return parsed.output;
}
