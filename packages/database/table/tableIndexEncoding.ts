import { encodeTokenIndexSegment } from "database/keys";

/**
 * Versioned key prefixes for Phase 1C Table secondary & unique indexes.
 * Deliberately distinct from legacy `idx-`, `idx-token-dialog-`, `row-`, and `meta-`.
 */
export const TABLE_INDEX_KEY_PREFIX = "tidx1";
export const TABLE_UNIQUE_KEY_PREFIX = "tuniq1";
export const TABLE_INDEX_STATE_PREFIX = "tidx1-state";
export const TABLE_INDEX_LOCK_PREFIX = "tidx1-lock";

/** True for any physical KV key reserved for the Table index subsystem. */
export function isReservedTableIndexKey(key: string): boolean {
  return (
    typeof key === "string" &&
    (key.startsWith(`${TABLE_INDEX_KEY_PREFIX}-`) ||
      key.startsWith(`${TABLE_UNIQUE_KEY_PREFIX}-`))
  );
}

const TUPLE_SEPARATOR = ".";
const MAX_ENCODED_STRING_BYTES = 512;

/**
 * Type tags guarantee strict separation across types so `1` vs `"1"`,
 * `true` vs `"true"`, `null`, `undefined`, and `""` never collide.
 * Tag order: missing('0') < null('1') < boolean('2') < number('3') < date/datetime('4') < string('5').
 */
const TAG_MISSING = "0";
const TAG_NULL = "1";
const TAG_BOOLEAN = "2";
const TAG_NUMBER = "3";
const TAG_TEMPORAL = "4";
const TAG_STRING = "5";

const textEncoder = new TextEncoder();

/**
 * Encode a finite JS number (IEEE-754 float64) into a 16-char uppercase hex
 * string whose ASCII byte order strictly matches numerical order:
 *   -1e100 < -10 < -1.5 < -0.001 < 0 === -0 < 0.001 < 1 < 10 < 1e100
 */
export function encodeOrderPreservingNumber(value: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Index key encoder requires a finite number, got: ${String(value)}`);
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setFloat64(0, normalized, false); // big-endian
  const bytes = new Uint8Array(buf);
  if ((bytes[0] & 0x80) !== 0) {
    // Negative: invert all bits so more-negative numbers sort smaller.
    for (let i = 0; i < 8; i++) bytes[i] ^= 0xff;
  } else {
    // Non-negative: flip sign bit so all >= 0 sort above all < 0.
    bytes[0] ^= 0x80;
  }
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).toUpperCase().padStart(2, "0");
  }
  return hex;
}

/**
 * Encode a UTF-8 string into uppercase hex bytes.
 * Properties:
 * - Strictly preserves UTF-8 byte order (ASCII + Unicode codepoint order).
 * - Output alphabet is strictly [0-9A-F], so it NEVER contains `-`, `.`, or `%`,
 *   making composite tuple encoding 100% unambiguous (`["a-b","c"] !== ["a","b-c"]`).
 */
export function encodeOrderPreservingString(value: string): string {
  const bytes = textEncoder.encode(value);
  if (bytes.length > MAX_ENCODED_STRING_BYTES) {
    throw new Error(
      `Indexed string exceeds maximum length (${MAX_ENCODED_STRING_BYTES} UTF-8 bytes).`,
    );
  }
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).toUpperCase().padStart(2, "0");
  }
  return hex;
}

/**
 * Encode a single scalar column value with its type tag.
 * Rejects non-scalar objects/arrays (not supported for v1 secondary/unique indexes).
 */
export function encodeIndexValue(
  value: unknown,
  columnType?: string,
): string {
  if (value === undefined) return TAG_MISSING;
  if (value === null) return TAG_NULL;

  if (typeof value === "boolean") {
    return `${TAG_BOOLEAN}${value ? "1" : "0"}`;
  }

  if (typeof value === "number") {
    return `${TAG_NUMBER}${encodeOrderPreservingNumber(value)}`;
  }

  if (typeof value === "string") {
    if (columnType === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error(`Invalid normalized date for index encoding: ${value}`);
      }
      return `${TAG_TEMPORAL}${encodeOrderPreservingString(value)}`;
    }
    if (columnType === "datetime") {
      const parsed = Date.parse(value);
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid datetime for index encoding: ${value}`);
      }
      // Normalize to canonical UTC ISO string for timezone-independent byte ordering.
      return `${TAG_TEMPORAL}${encodeOrderPreservingString(new Date(parsed).toISOString())}`;
    }
    return `${TAG_STRING}${encodeOrderPreservingString(value)}`;
  }

  throw new Error(`Unsupported value type for table index encoding: ${typeof value}`);
}

/**
 * Encode a composite tuple of scalar values.
 * Because every encoded element uses only [0-9A-F] and TUPLE_SEPARATOR is '.' (0x2E < '0'),
 * tuples are 100% injective and prefix-order-preserving.
 */
export function encodeIndexTuple(
  values: readonly unknown[],
  columnTypes?: readonly (string | undefined)[],
): string {
  return values
    .map((val, i) => encodeIndexValue(val, columnTypes?.[i]))
    .join(TUPLE_SEPARATOR);
}

export function buildTableIndexLockKey(tenantId: string, tableId: string): string {
  return `${TABLE_INDEX_LOCK_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}`;
}

