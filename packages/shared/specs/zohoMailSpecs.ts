import { toJsonSchema } from "@valibot/to-json-schema";
import * as v from "valibot";

export interface ZohoToolInputJsonSchema {
  type: "object";
  properties: Record<string, Record<string, unknown>>;
  additionalProperties?: boolean;
  required?: string[];
  [key: string]: unknown;
}

function toToolInputJsonSchema(
  schema: v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
): ZohoToolInputJsonSchema {
  const { $schema: _ignored, ...jsonSchema } = toJsonSchema(schema) as Record<
    string,
    unknown
  >;
  return jsonSchema as ZohoToolInputJsonSchema;
}

const datacenter = <T extends string>(id: T, label: string) => Object.freeze({
  id, label, accountsBase: `https://accounts.zoho.${id}`, mailApiBase: `https://mail.zoho.${id}`,
  calendarApiBase: `https://calendar.zoho.${id}`,
});

export const ZOHO_MAIL_DATACENTERS = Object.freeze([
  datacenter("com", "国际版"), datacenter("com.cn", "中国区"), datacenter("eu", "欧洲区"),
  datacenter("in", "印度区"), datacenter("com.au", "澳洲区"), datacenter("jp", "日本区"),
] as const);
export type ZohoMailDatacenter = typeof ZOHO_MAIL_DATACENTERS[number]["id"];

export const ZOHO_MAIL_READONLY_SCOPES = Object.freeze([
  "ZohoMail.accounts.READ", "ZohoMail.folders.READ", "ZohoMail.messages.READ",
] as const);
export const ZOHO_CAPABILITY_IDS = Object.freeze(["mail_read", "calendar_read"] as const);
export type ZohoCapabilityId = typeof ZOHO_CAPABILITY_IDS[number];
export const ZOHO_CALENDAR_READONLY_SCOPES = Object.freeze(["ZohoCalendar.calendar.READ", "ZohoCalendar.event.READ"] as const);

export function parseZohoCapabilities(value: unknown): ZohoCapabilityId[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const capabilities = new Set<ZohoCapabilityId>();
  for (const item of value) {
    const capability = ZOHO_CAPABILITY_IDS.find(id => id === item);
    if (!capability) return undefined;
    capabilities.add(capability);
  }
  return [...capabilities];
}

export function normalizeCapabilities(value: unknown): ZohoCapabilityId[] {
  return parseZohoCapabilities(value)?.includes("calendar_read") ? ["mail_read", "calendar_read"] : ["mail_read"];
}

export function resolveZohoScopesForCapabilities(capabilities: readonly ZohoCapabilityId[]): string[] {
  return [...new Set([...ZOHO_MAIL_READONLY_SCOPES,
    ...(normalizeCapabilities(capabilities).includes("calendar_read") ? ZOHO_CALENDAR_READONLY_SCOPES : [])])];
}

export const ZOHO_CALENDAR_TOOL_VALIBOT_SCHEMAS = {
  zohoCalendarListCalendars: v.strictObject({}),
  zohoCalendarListEvents: v.strictObject({
    calendarUid: v.optional(v.pipe(v.string(), v.minLength(1))),
    startDate: v.optional(v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/))),
    endDate: v.optional(v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50)), 20),
  }),
} as const;

export const ZOHO_CALENDAR_TOOL_NAMES = ["zohoCalendarListCalendars", "zohoCalendarListEvents"] as const;
export const ZOHO_CALENDAR_TOOL_SCHEMAS = {
  zohoCalendarListCalendars: toToolInputJsonSchema(ZOHO_CALENDAR_TOOL_VALIBOT_SCHEMAS.zohoCalendarListCalendars),
  zohoCalendarListEvents: toToolInputJsonSchema(ZOHO_CALENDAR_TOOL_VALIBOT_SCHEMAS.zohoCalendarListEvents),
} as const;

export const ZOHO_MAIL_TOOL_VALIBOT_SCHEMAS = {
  zohoMailListFolders: v.strictObject({}),
  zohoMailSearchMessages: v.strictObject({
    query: v.optional(v.string()),
    folderId: v.optional(v.pipe(v.string(), v.minLength(1))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(30)), 10),
    unreadOnly: v.optional(v.boolean()),
  }),
  zohoMailReadMessage: v.strictObject({
    messageId: v.pipe(v.string(), v.minLength(1)),
    folderId: v.pipe(v.string(), v.minLength(1)),
  }),
  // Batch read: one search plus one call instead of one call per message; capped to keep a single response bounded.
  zohoMailReadMessages: v.strictObject({
    messages: v.pipe(v.array(v.strictObject({
      messageId: v.pipe(v.string(), v.minLength(1)),
      folderId: v.pipe(v.string(), v.minLength(1)),
    })), v.minLength(1), v.maxLength(10)),
  }),
} as const;

