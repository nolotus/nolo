import { readForegroundSseResponse, type ForegroundSseTransport } from "./foregroundSseResponse";
export * from "./foregroundSseResponse";

export const openForegroundSse: ForegroundSseTransport = async (url, init) =>
  readForegroundSseResponse(await fetch(url, init));
