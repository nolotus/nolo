import {
  createXReadFailure,
  type XPost,
  type XReaderBackend,
  type XReadResult,
  type XThread,
} from "../types";
import { assertSafeExternalBrowserUrl, clampPositiveInt } from "../../httpUtils";
import { parseVisibleXPostText } from "../visibleTextParser";

export type LocalBrowserReader = {
  readVisiblePost(url: string): Promise<XReadResult<XPost>>;
  readVisibleThread(url: string): Promise<XReadResult<XThread>>;
};

type PlaywrightBrowserLike = {
  close(): Promise<void>;
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<any>;
};

const VIEWPORT = { width: 1280, height: 900 };

function notConnectedFailure() {
  return createXReadFailure({
    code: "not_connected",
    message: "Local browser reader is not connected.",
    nextStep:
      "Start the desktop browser bridge or inject a LocalBrowserReader.",
    backend: "desktop_local_browser",
  });
}

export function createSinglePostLocalBrowserReader(
  readVisiblePost: (url: string) => Promise<XReadResult<XPost>>,
): LocalBrowserReader {
  return {
    readVisiblePost,
    async readVisibleThread(url: string): Promise<XReadResult<XThread>> {
      const postResult = await readVisiblePost(url);
      if (!postResult.ok) {
        return postResult;
      }

      return {
        ok: true,
        backend: "desktop_local_browser",
        fetchedAt: postResult.fetchedAt,
        data: {
          root: postResult.data,
          posts: [postResult.data],
          completeness: "single_post",
          missingReason: "unsupported_content",
        },
      };
    },
  };
}

export function createLocalBrowserBackend(
  reader?: LocalBrowserReader,
): XReaderBackend {
  return {
    name: "desktop_local_browser",
    async readPost(url: string): Promise<XReadResult<XPost>> {
      return reader ? reader.readVisiblePost(url) : notConnectedFailure();
    },
    async readThread(url: string): Promise<XReadResult<XThread>> {
      return reader ? reader.readVisibleThread(url) : notConnectedFailure();
    },
  };
}

export type PlaywrightXReaderOptions = {
  headless?: boolean;
  timeoutMs?: number;
  channel?: "chrome" | "msedge";
};

export type CdpXReaderOptions = {
  endpoint: string;
  timeoutMs?: number;
};

async function closeBrowserWithTimeout(browser: { close(): Promise<void> } | undefined) {
  if (!browser) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      browser.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function createPlaywrightBasedXReader(config: {
  timeoutMs: number;
  openBrowser: (chromium: any, timeoutMs: number) => Promise<PlaywrightBrowserLike>;
  openPage: (browser: PlaywrightBrowserLike) => Promise<any>;
  fallbackError: string;
  nextStep: string;
}): LocalBrowserReader {
  return createSinglePostLocalBrowserReader(async (url: string) => {
    const fetchedAt = new Date().toISOString();
    let browser: PlaywrightBrowserLike | undefined;

    try {
      const safeUrl = assertSafeExternalBrowserUrl(url);
      const { chromium } = await import("playwright");
      browser = await config.openBrowser(chromium, config.timeoutMs);
      const page = await config.openPage(browser);
      page.setDefaultTimeout(config.timeoutMs);
      await page.goto(safeUrl, {
        waitUntil: "domcontentloaded",
        timeout: config.timeoutMs,
      });
      await page.waitForTimeout(2500);
      const visibleText = await page.locator("body").innerText({
        timeout: config.timeoutMs,
      });

      return parseVisibleXPostText(visibleText, { url, fetchedAt });
    } catch (error) {
      return createXReadFailure({
        code: "network_error",
        message: error instanceof Error ? error.message : config.fallbackError,
        nextStep: config.nextStep,
        backend: "desktop_local_browser",
        fetchedAt,
      });
    } finally {
      await closeBrowserWithTimeout(browser);
    }
  });
}

export function createPlaywrightXReader(
  options: PlaywrightXReaderOptions = {},
): LocalBrowserReader {
  const timeoutMs = clampPositiveInt(options.timeoutMs, 20000, 100, 120_000);
  return createPlaywrightBasedXReader({
    timeoutMs,
    openBrowser: (chromium, timeout) =>
      chromium.launch({
        headless: options.headless ?? true,
        timeout,
        channel: options.channel,
      }),
    openPage: (browser) => browser.newPage({ viewport: VIEWPORT }),
    fallbackError: "Unknown local browser read failure.",
    nextStep:
      "Check network access, Playwright browser installation, and X login/challenge state.",
  });
}

export function createCdpXReader(options: CdpXReaderOptions): LocalBrowserReader {
  const timeoutMs = clampPositiveInt(options.timeoutMs, 20000, 100, 120_000);
  return createPlaywrightBasedXReader({
    timeoutMs,
    openBrowser: (chromium, timeout) =>
      chromium.connectOverCDP(options.endpoint, { timeout }),
    openPage: async (browser) => {
      const page = await browser.newPage();
      await page.setViewportSize(VIEWPORT);
      return page;
    },
    fallbackError: "Unknown CDP browser read failure.",
    nextStep:
      "Start Chrome with --remote-debugging-port or check the CDP endpoint.",
  });
}
