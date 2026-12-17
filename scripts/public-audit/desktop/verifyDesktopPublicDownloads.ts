type Channel = "stable" | "alpha";
type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const PLATFORMS = ["win-x64", "macos-arm64", "linux-x64"] as const;
const RELEASES_URL = "https://api.github.com/repos/nolotus/nolo/releases";
const REQUEST_TIMEOUT_MS = 20_000;

export function versionFromReleaseTag(tag: string, channel: Channel): string | undefined {
  const pattern = channel === "stable"
    ? /^desktop-stable-v(\d+\.\d+\.\d+)$/
    : /^desktop-alpha-v(\d+\.\d+\.\d+-alpha\.\d+)$/;
  return pattern.exec(tag)?.[1];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class HttpError extends Error {}
class UnreachableError extends Error {}
const MAX_RETRIES = 2;

// Each attempt has its own timeout, including body reads. Only transport errors
// and 5xx are retried; parsing/validation and 4xx must not be retried.
async function request<T>(
  fetchImpl: Fetch, url: string, method: "GET" | "HEAD",
  read: (response: Response) => Promise<T>, headers?: HeadersInit,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let retry = false;
    try {
      const response = await fetchImpl(url, {
        method, redirect: "follow", signal: controller.signal, headers,
      });
      if (response.status !== 200) {
        retry = response.status >= 500 && response.status <= 599;
        await response.body?.cancel();
        throw new HttpError(`状态码异常: HTTP ${response.status}`);
      }
      return await read(response);
    } catch (error) {
      const transport = !(error instanceof HttpError) && !(error instanceof SyntaxError);
      if ((!retry && !transport) || attempt >= MAX_RETRIES) {
        if (!transport) throw error;
        throw new UnreachableError(controller.signal.aborted
          ? `请求超时 (${REQUEST_TIMEOUT_MS}ms)` : errorMessage(error));
      }
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
  }
}

// A Range-ignoring server may return 200 and the entire installer. Read only
// until the first nonempty chunk, then abort/cancel instead of buffering it.
async function probeArtifact(fetchImpl: Fetch, url: string, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new UnreachableError(`GET 挂起超时 (${timeoutMs}ms)`));
      controller.abort();
    }, timeoutMs);
  });
  try {
    await Promise.race([timeout, (async () => {
      const response = await fetchImpl(url, {
        method: "GET", redirect: "follow", signal: controller.signal,
        headers: { Range: "bytes=0-0" },
      });
      // A late response from an injected fetch that ignores abort must not leak.
      if (controller.signal.aborted) {
        void response.body?.cancel().catch(() => {});
        return;
      }
      if (response.status !== 200 && response.status !== 206) {
        void response.body?.cancel().catch(() => {});
        throw new HttpError(`GET 状态码异常: HTTP ${response.status}`);
      }
      if (!response.body) throw new SyntaxError("GET 响应体为空");
      reader = response.body.getReader();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) throw new SyntaxError("GET 响应体为空");
        if (chunk.value.byteLength > 0) return;
      }
    })()]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    // Cancellation itself must not extend the request deadline.
    void reader?.cancel().catch(() => {});
  }
}

export async function latestReleaseVersion(
  channel: Channel, fetchImpl: Fetch = fetch, token?: string,
): Promise<string> {
  const candidates: { version: string; published: string }[] = [];
  // Releases are paginated: unrelated CLI releases must not hide a desktop release.
  for (let page = 1; ; page++) {
    const releases: unknown = await request(fetchImpl, `${RELEASES_URL}?per_page=100&page=${page}`, "GET", async (response) => {
      if (response.status !== 200) throw new Error(`GitHub API 状态码异常: HTTP ${response.status}`);
      return response.json();
    }, { Accept: "application/vnd.github+json", ...(token ? { Authorization: `Bearer ${token}` } : {}) });
    if (!Array.isArray(releases)) throw new Error("GitHub API 返回的 releases 不是数组");
    for (const release of releases) {
      if (!release || release.draft || typeof release.tag_name !== "string" || typeof release.published_at !== "string") continue;
      const version = versionFromReleaseTag(release.tag_name, channel);
      if (version) candidates.push({ version, published: release.published_at });
    }
    if (releases.length < 100) break;
  }
  candidates.sort((a, b) => b.published.localeCompare(a.published));
  if (!candidates[0]) throw new Error(`GitHub Releases 中没有已发布的 desktop ${channel} tag`);
  return candidates[0].version;
}

