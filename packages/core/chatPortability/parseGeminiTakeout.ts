import type {
  ImportParseResult,
  ParseWarning,
  PortableConversation,
  PortableMessage,
} from "./types";

interface GeminiTakeoutActivityItem {
  header?: string;
  title?: string;
  titleUrl?: string;
  time?: string;
  products?: string[];
  safeHtmlItem?: Array<{ html?: string }>;
  subtitles?: Array<{ name?: string; url?: string }>;
}

interface GeminiTurnEntry {
  prompt: string;
  reply: string;
  tsMs: number;
  order: number;
}

const MAX_EPOCH_MS = 281_474_976_710_655;
const PROMPT_PREFIX_RE = /^(?:Prompted|提示[：:])\s*/i;
const CONVERSATION_ID_RE = /\/app\/(?:c\/)?([A-Za-z0-9_-]{6,})/;
const HTML_ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#34;": '"',
  "&#39;": "'",
  "&#x27;": "'",
};
const HTML_ENTITY_RE = /&(?:nbsp|amp|lt|gt|quot|#34|#39|#x27);/g;

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|pre|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(HTML_ENTITY_RE, (entity) => HTML_ENTITIES[entity] ?? entity)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function isGeminiTakeoutPayload(
  parsed: unknown,
): parsed is GeminiTakeoutActivityItem[] {
  if (!Array.isArray(parsed) || parsed.length === 0) return false;
  return parsed.some((item) => {
    if (!item || typeof item !== "object") return false;
    const rec = item as GeminiTakeoutActivityItem;
    if (typeof rec.header === "string" && /gemini/i.test(rec.header)) return true;
    if (Array.isArray(rec.products) && rec.products.some((p) => /gemini/i.test(String(p)))) {
      return true;
    }
    return false;
  });
}

function extractGeminiConversationId(item: GeminiTakeoutActivityItem, tsMs: number): string {
  if (typeof item.titleUrl === "string") {
    const match = CONVERSATION_ID_RE.exec(item.titleUrl);
    if (match?.[1]) return match[1];
  }
  const day = new Date(tsMs).toISOString().slice(0, 10);
  return `gemini-takeout-${day}`;
}

/**
 * Parses Google Takeout `MyActivity.json` for Gemini Apps, grouping flat
 * prompt/response activity entries by conversation ID from `titleUrl` (or day fallback).
 * Sorts turns chronologically first (Takeout is newest-first) before deriving title
 * and emitting `[user, assistant]` pairs.
 */
export function parseGeminiTakeoutJsonTexts(
  jsonTexts: readonly string[],
): ImportParseResult {
  const warnings: ParseWarning[] = [];
  const grouped = new Map<string, GeminiTurnEntry[]>();
  let order = 0;

  for (let i = 0; i < jsonTexts.length; i += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonTexts[i]);
    } catch {
      warnings.push({
        code: "INVALID_JSON",
        file: `MyActivity[${i}]`,
        message: `Failed to parse Gemini Takeout JSON chunk #${i}`,
      });
      continue;
    }

    if (!Array.isArray(parsed)) continue;

    for (const raw of parsed as GeminiTakeoutActivityItem[]) {
      if (!raw || typeof raw !== "object") continue;
      const isGemini =
        (typeof raw.header === "string" && /gemini/i.test(raw.header)) ||
        (Array.isArray(raw.products) && raw.products.some((p) => /gemini/i.test(String(p))));
      if (!isGemini) continue;

      const rawTitle = typeof raw.title === "string" ? raw.title.trim() : "";
      const prompt = rawTitle.replace(PROMPT_PREFIX_RE, "").trim();
      if (!prompt) continue;

      const parsedMs = typeof raw.time === "string" ? Date.parse(raw.time) : NaN;
      const tsMs =
        Number.isFinite(parsedMs) && parsedMs >= 0 && parsedMs <= MAX_EPOCH_MS
          ? Math.round(parsedMs)
          : Date.now();
      const convId = extractGeminiConversationId(raw, tsMs);

      const htmlParts = Array.isArray(raw.safeHtmlItem)
        ? raw.safeHtmlItem
            .map((h) => (typeof h?.html === "string" ? stripHtmlToPlainText(h.html) : ""))
            .filter(Boolean)
        : [];
      const reply = htmlParts.join("\n\n").trim();

      let turns = grouped.get(convId);
      if (!turns) {
        turns = [];
        grouped.set(convId, turns);
      }
      turns.push({ prompt, reply, tsMs, order: order++ });
    }
  }

  const conversations: PortableConversation[] = [];
  for (const [externalId, turns] of grouped.entries()) {
    turns.sort((a, b) => a.tsMs - b.tsMs || a.order - b.order);

    const firstPrompt = turns[0]?.prompt ?? "";
    const title =
      firstPrompt.length > 60
        ? `${firstPrompt.slice(0, 59).trimEnd()}…`
        : firstPrompt || "Imported Gemini Chat";

    const messages: PortableMessage[] = [];
    for (const turn of turns) {
      messages.push({
        role: "user",
        content: turn.prompt,
        createdAt: turn.tsMs,
      });
      if (turn.reply) {
        messages.push({
          role: "assistant",
          content: turn.reply,
          createdAt: Math.min(turn.tsMs + 1, MAX_EPOCH_MS),
        });
      }
    }

    const createdAt = turns[0]?.tsMs ?? Date.now();
    const updatedAt = turns[turns.length - 1]?.tsMs ?? createdAt;

    conversations.push({
      externalId,
      source: "gemini",
      title,
      createdAt,
      updatedAt,
      messages,
    });
  }

  conversations.sort((a, b) => a.createdAt - b.createdAt);

  return {
    source: "gemini",
    conversations,
    memories: [],
    warnings,
  };
}