export function buildTableIndexStateKey(
  tenantId: string,
  tableId: string,
  indexId: string,
): string {
  return `${TABLE_INDEX_STATE_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}`;
}

export function buildTableIndexEntryKey(
  tenantId: string,
  tableId: string,
  indexId: string,
  encodedTuple: string,
  rowId: string,
): string {
  return `${TABLE_INDEX_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-${encodedTuple}-${encodeTokenIndexSegment(rowId)}`;
}

export function buildTableUniqueEntryKey(
  tenantId: string,
  tableId: string,
  indexId: string,
  encodedTuple: string,
): string {
  return `${TABLE_UNIQUE_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-${encodedTuple}`;
}

/** Range covering all entries of one normal index (for drop / rebuild / full-index scan). */
export function tableIndexAllRange(
  tenantId: string,
  tableId: string,
  indexId: string,
): { gte: string; lte: string } {
  const prefix = `${TABLE_INDEX_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-`;
  return { gte: prefix, lte: `${prefix}\uffff` };
}

/** Range covering all entries of one unique index (for drop / rebuild). */
export function tableUniqueAllRange(
  tenantId: string,
  tableId: string,
  indexId: string,
): { gte: string; lte: string } {
  const prefix = `${TABLE_UNIQUE_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-`;
  return { gte: prefix, lte: `${prefix}\uffff` };
}

/** Exact-match range on a normal index for a full tuple (matches all rowIds with that exact tuple). */
export function tableIndexExactTupleRange(
  tenantId: string,
  tableId: string,
  indexId: string,
  encodedTuple: string,
): { gte: string; lte: string } {
  const prefix = `${TABLE_INDEX_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-${encodedTuple}-`;
  return { gte: prefix, lte: `${prefix}\uffff` };
}

/** Prefix-match range on a composite normal index (matches tuples starting with `encodedPrefix.`). */
export function tableIndexCompositePrefixRange(
  tenantId: string,
  tableId: string,
  indexId: string,
  encodedPrefix: string,
): { gte: string; lte: string } {
  const prefix = `${TABLE_INDEX_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-${encodedPrefix}${TUPLE_SEPARATOR}`;
  return { gte: prefix, lte: `${prefix}\uffff` };
}

export function getIndexTypeTagForColumn(columnType?: string): string {
  switch (columnType ?? "text") {
    case "boolean":
      return TAG_BOOLEAN;
    case "number":
      return TAG_NUMBER;
    case "date":
    case "datetime":
      return TAG_TEMPORAL;
    default:
      return TAG_STRING;
  }
}

/** Ordered range on a single-column (or leading-column) normal index. */
export function tableIndexValueRange(
  tenantId: string,
  tableId: string,
  indexId: string,
  bounds: {
    gteTuple?: string;
    gtTuple?: string;
    lteTuple?: string;
    ltTuple?: string;
    valueTypeTag?: string;
  },
): { gte?: string; gt?: string; lte?: string; lt?: string } {
  const base = `${TABLE_INDEX_KEY_PREFIX}-${encodeTokenIndexSegment(tenantId)}-${encodeTokenIndexSegment(tableId)}-${encodeTokenIndexSegment(indexId)}-`;
  const tag = bounds.valueTypeTag ?? "";
  const range: { gte?: string; gt?: string; lte?: string; lt?: string } = {};

  if (bounds.gtTuple !== undefined) {
    // ASCII ordering: '-' (0x2D) < '.' (0x2E) < '/' (0x2F) < '0' (0x30) .. 'F' (0x46).
    // '/' cleanly terminates both single-column ('-') and composite ('.') exact matches
    // without skipping longer variable-length hex prefixes like "ab" ("56162") after "a" ("561").
    range.gt = `${base}${bounds.gtTuple}/`;
  } else if (bounds.gteTuple !== undefined) {
    range.gte = `${base}${bounds.gteTuple}-`;
  } else {
    range.gte = `${base}${tag}`;
  }

  if (bounds.ltTuple !== undefined) {
    range.lt = `${base}${bounds.ltTuple}-`;
  } else if (bounds.lteTuple !== undefined) {
    range.lte = `${base}${bounds.lteTuple}/`;
  } else {
    range.lte = `${base}${tag}\uffff`;
  }

  return range;
}

/**
 * Ranges covering ALL internal table index records for a given (tenantId, tableId):
 * normal entries (tidx1-), unique claims (tuniq1-), index states (tidx1-state-),
 * plus the exact per-table build lock key (tidx1-lock-).
 */
export function tableIndexTableAllRanges(
  tenantId: string,
  tableId: string,
): { ranges: Array<{ gte: string; lte: string }>; exactKeys: string[] } {
  const encT = encodeTokenIndexSegment(tenantId);
  const encTbl = encodeTokenIndexSegment(tableId);
  const pIndex = `${TABLE_INDEX_KEY_PREFIX}-${encT}-${encTbl}-`;
  const pUnique = `${TABLE_UNIQUE_KEY_PREFIX}-${encT}-${encTbl}-`;
  const pState = `${TABLE_INDEX_STATE_PREFIX}-${encT}-${encTbl}-`;
  return {
    ranges: [
      { gte: pIndex, lte: `${pIndex}￿` },
      { gte: pUnique, lte: `${pUnique}￿` },
      { gte: pState, lte: `${pState}￿` },
    ],
    exactKeys: [buildTableIndexLockKey(tenantId, tableId)],
  };
}
