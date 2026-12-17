import * as v from "valibot";
import { cancelResponseBody, readBoundedResponseText } from "../httpUtils";
import { buildFunctionToolSchema } from "../toolSchema";

const YAHOO_CHART_BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart";
const REQUEST_TIMEOUT_MS = 15_000;
const YAHOO_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_HEADERS = {
  Accept: "application/json",
  "User-Agent": "Mozilla/5.0 (compatible; NoloBot/1.0)",
};

type YahooChartMeta = {
  symbol?: string;
  shortName?: string;
  longName?: string;
  currency?: string;
  exchangeName?: string;
  fullExchangeName?: string;
  instrumentType?: string;
  regularMarketPrice?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketVolume?: number;
  regularMarketTime?: number;
  previousClose?: number;
  chartPreviousClose?: number;
  fiftyTwoWeekHigh?: number;
  fiftyTwoWeekLow?: number;
  timezone?: string;
};

type YahooChartResponse = {
  chart?: {
    result?: Array<{
      meta?: YahooChartMeta;
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
        adjclose?: Array<{
          adjclose?: Array<number | null>;
        }>;
      };
    }> | null;
    error?: { code?: string; description?: string } | null;
  };
};

function toUnixSeconds(input: string | Date, label: string): number {
  const date = input instanceof Date ? input : new Date(input);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ${label}: ${String(input)}`);
  }
  return Math.floor(ms / 1000);
}

function toIsoTimestampFromSeconds(seconds: unknown): string | undefined {
  if (typeof seconds !== "number" || !Number.isFinite(seconds)) return undefined;
  const date = new Date(seconds * 1000);
  const ms = date.getTime();
  return Number.isFinite(ms) ? date.toISOString() : undefined;
}

async function fetchYahooChart(symbol: string, params: URLSearchParams) {
  const trimmed = typeof symbol === "string" ? symbol.trim() : "";
  if (!trimmed) {
    throw new Error("Stock symbol must not be empty");
  }
  if (trimmed === "." || trimmed === "..") {
    throw new Error("Invalid stock symbol");
  }
  const url = `${YAHOO_CHART_BASE_URL}/${encodeURIComponent(trimmed)}?${params.toString()}`;
  const response = await fetch(url, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    cancelResponseBody(response);
    throw new Error(`Yahoo Finance HTTP ${response.status} ${response.statusText}`.trim());
  }
  const rawText = await readBoundedResponseText(
    response,
    YAHOO_MAX_RESPONSE_BYTES,
  );
  let payload: YahooChartResponse;
  try {
    payload = JSON.parse(rawText) as YahooChartResponse;
  } catch {
    throw new Error("Yahoo Finance returned invalid JSON");
  }
  const chartError = payload?.chart?.error;
  if (chartError) {
    throw new Error(chartError.description || chartError.code || "Yahoo Finance API error");
  }
  const result = payload?.chart?.result?.[0];
  if (!result) {
    throw new Error(`No data returned for symbol ${trimmed}`);
  }
  return result;
}

// 1. 获取股票实时报价 (Quote)
export async function getYahooFinanceQuote(symbol: string) {
  try {
    const params = new URLSearchParams({ interval: "1d", range: "5d" });
    const result = await fetchYahooChart(symbol, params);
    const meta = result.meta ?? {};
    return {
      symbol: meta.symbol ?? symbol.trim().toUpperCase(),
      shortName: meta.shortName,
      longName: meta.longName,
      currency: meta.currency,
      exchangeName: meta.exchangeName,
      fullExchangeName: meta.fullExchangeName,
      instrumentType: meta.instrumentType,
      regularMarketPrice: meta.regularMarketPrice,
      previousClose: meta.previousClose ?? meta.chartPreviousClose,
      chartPreviousClose: meta.chartPreviousClose,
      regularMarketDayHigh: meta.regularMarketDayHigh,
      regularMarketDayLow: meta.regularMarketDayLow,
      regularMarketVolume: meta.regularMarketVolume,
      fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh,
      fiftyTwoWeekLow: meta.fiftyTwoWeekLow,
      regularMarketTime: toIsoTimestampFromSeconds(meta.regularMarketTime),
      timezone: meta.timezone,
    };
  } catch (error: any) {
    throw new Error(`Failed to get quote for ${symbol}: ${error?.message ?? String(error)}`);
  }
}

// 2. 获取股票历史数据 (Historical)
export async function getYahooFinanceHistorical(
  symbol: string,
  period1: string | Date,
  period2?: string | Date
) {
  try {
    const startSec = toUnixSeconds(period1, "period1");
    const normalizedPeriod2 =
      typeof period2 === "string" ? period2.trim() || undefined : period2;
    const endSec = normalizedPeriod2
      ? toUnixSeconds(normalizedPeriod2, "period2")
      : Math.floor(Date.now() / 1000);
    if (startSec > endSec) {
      throw new Error("period1 must be earlier than or equal to period2");
    }
    const params = new URLSearchParams({
      period1: String(startSec),
      period2: String(endSec),
      interval: "1d",
    });
    const result = await fetchYahooChart(symbol, params);
    const timestamps = result.timestamp ?? [];
    const quote = result.indicators?.quote?.[0] ?? {};
    const adjclose = result.indicators?.adjclose?.[0]?.adjclose ?? [];

    const rows: Array<{
      date: string;
      open: number | null;
      high: number | null;
      low: number | null;
      close: number | null;
      adjClose: number | null;
      volume: number | null;
    }> = [];

    for (let i = 0; i < timestamps.length; i += 1) {
      const dateIso = toIsoTimestampFromSeconds(timestamps[i]);
      if (!dateIso) continue;
      const open = quote.open?.[i] ?? null;
      const high = quote.high?.[i] ?? null;
      const low = quote.low?.[i] ?? null;
      const close = quote.close?.[i] ?? null;
      const volume = quote.volume?.[i] ?? null;
      const adjClose = adjclose[i] ?? close;
      if (open === null && high === null && low === null && close === null) continue;
      rows.push({
        date: dateIso,
        open,
        high,
        low,
        close,
        adjClose,
        volume,
      });
    }
    return rows;
  } catch (error: any) {
    throw new Error(`Failed to get historical data for ${symbol}: ${error?.message ?? String(error)}`);
  }
}

// 3. 工具的 OpenAI Schema 定义
const GetYahooFinanceQuoteParamsSchema = v.object({
  symbol: v.pipe(
    v.string(),
    v.description("The stock ticker symbol to look up."),
  ),
});

const GetYahooFinanceHistoricalParamsSchema = v.object({
  symbol: v.pipe(
    v.string(),
    v.description("The stock ticker symbol."),
  ),
  period1: v.pipe(
    v.string(),
    v.description("Start date in YYYY-MM-DD format."),
  ),
  period2: v.optional(
    v.pipe(
      v.string(),
      v.description("End date in YYYY-MM-DD format (optional, defaults to current date)."),
    ),
  ),
});

export const YAHOO_FINANCE_TOOLS_SCHEMA = [
  buildFunctionToolSchema({
    name: "getYahooFinanceQuote",
    description: "Get real-time stock quote and financial summary for a given ticker symbol (e.g., AAPL, TSLA).",
    parameters: GetYahooFinanceQuoteParamsSchema,
  }),
  buildFunctionToolSchema({
    name: "getYahooFinanceHistorical",
    description: "Get historical pricing data (open, high, low, close, volume) for a specific stock ticker.",
    parameters: GetYahooFinanceHistoricalParamsSchema,
  }),
];
