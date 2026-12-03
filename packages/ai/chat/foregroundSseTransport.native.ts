import type { ForegroundSseReader, ForegroundSseTransport } from "./foregroundSseResponse";
export * from "./foregroundSseResponse";

// React Native fetch does not guarantee a stream reader. XHR delivers incremental
// text on both platforms and, unlike an auto-reconnecting EventSource, can signal
// EOF and send exactly one POST. Parsing and all turn handling remain shared.
export const openForegroundSse: ForegroundSseTransport = (url, init) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  const signal = init.signal;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let position = 0;
  let opened = false;
  let ended = false;
  let failure: Error | undefined;
  let notify: (() => void) | undefined;
  const finish = (error?: Error) => {
    if (ended) return;
    ended = true;
    failure = error;
    signal?.removeEventListener("abort", abort);
    if (!opened) reject(error ?? new Error("SSE ended before headers"));
    notify?.();
  };
  const cancel = () => {
    chunks.length = 0;
    finish(new Error("SSE cancelled"));
    xhr.abort();
  };
  const abort = () => cancel();
  const reader: ForegroundSseReader = {
    async read() {
      if (!chunks.length && !ended) await new Promise<void>(wake => { notify = wake; });
      notify = undefined;
      const value = chunks.shift();
      if (value) return { done: false, value };
      if (failure) throw failure;
      return { done: true, value: undefined };
    },
    async cancel() { cancel(); },
    releaseLock() { cancel(); },
  };
  const done = () => {
    if (ended || !xhr.status) return;
    const ok = xhr.status >= 200 && xhr.status < 300;
    const eof = xhr.readyState === XMLHttpRequest.DONE;
    if (!opened && (ok || eof)) {
      opened = true;
      resolve({ ok, status: xhr.status, text: async () => xhr.responseText, reader: ok ? reader : undefined });
    }
    if (ok && xhr.readyState >= XMLHttpRequest.LOADING) {
      let chunk = xhr.responseText.slice(position);
      // XHR exposes text, so don't split an emoji across two UTF-8 encodes.
      if (!eof && /[\uD800-\uDBFF]$/.test(chunk)) chunk = chunk.slice(0, -1);
      position += chunk.length;
      if (chunk) { chunks.push(encoder.encode(chunk)); notify?.(); }
    }
    if (eof) finish();
  };
  if (signal?.aborted) { finish(new Error("SSE cancelled")); return; }
  try {
    xhr.open(init.method ?? "GET", url);
    new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value));
    xhr.onprogress = xhr.onreadystatechange = done;
    xhr.onerror = () => finish(new Error("SSE transport disconnected"));
    xhr.onabort = () => finish(new Error("SSE cancelled"));
    xhr.ontimeout = () => finish(new Error("SSE transport timed out"));
    signal?.addEventListener("abort", abort, { once: true });
    xhr.send(typeof init.body === "string" ? init.body : null);
  } catch (error) {
    finish(error instanceof Error ? error : new Error(String(error)));
  }
});
