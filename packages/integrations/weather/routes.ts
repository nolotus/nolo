import { toErrorMessage } from "core/errorMessage";
import { fetchWeatherData } from "./weatherService";

interface WeatherRequest {
  query: Record<string, string>;
}

interface WeatherResponse {
  json(data: object): Response;
  status(code: number): { json(data: object): Response };
}

export async function weatherRouteHandler(
  req: WeatherRequest,
  res: WeatherResponse
) {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);

    const params = req.query.params
      ? req.query.params
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];
    const start = req.query.start;
    const end = req.query.end;

    const hasValidCoords =
      req.query.lat !== undefined &&
      req.query.lat.trim() !== "" &&
      req.query.lng !== undefined &&
      req.query.lng.trim() !== "" &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180;

    if (hasValidCoords && params.length > 0) {
      const queryParams = {
        lat,
        lng,
        params,
        start: start || undefined,
        end: end || undefined,
      };
      const data = await fetchWeatherData(queryParams as any);

      return res.json(data);
    }
    return res.status(400).json({ message: "Invalid query parameters" });
  } catch (error) {
    const message = toErrorMessage(error);
    return res.status(500).json({ message });
  }
}