export const ZOHO_MAIL_TOOL_NAMES = ["zohoMailListFolders", "zohoMailSearchMessages", "zohoMailReadMessage", "zohoMailReadMessages"] as const;
export const ZOHO_MAIL_TOOL_SCHEMAS = {
  zohoMailListFolders: toToolInputJsonSchema(ZOHO_MAIL_TOOL_VALIBOT_SCHEMAS.zohoMailListFolders),
  zohoMailSearchMessages: toToolInputJsonSchema(ZOHO_MAIL_TOOL_VALIBOT_SCHEMAS.zohoMailSearchMessages),
  zohoMailReadMessage: toToolInputJsonSchema(ZOHO_MAIL_TOOL_VALIBOT_SCHEMAS.zohoMailReadMessage),
  zohoMailReadMessages: toToolInputJsonSchema(ZOHO_MAIL_TOOL_VALIBOT_SCHEMAS.zohoMailReadMessages),
} as const;

export function getZohoMailDatacenter(value: unknown) {
  return ZOHO_MAIL_DATACENTERS.find(entry => entry.id === value);
}
export function parseZohoMailDatacenter(value: unknown): ZohoMailDatacenter | undefined {
  return getZohoMailDatacenter(value)?.id;
}

function allowedUrl(value: string | URL, base: "accountsBase" | "mailApiBase" | "calendarApiBase", region?: ZohoMailDatacenter): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash && ZOHO_MAIL_DATACENTERS.some(dc =>
      (region === undefined || region === dc.id) && url.origin === dc[base]);
  } catch { return false; }
}
export const isAllowedZohoAccountsUrl = (url: string | URL, region?: ZohoMailDatacenter) => allowedUrl(url, "accountsBase", region);
export const isAllowedZohoMailApiUrl = (url: string | URL, region?: ZohoMailDatacenter) => allowedUrl(url, "mailApiBase", region);

export const isAllowedZohoCalendarApiUrl = (url: string | URL, region?: ZohoMailDatacenter) => allowedUrl(url, "calendarApiBase", region);

export const ZOHO_MAIL_DEFAULT_RETURN_PATH = "/plugins/mcp-zoho-mail";
const unsafePathCharacters = /[\\\p{Cc}]/u;
export function sanitizeZohoReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || unsafePathCharacters.test(value)) {
    return ZOHO_MAIL_DEFAULT_RETURN_PATH;
  }
  try {
    const path = decodeURIComponent(value.split(/[?#]/, 1)[0]!);
    const origin = "https://return.invalid";
    const url = new URL(value, origin);
    // Check again after dot-segment normalization: '/.//host' becomes '//host'.
    if (path.startsWith("//") || unsafePathCharacters.test(decodeURIComponent(value)) || url.pathname.startsWith("//") ||
        url.origin !== origin || new URL(path, origin).pathname.startsWith("//")) return ZOHO_MAIL_DEFAULT_RETURN_PATH;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return ZOHO_MAIL_DEFAULT_RETURN_PATH; }
}

export function maskEmailAddress(email: string): string {
  const match = /^([^@\s\p{Cc}]+)@([^@\s\p{Cc}]+)$/u.exec(email.trim());
  return match ? `${Array.from(match[1]!)[0]}***@${match[2]}` : "***";
}

export type ZohoMailStatusView = {
  oauthConfigured: boolean;
  connected: boolean;
  connectionId?: string | null;
  grantedCapabilities: ZohoCapabilityId[];
  enabled: boolean;
  datacenter: ZohoMailDatacenter | null;
  emailMasked: string | null;
  displayName: string | null;
  connectedAt: number | null;
  lastVerifiedAt: number | null;
  needsReauth: boolean;
  reauthReason: "auth_expired" | null;
  redirectUriHint: string;
};
export type ZohoMailErrorCode = "oauth_not_configured" | "invalid_input" | "invalid_state" | "access_denied" |
  "oauth_failed" | "not_connected" | "disabled" | "auth_expired" | "scope_insufficient" | "rate_limited" |
  "network_error" | "storage_unavailable" | "connection_changed";
export type ZohoMailResult<T> = { ok: true; value: T } | { ok: false; error: { code: ZohoMailErrorCode } };
