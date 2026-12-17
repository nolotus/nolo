import type { XhsParsedProfileUrl, XhsParsedNoteUrl } from "./types";

const PROFILE_RE =
  /^(?:(?:https?:\/\/)?(?:www\.)?xiaohongshu\.com)?\/user\/profile\/([a-f0-9]{24})\/?(?:\?[^#]*)?(?:#.*)?$/i;

const NOTE_RE =
  /^(?:(?:https?:\/\/)?(?:www\.)?xiaohongshu\.com)?\/(?:explore|discovery\/item)\/([a-f0-9]{24})\/?(?:\?[^#]*)?(?:#.*)?$/i;

function extractXhsQueryParams(trimmedInput: string): {
  xsecToken?: string;
  xsecSource?: string;
} {
  try {
    const normalized = /^https?:\/\//i.test(trimmedInput)
      ? trimmedInput
      : trimmedInput.startsWith("/")
        ? `https://www.xiaohongshu.com${trimmedInput}`
        : `https://${trimmedInput}`;
    const urlObj = new URL(normalized);
    return {
      xsecToken: urlObj.searchParams.get("xsec_token") ?? undefined,
      xsecSource: urlObj.searchParams.get("xsec_source") ?? undefined,
    };
  } catch {
    // The anchored regex already accepted path-like input; keep canonical navigation.
    return {};
  }
}

/**
 * Parse a XHS profile URL and return userId + canonical URL.
 * Accepts full URLs and path-only forms.
 * The xsecToken query param is preserved in the result for internal navigation only.
 */
export function parseXhsProfileUrl(input: string): XhsParsedProfileUrl {
  const trimmed = input.trim();
  const match = trimmed.match(PROFILE_RE);
  if (!match) {
    throw new Error(`Invalid XHS profile URL: ${input}`);
  }
  const userId = match[1];
  const canonicalUrl = `https://www.xiaohongshu.com/user/profile/${userId}`;
  const { xsecToken, xsecSource } = extractXhsQueryParams(trimmed);

  const navigationUrl = new URL(canonicalUrl);
  if (xsecToken) navigationUrl.searchParams.set("xsec_token", xsecToken);
  if (xsecSource) navigationUrl.searchParams.set("xsec_source", xsecSource);

  return {
    userId,
    canonicalUrl,
    navigationUrl: navigationUrl.toString(),
    xsecToken,
    xsecSource,
  };
}

/**
 * Parse a XHS note URL and return noteId + canonical URL.
 * The xsecToken query param is preserved in the result for internal use only.
 */
export function parseXhsNoteUrl(input: string): XhsParsedNoteUrl {
  const trimmed = input.trim();
  const match = trimmed.match(NOTE_RE);
  if (!match) {
    throw new Error(`Invalid XHS note URL: ${input}`);
  }
  const noteId = match[1];
  const { xsecToken, xsecSource } = extractXhsQueryParams(trimmed);

  return {
    noteId,
    canonicalUrl: `https://www.xiaohongshu.com/explore/${noteId}`,
    xsecToken,
    xsecSource,
  };
}

/**
 * Validate that a string looks like a valid XHS note ID (24 hex chars).
 */
export function isValidXhsId(id: string): boolean {
  return /^[a-f0-9]{24}$/i.test(id);
}
