import * as v from "valibot";
import { cancelResponseBody, readBoundedResponseText } from "../httpUtils";
import { buildFunctionToolSchema } from "../toolSchema";

const WORLD_BANK_TIMEOUT_MS = 15_000;
const WORLD_BANK_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const COUNTRY_CODE_PATTERN = /^[A-Za-z0-9;,-]{1,64}$/;
const INDICATOR_CODE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export async function getWorldBankIndicator(
  countryCode: string,
  indicatorCode: string,
) {
  try {
    const normalizedCountry =
      typeof countryCode === "string" ? countryCode.trim() : "";
    const normalizedIndicator =
      typeof indicatorCode === "string" ? indicatorCode.trim() : "";

    if (!COUNTRY_CODE_PATTERN.test(normalizedCountry)) {
      throw new Error("Invalid countryCode format.");
    }
    if (
      !INDICATOR_CODE_PATTERN.test(normalizedIndicator) ||
      normalizedIndicator === "." ||
      normalizedIndicator === ".." ||
      normalizedIndicator.includes("..")
    ) {
      throw new Error("Invalid indicatorCode format.");
    }

    const url = `https://api.worldbank.org/v2/country/${encodeURIComponent(normalizedCountry)}/indicator/${encodeURIComponent(normalizedIndicator)}?format=json&per_page=50`;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(WORLD_BANK_TIMEOUT_MS),
    });
    if (!response.ok) {
      cancelResponseBody(response);
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const raw = await readBoundedResponseText(
      response,
      WORLD_BANK_MAX_RESPONSE_BYTES,
    );
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error("World Bank API returned invalid JSON");
    }

    if (
      Array.isArray(data) &&
      data.length > 0 &&
      Array.isArray(data[0]?.message) &&
      data[0].message.length > 0
    ) {
      const apiMsg = data[0].message
        .map((m: any) => m?.value || m?.key || m?.id)
        .filter(Boolean)
        .join("; ");
      throw new Error(apiMsg || "World Bank API returned an error");
    }

    if (Array.isArray(data) && data.length > 1 && Array.isArray(data[1])) {
      return data[1]
        .filter(
          (item: any) =>
            item &&
            typeof item === "object" &&
            item.value !== null &&
            item.value !== undefined,
        )
        .map((item: any) => ({
          date: item.date,
          value: item.value,
          country: item.country?.value,
          indicator: item.indicator?.value,
        }));
    }

    return data;
  } catch (error: any) {
    throw new Error(
      `Failed to fetch World Bank Data: ${error?.message ?? String(error)}`,
    );
  }
}

const GetWorldBankIndicatorParamsSchema = v.object({
  countryCode: v.pipe(
    v.string(),
    v.description(
      "The 2-letter or 3-letter ISO country code (e.g., 'US', 'CN', 'WLD' for world).",
    ),
  ),
  indicatorCode: v.pipe(
    v.string(),
    v.description(
      "The World Bank indicator code (e.g., 'NY.GDP.MKTP.CD' for GDP, 'SP.POP.TOTL' for Total Population).",
    ),
  ),
});

export const WORLD_BANK_TOOLS_SCHEMA = [
  buildFunctionToolSchema({
    name: "getWorldBankIndicator",
    description:
      "Get macro economic indicators for a specific country from the World Bank Open Data.",
    parameters: GetWorldBankIndicatorParamsSchema,
  }),
];