export async function verifyDesktopPublicDownloads(options: {
  channel?: Channel;
  expectVersion?: string;
  fetchImpl?: Fetch;
  log?: (line: string) => void;
  token?: string;
  artifactTimeoutMs?: number;
} = {}): Promise<{ passed: number; failed: number }> {
  const artifactTimeoutMs = options.artifactTimeoutMs ?? 5_000;
  if (!Number.isFinite(artifactTimeoutMs) || artifactTimeoutMs <= 0) {
    throw new Error("artifactTimeoutMs 必须为正有限数");
  }
  const channel = options.channel ?? "stable";
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? console.log;
  const expected = options.expectVersion ?? await latestReleaseVersion(channel, fetchImpl, options.token);
  const bases = [
    channel === "stable" ? "https://nolo.chat/public/downloads" : "https://us.nolo.chat/public/downloads",
    "https://downloads.nolo.chat",
  ];
  const prefix = channel === "stable" ? "stable" : "canary";
  let passed = 0;
  let failed = 0;
  log(`channel=${channel} expected=${expected}`);
  const row = (base: string, platform: string, check: string, reason?: string) => {
    if (reason) failed++; else passed++;
    log(`${base} / ${platform} / ${check} / ${reason ? `FAIL ${reason}` : "PASS"}`);
  };
  // Two domain workers, serial platforms per domain: global peak <= 2,
  // including retries. Even redirected aliases cannot create a request burst.
  await Promise.all(bases.map(async (base) => {
    for (const platform of PLATFORMS) await checkPlatform(base, platform);
  }));

  async function checkPlatform(base: string, platform: string) {
    let metadata: any;
    let metadataError: string | undefined;
    try {
      const text = await request(fetchImpl, `${base}/${prefix}-${platform}-update.json`, "GET", (response) => response.text());
      try { metadata = JSON.parse(text); }
      catch (error) { throw new SyntaxError(`update.json 非法 JSON: ${errorMessage(error)}`); }
    } catch (error) {
      metadataError = error instanceof UnreachableError
        ? `update.json 不可达: ${errorMessage(error)}`
        : error instanceof HttpError ? `update.json ${errorMessage(error)}` : errorMessage(error);
    }
    if (metadataError) {
      row(base, platform, "update.json", metadataError);
      return;
    }
    const file = metadata?.artifact?.file;
    // Only a filename is allowed: never let metadata send requests to a different domain.
    if (typeof file !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(file)) {
      row(base, platform, "update.json", "metadata 缺 artifact.file（缺失或文件名不合法）");
      return;
    }
    row(base, platform, "update.json", metadata?.version !== expected
      ? `版本不一致: 实际 ${String(metadata?.version)} vs 期望 ${expected}` : undefined);
    try {
      await request(fetchImpl, `${base}/${file}`, "HEAD", async (response) => {
        const rawLength = response.headers.get("content-length");
        if (!rawLength || !/^\d+$/.test(rawLength) || !Number.isSafeInteger(Number(rawLength)) || Number(rawLength) <= 0) {
          throw new SyntaxError("content-length 必须 > 0 且为合法整数");
        }
      });
      await probeArtifact(fetchImpl, `${base}/${file}`, artifactTimeoutMs);
      row(base, platform, "artifact GET");
    } catch (error) {
      row(base, platform, "artifact GET", error instanceof UnreachableError
        ? `产物不可达: ${errorMessage(error)}` : `产物 ${errorMessage(error)}`);
    }
  }
  log(`汇总: 通过 ${passed}, 失败 ${failed}`);
  return { passed, failed };
}

async function main() {
  let channel: Channel = "stable";
  let expectVersion: string | undefined;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--channel" && ["stable", "alpha"].includes(args[i + 1] ?? "")) channel = args[++i] as Channel;
    else if (arg === "--expect-version" && args[i + 1] && !args[i + 1].startsWith("--")) expectVersion = args[++i];
    else throw new Error(`无效参数: ${arg}；用法: --channel stable|alpha [--expect-version <ver>]`);
  }
  const result = await verifyDesktopPublicDownloads({ channel, expectVersion, token: process.env.GITHUB_TOKEN });
  if (result.failed) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`巡检失败: ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
