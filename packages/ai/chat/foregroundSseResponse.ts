export type ForegroundSseReader = Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel" | "releaseLock">;

export type ForegroundSseResponse = {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  reader: ForegroundSseReader | undefined;
};

export type ForegroundSseTransport = (url: string, init: RequestInit) => Promise<ForegroundSseResponse>;

export function readForegroundSseResponse(response: Response): ForegroundSseResponse {
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
    reader: response.ok ? response.body?.getReader?.() : undefined,
  };
}

