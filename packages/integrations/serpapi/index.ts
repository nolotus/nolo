import * as v from "valibot";
import {
  clampPositiveInt,
  readBoundedResponseText,
  sanitizeErrorMessage,
} from "../httpUtils";
import { buildFunctionToolSchema } from "../toolSchema";

const SERPAPI_TIMEOUT_MS = 30_000;
const SERPAPI_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function prepareSerpApiRequest(query: string, num: number) {
  if (!query || typeof query !== "string" || !query.trim()) {
    throw new Error("Search query cannot be empty.");
  }
  const safeNum = clampPositiveInt(num, 5, 1, 10);
  const apiKey = process.env.SERPAPI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("SERPAPI_API_KEY is not configured.");
  }
  return { query: query.trim(), safeNum, apiKey };
}

async function fetchSerpApiJson(
  params: Record<string, string | number | undefined | null>,
  apiKey: string,
): Promise<any> {
  const url = new URL("https://serpapi.com/search.json");
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(SERPAPI_TIMEOUT_MS),
    });
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    throw new Error(sanitizeErrorMessage(raw, [apiKey]));
  }

  let json: any;
  try {
    const rawText = await readBoundedResponseText(
      response,
      SERPAPI_MAX_RESPONSE_BYTES,
    );
    json = JSON.parse(rawText);
  } catch (error) {
    if (error instanceof Error && error.message.includes("maximum size")) {
      throw error;
    }
    if (!response.ok) {
      throw new Error(`SerpApi HTTP error: ${response.status}`);
    }
    throw new Error("SerpApi returned invalid JSON.");
  }
  if (json?.error) {
    throw new Error(sanitizeErrorMessage(String(json.error), [apiKey]));
  }
  if (!response.ok) {
    throw new Error(`SerpApi HTTP error: ${response.status}`);
  }
  return json;
}

export const searchGoogleScholarInputSchema = v.object({
  query: v.pipe(
    v.string(),
    v.description(
      "搜索关键词（如 'agentic workflows in large language models'）。",
    ),
  ),
  num: v.optional(
    v.pipe(
      v.number(),
      v.description("返回的论文数量。默认为 5，最大不超过 10。"),
    ),
  ),
});

export const searchGoogleWebInputSchema = v.object({
  query: v.pipe(v.string(), v.description("搜索关键词。")),
  num: v.optional(
    v.pipe(
      v.number(),
      v.description("返回的结果数量。默认为 5，最大不超过 10。"),
    ),
  ),
});

export type SearchGoogleScholarInput = v.InferOutput<
  typeof searchGoogleScholarInputSchema
>;
export type SearchGoogleWebInput = v.InferOutput<
  typeof searchGoogleWebInputSchema
>;

export const SERPAPI_TOOLS_SCHEMA = [
  buildFunctionToolSchema({
    name: "searchGoogleScholar",
    description:
      "使用 Google Scholar (谷歌学术) 搜索学术论文。返回文章标题、作者、摘要、引用次数及链接。由于查询成本高，请谨慎调用并精准设置关键字。",
    parameters: searchGoogleScholarInputSchema,
  }),
  buildFunctionToolSchema({
    name: "searchGoogleWeb",
    description:
      "使用 Google 搜索引擎搜索全网最新信息。返回网页的标题、链接和摘要。",
    parameters: searchGoogleWebInputSchema,
  }),
];

export async function searchGoogleScholar(query: string, num: number = 5) {
  const { query: trimmed, safeNum, apiKey } = prepareSerpApiRequest(query, num);
  const json = await fetchSerpApiJson(
    {
      engine: "google_scholar",
      q: trimmed,
      num: safeNum,
      api_key: apiKey,
    },
    apiKey,
  );
  const results =
    json.organic_results?.map((res: any) => ({
      title: res.title,
      link: res.link,
      snippet: res.snippet,
      publication_info: res.publication_info?.summary,
      cited_by: res.inline_links?.cited_by?.total,
    })) || [];
  return { results };
}

export async function searchGoogleWeb(query: string, num: number = 5) {
  const { query: trimmed, safeNum, apiKey } = prepareSerpApiRequest(query, num);
  const json = await fetchSerpApiJson(
    {
      engine: "google",
      q: trimmed,
      num: safeNum,
      api_key: apiKey,
    },
    apiKey,
  );
  const results =
    json.organic_results?.map((res: any) => ({
      title: res.title,
      link: res.link,
      snippet: res.snippet,
      source: res.source,
    })) || [];
  return { results };
}
