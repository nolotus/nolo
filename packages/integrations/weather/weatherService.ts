import {
  cancelResponseBody,
  readBoundedResponseText,
  sanitizeErrorMessage,
} from "../httpUtils";
import { WeatherQueryParams, WeatherApiResponse } from "./weatherTypes";

const WEATHER_API_URL = "https://api.stormglass.io/v2/weather/point";
const WEATHER_TIMEOUT_MS = 15_000;
const WEATHER_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export const fetchWeatherData = async ({
  lat,
  lng,
  params,
  start,
  end,
  source,
}: WeatherQueryParams): Promise<WeatherApiResponse> => {
  const key = process.env.WEATHER_API_KEY?.trim();
  if (!key) {
    throw new Error("WEATHER_API_KEY is not configured");
  }

  const paramString = params.join(",");
  const query = new URLSearchParams({
    lat: lat.toString(),
    lng: lng.toString(),
    params: paramString,
  });

  if (start != null) {
    query.append("start", String(start));
  }
  if (end != null) {
    query.append("end", String(end));
  }
  if (source) {
    query.append("source", source);
  }

  try {
    const response = await fetch(`${WEATHER_API_URL}?${query.toString()}`, {
      headers: {
        Authorization: key,
      },
      signal: AbortSignal.timeout(WEATHER_TIMEOUT_MS),
    });

    if (!response.ok) {
      cancelResponseBody(response);
      throw new Error(
        `Failed to fetch weather data, status: ${response.status}`,
      );
    }

    const bodyText = await readBoundedResponseText(
      response,
      WEATHER_MAX_RESPONSE_BYTES,
    );
    return JSON.parse(bodyText) as WeatherApiResponse;
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    throw new Error(sanitizeErrorMessage(raw, [key]));
  }
};
