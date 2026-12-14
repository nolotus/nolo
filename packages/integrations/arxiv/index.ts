import * as v from "valibot";
import { compactWhitespace } from "core/compactWhitespace";
import { XMLParser } from "fast-xml-parser";
import {
  cancelResponseBody,
  clampPositiveInt,
  readBoundedResponseText,
} from "../httpUtils";
import { buildFunctionToolSchema } from "../toolSchema";

const ARXIV_TIMEOUT_MS = 15_000;
const ARXIV_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
});

const compactOptionalText = (value: unknown): string | undefined =>
  typeof value === "string" ? compactWhitespace(value) : undefined;

const extractAuthors = (authorField: unknown): string[] => {
  if (!authorField) return [];
  const items = Array.isArray(authorField) ? authorField : [authorField];
  return items
    .map((author: any) =>
      typeof author?.name === "string" ? author.name.trim() : "",
    )
    .filter(Boolean);
};

export async function searchArxivPapers(
  query: string,
  maxResults: number = 5,
) {
  try {
    const trimmedQuery = typeof query === "string" ? query.trim() : "";
    if (!trimmedQuery) {
      throw new Error("Search query cannot be empty.");
    }
    const limit = clampPositiveInt(maxResults, 5, 1, 50);
    const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(trimmedQuery)}&start=0&max_results=${limit}`;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(ARXIV_TIMEOUT_MS),
    });
    if (!response.ok) {
      cancelResponseBody(response);
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const text = await readBoundedResponseText(
      response,
      ARXIV_MAX_RESPONSE_BYTES,
    );
    const result = parser.parse(text);

    const entries = result.feed?.entry;
    if (!entries) return [];
    const entryList = Array.isArray(entries) ? entries : [entries];
    return entryList.map((entry: any) => ({
      id: entry.id,
      title: compactOptionalText(entry.title),
      summary: compactOptionalText(entry.summary),
      published: entry.published,
      authors: extractAuthors(entry.author),
      pdfUrl: Array.isArray(entry.link)
        ? entry.link.find((l: any) => l["@_title"] === "pdf")?.["@_href"]
        : entry.link?.["@_href"],
    }));
  } catch (error: any) {
    throw new Error(
      `Failed to search arXiv: ${error?.message ?? String(error)}`,
    );
  }
}

export const searchArxivInputSchema = v.object({
  query: v.pipe(
    v.string(),
    v.description(
      "The search query (e.g., 'machine learning', 'quantum computing').",
    ),
  ),
  maxResults: v.optional(
    v.pipe(
      v.number(),
      v.description("Maximum number of results to return (default: 5)."),
    ),
  ),
});

export type SearchArxivInput = v.InferOutput<typeof searchArxivInputSchema>;

export const ARXIV_TOOLS_SCHEMA = [
  buildFunctionToolSchema({
    name: "searchArxivPapers",
    description:
      "Search for academic papers and preprints on arXiv by query string.",
    parameters: searchArxivInputSchema,
  }),
];
