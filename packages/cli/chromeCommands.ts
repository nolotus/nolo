/**
 * `nolo chrome status | install | reload` — the TUI's way from "nothing installed" to "an agent in
 * this terminal can drive my real Chrome".
 *
 * This module owns no connector logic. It resolves the connector checkout (`extension/` +
 * `native-host/`), reuses the same installer the desktop app calls
 * (`installNativeHostManifest`), and talks to the running native host through the connector's own
 * client — so installer guarantees (idempotent token, per-platform manifest path) and RPC semantics
 * cannot drift between desktop and CLI.
 *
 * Why three commands and not one: `install` writes files Chrome reads at startup, `reload` is the only
 * way to pick up changed extension code without the desktop app, and `status` has to tell the user
 * *which* of the three is next — manifest missing, token missing, or connector offline are three
 * different fixes.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { toErrorMessage } from "core/errorMessage";
import {
  createChromeConnectorClient,
  NOLO_CHROME_CONNECTOR_DEFAULT_PORTS,
  NOLO_CHROME_CONNECTOR_EXTENSION_ID,
  NOLO_CHROME_CONNECTOR_PROTOCOL_VERSION,
  NOLO_CONNECTOR_EXTENSION_IDS,
  NOLO_FIREFOX_CONNECTOR_EXTENSION_ID,
  REQUIRED_CHROME_CONNECTOR_FEATURES,
  resolveUploadRoots,
  type ChromeConnectorClient,
} from "../desktop-chrome-connector/chromeConnector";
import {
  extensionIdFromPublicKey,
  installNativeHostManifest,
  resolveNativeHostInstallPaths,
} from "./chromeNativeHost";

type EnvLike = Record<string, string | undefined>;
type OutputLike = { write(chunk: string): unknown };
type RequestChrome = ChromeConnectorClient["request"];

type InstallOptions = {
  home?: string;
  connectorRoot?: string;
  platform?: string;
  extensionId?: string;
  nodePath?: string;
  /** Which browser's native messaging manifest to write; defaults to Chrome. */
  browser?: "chrome" | "firefox";
};

type InstallResult = {
  extensionId: string;
  nodePath: string;
  tokenPath: string;
  nativeManifestPath: string;
  wrapperPath: string;
  supportDir: string;
  extensionManifestPath: string;
  connectorRoot: string;
};

export type ChromeCommandDeps = {
  env?: EnvLike;
  output?: OutputLike;
  /** Overrides process.platform (tests). */
  platform?: string;
  /** Overrides env.HOME (tests). */
  home?: string;
  /** Explicit connector checkout; skips auto-detection (tests / non-repo installs). */
  connectorRoot?: string;
  /** RPC override (tests, alternate ports). Used for both browsers unless `requestChromeFor` is set. */
  requestChrome?: RequestChrome;
  /** Per-browser RPC override (tests); lets one build be online while the other is offline. */
  requestChromeFor?: (browser: ConnectorBrowser) => RequestChrome;
  /** Installer override (tests); defaults to the shared installer. */
  installNativeHost?: (options?: InstallOptions) => InstallResult;
  /** Node executable the generated wrapper must exec (tests / unusual installs). */
  nodePath?: string;
  /** Override for online build sha fetch (tests / offline). */
  fetchOnlineBuildSha?: () => Promise<string | null>;
  /** Override for local head sha resolution (tests). */
  resolveLocalHeadSha?: () => string | null;
  /** Override for sha comparison (tests). */
  compareDeployShas?: (localSha: string | null, onlineSha: string | null) => DeploySyncStatus;
};

/**
 * Connector checkout locations relative to this module (`packages/cli`):
 * - dev / monorepo: `../desktop-chrome-connector`;
 * - the same layouts the desktop runtime probes, so a copied/installed tree can still be found.
 * The first candidate containing `extension/manifest.json` wins.
 */
export const CLI_CONNECTOR_ROOT_CANDIDATES = [
  "../desktop-chrome-connector",
  "../../desktop-chrome-connector",
  "../integrations/connector",
  "../../integrations/connector",
] as const;

/** Every feature the tool family needs; the four the extension advertises when it is fully capable. */
export const FULL_SUPPORT_CHROME_FEATURES = [
  ...new Set(Object.values(REQUIRED_CHROME_CONNECTOR_FEATURES).flat()),
].sort();

/** Connector builds whose id the handshake accepts as first-class (see NOLO_CONNECTOR_EXTENSION_IDS). */
export type ConnectorBrowser = "chrome" | "firefox";

/**
 * Features the Firefox build of the same connector cannot advertise: no `chrome.debugger`
 * (console/network reads) and no CDP file-input path (`set_files` is refused there).
 * Everything else — tabs, compact observation, action gate, screenshot — is supported.
 */
export const FIREFOX_UNAVAILABLE_FEATURES = ["browser_debug", "file_upload", "eval"] as const;

/** Map a connected `connector_info.extensionId` back to its build, or null when unrecognized. */
export function resolveConnectorBrowser(extensionId: string | null): ConnectorBrowser | null {
  if (!extensionId) return null;
  if (extensionId === NOLO_FIREFOX_CONNECTOR_EXTENSION_ID) return "firefox";
  if (NOLO_CONNECTOR_EXTENSION_IDS.includes(extensionId)) return "chrome";
  return null;
}

/** Features a connected build is expected to advertise — the Firefox build drops the debugger-gated ones. */
export function expectedFeaturesForBrowser(browser: ConnectorBrowser | null): string[] {
  return browser === "firefox"
    ? FULL_SUPPORT_CHROME_FEATURES.filter(
        (feature) => !(FIREFOX_UNAVAILABLE_FEATURES as readonly string[]).includes(feature),
      )
    : FULL_SUPPORT_CHROME_FEATURES;
}

function browserLabel(browser: ConnectorBrowser | null): string {
  return browser === "firefox" ? "Firefox" : browser === "chrome" ? "Chrome" : "browser";
}

export type DeploySyncStatus = "in sync" | "local ahead" | "online ahead" | "diverged" | "unknown";

export type DeployStatusReport = {
  localSha: string | null;
  onlineSha: string | null;
  sync: DeploySyncStatus;
};

export async function fetchOnlineBuildSha(
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = 3000,
): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetchImpl("https://us.nolo.chat/public/latest-assets.json", {
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    if (!res.ok) return null;
    const data = (await res.json()) as { buildSha?: unknown };
    return typeof data?.buildSha === "string" ? data.buildSha : null;
  } catch {
    return null;
  }
}

export function resolveLocalHeadSha(): string | null {
  try {
    const result = spawnSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status === 0 && typeof result.stdout === "string") {
      const sha = result.stdout.trim();
      return sha.length >= 7 ? sha : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function compareDeployShas(
  localSha: string | null,
  onlineSha: string | null,
): DeploySyncStatus {
  if (!localSha || !onlineSha) return "unknown";
  if (localSha === onlineSha || localSha.slice(0, 7) === onlineSha.slice(0, 7)) {
    return "in sync";
  }
  try {
    const localAhead = spawnSync("git", ["merge-base", "--is-ancestor", onlineSha, localSha], {
      timeout: 3000,
      stdio: ["ignore", "ignore", "ignore"],
    });
    if (localAhead.status === 0) return "local ahead";

    const onlineAhead = spawnSync("git", ["merge-base", "--is-ancestor", localSha, onlineSha], {
      timeout: 3000,
      stdio: ["ignore", "ignore", "ignore"],
    });
    if (onlineAhead.status === 0) return "online ahead";

    const objCheck = spawnSync("git", ["cat-file", "-e", `${onlineSha}^{commit}`], {
      timeout: 3000,
      stdio: ["ignore", "ignore", "ignore"],
    });
    if (objCheck.status === 0) {
      return "diverged";
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * One build's slice of `nolo browser status`. Chrome and Firefox are two独立 endpoints with two
 * extension ids and two native manifests; a status that only reports Chrome reads "offline" while the
 * Firefox connector is perfectly usable, so every status run probes both and reports both.
 */
export type ConnectorBrowserStatus = {
  browser: ConnectorBrowser;
  /** RPC endpoint this build listens on (127.0.0.1:38947 Chrome / 38948 Firefox, env-overridable). */
  endpoint: string;
  /** Extension id this build reports in `connector_info` (Chrome store id / Firefox Gecko id). */
  expectedExtensionId: string;
  nativeHost: {
    manifestPath: string | null;
    installed: boolean;
    /** Where this checkout *would* point the manifest (`path` field), as resolved for this platform. */
    wrapperPath: string | null;
    /** `path` recorded in the installed manifest, as read back; null when absent/unreadable. */
    installedWrapperPath: string | null;
    wrapperPathMatches: boolean;
    allowedOriginMatches: boolean;
  };
  token: {
    path: string | null;
    present: boolean;
  };
  rpc: {
    online: boolean;
    extensionId: string | null;
    /** Which build answered, resolved from the extension id; null when offline or unrecognized. */
    build: ConnectorBrowser | null;
    protocolVersion: string | null;
    features: string[];
    error?: { code: string; message: string };
  };
  /**
   * Mirrors what `nolo browser <op>` auto-selection actually tests per endpoint (a `connector_info`
   * that answers with an extension id) — see `defaultProbeBrowser` in chromeOpsCommands.ts. An
   * unrecognized id still counts: it is a connector, just not one of the two known builds, and the
   * routing layer would use it. `rpc.build` says which build actually answered.
   */
  usable: boolean;
};

export type ConnectorBrowsersReport = {
  chrome: ConnectorBrowserStatus;
  firefox: ConnectorBrowserStatus;
  /** Builds whose RPC answered as themselves. */
  online: ConnectorBrowser[];
  /** Build a bare `nolo browser <op>` (and the single-browser fields below) resolves to. */
  autoSelected: ConnectorBrowser | null;
  /**
   * True when both builds are usable: an unqualified call then fails with
   * `MULTIPLE_BROWSERS_AVAILABLE`, so `--browser chrome|firefox` is mandatory.
   */
  requiresExplicitBrowser: boolean;
  /** `--browser` passed on the command line, if any (pins the single-browser fields below). */
  explicit: ConnectorBrowser | null;
  /** Which build the legacy single-browser fields (`rpc`, `nativeHost`, `token`) describe. */
  selected: ConnectorBrowser | null;
};

export type ChromeConnectorStatusReport = {
  ok: boolean;
  connectorRoot: string | null;
  /** Why the connector checkout could not be resolved (only set when `connectorRoot` is null). */
  connectorRootError?: string;
  extension: {
    path: string | null;
    expectedId: string;
  };
  nativeHost: {
    /** False when the platform has no supported install (win32). */
    supported: boolean;
    /** Why the platform is unsupported (only set when `supported` is false). */
    platformError?: string;
    installed: boolean;
    manifestPath: string | null;
    wrapperPath: string | null;
    /** `path` recorded in the installed manifest, as read back. */
    installedWrapperPath: string | null;
    wrapperPathMatches: boolean;
    allowedOriginMatches: boolean;
    /** Which build's manifest these checks describe: the connected build, else the one that exists. */
    browser: ConnectorBrowser | null;
  };
  token: {
    path: string | null;
    present: boolean;
  };
  uploadRoots: {
    roots: string[];
    isDefault: boolean;
    error?: string;
  };
  deploy: DeployStatusReport;
  rpc: {
    online: boolean;
    extensionId: string | null;
    protocolVersion: string | null;
    features: string[];
    /** Which known build is connected; null when offline or the id is unrecognized. */
    browser: ConnectorBrowser | null;
    missingFeatures: string[];
    expectedProtocolVersion: string;
    error?: { code: string; message: string };
  };
  /** Both builds, always probed — this is what makes "Chrome asleep, Firefox fine" visible. */
  browsers: ConnectorBrowsersReport;
  nextStep: string;
};

function pickCliConnectorRoot(candidates: readonly string[]) {
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate, "extension", "manifest.json"))) return candidate;
  }
  return null;
}

/**
 * Resolves the connector checkout the CLI should install from.
 *
 * `NOLO_CHROME_CONNECTOR_ROOT` wins when set, but a bogus value is an error rather than a silent
 * fallback — installing a manifest that points at some other checkout is exactly the confusion
 * `status` exists to prevent.
 */
export function resolveCliConnectorRoot(args: {
  env?: EnvLike;
  moduleDir?: string;
} = {}) {
  const env = args.env ?? process.env;
  const moduleDir = args.moduleDir ?? import.meta.dir;
  const override = (env.NOLO_CHROME_CONNECTOR_ROOT ?? "").trim();
  if (override) {
    const resolvedOverride = resolve(override);
    if (!existsSync(resolve(resolvedOverride, "extension", "manifest.json"))) {
      throw new Error(
        `NOLO_CHROME_CONNECTOR_ROOT is set to ${resolvedOverride}, but it contains no extension/manifest.json. ` +
          "Unset it or point it at a Nolo Chrome connector checkout.",
      );
    }
    return resolvedOverride;
  }
  const candidates = CLI_CONNECTOR_ROOT_CANDIDATES.map((relative) =>
    resolve(moduleDir, relative),
  );
  const found = pickCliConnectorRoot(candidates);
  if (!found) {
    throw new Error(
      "Nolo Chrome connector sources not found. Run the CLI from a repo checkout that contains " +
        `packages/desktop-chrome-connector, or set NOLO_CHROME_CONNECTOR_ROOT. Probed: ${candidates.join(", ")}`,
    );
  }
  return found;
}

/**
 * Detects a throwaway checkout (git worktree) before `install` writes a wrapper into the user's real
 * Chrome profile.
 *
 * A linked worktree looks exactly like a real checkout to the installer, but the wrapper it writes
 * embeds absolute paths inside that worktree — so once the worktree is removed, Chrome keeps
 * launching a wrapper whose node script is gone and the connector dies silently. This is not
 * theoretical: the TUI feature itself is developed and verified from `.worktrees/…`, which is
 * precisely where `nolo chrome install` would run.
 *
 * Detection: a linked worktree's repo root holds a `.git` *file* whose content is
 * `gitdir: <main>/.git/worktrees/<name>`. When that marker is gone the path shape decides — but only
 * when `.worktrees` sits *below* a real checkout root, so a repository that merely lives under a
 * directory called `.worktrees` is never refused.
 */
export function detectWorktreeCheckout(connectorRoot: string): {
  worktreeRoot: string;
  mainRoot: string | null;
} | null {
  const resolvedRoot = resolve(connectorRoot);
  let dir = resolvedRoot;
  let checkoutRoot: string | null = null;
  for (let depth = 0; depth < 8; depth += 1) {
    const gitEntry = resolve(dir, ".git");
    if (existsSync(gitEntry)) {
      let isGitFile: boolean | null = null;
      try {
        isGitFile = statSync(gitEntry).isFile();
      } catch {
        // Unreadable marker: fall through to the path-based heuristic (fail-safe).
      }
      if (isGitFile === true) {
        try {
          const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitEntry, "utf8"));
          const gitDir = match ? resolve(dir, match[1].trim()) : null;
          if (gitDir && gitDir.split(/[\\/]+/).includes("worktrees")) {
            return { worktreeRoot: dir, mainRoot: resolve(gitDir, "..", "..", "..") };
          }
        } catch {
          // Unreadable .git marker: fall through to the path-based heuristic.
        }
      } else if (isGitFile === false) {
        // `.git` is a directory: this is a real checkout root. It may still *contain* a worktree
        // (`<checkout>/.worktrees/<name>`), which is what the path heuristic below checks.
        checkoutRoot = dir;
      }
      break;
    }
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }

  const segments = resolvedRoot.split(/[\\/]+/);
  const markerIndex = segments.indexOf(".worktrees");
  if (markerIndex <= 0) return null;
  // The marker must sit *below* the checkout root (a worktree of that checkout), never above it —
  // that is what keeps a repository whose own path merely contains `.worktrees` (e.g. the main
  // checkout living in `/srv/.worktrees/repo`) from being refused.
  if (checkoutRoot) {
    const checkoutDepth = resolve(checkoutRoot).split(/[\\/]+/).length;
    if (markerIndex < checkoutDepth) return null;
  }
  return {
    worktreeRoot: segments.slice(0, markerIndex + 2).join("/"),
    mainRoot: segments.slice(0, markerIndex).join("/") || "/",
  };
}

function readExtensionManifest(connectorRoot: string): Record<string, unknown> | null {
  try {
    return JSON.parse(
      readFileSync(resolve(connectorRoot, "extension", "manifest.json"), "utf8"),
    ) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readJsonFile(path: string): Record<string, any> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}

/**
 * RPC endpoint for one build, mirroring the connector's own rule (`connectorEndpointForBrowser` in
 * chromeConnector.ts): a single explicit `NOLO_CHROME_CONNECTOR_RPC_URL` overrides both builds, the
 * per-browser port env vars default to 38947 (Chrome) / 38948 (Firefox). `status` prints this so the
 * "which port did we even try" question never needs a source dive.
 */
function resolveConnectorEndpoint(browser: ConnectorBrowser, env: EnvLike): string {
  const explicitUrl = (env.NOLO_CHROME_CONNECTOR_RPC_URL ?? "").trim();
  if (explicitUrl) return explicitUrl;
  const port =
    browser === "firefox" ? env.NOLO_FIREFOX_CONNECTOR_PORT : env.NOLO_CHROME_CONNECTOR_PORT;
  return `http://127.0.0.1:${port || NOLO_CHROME_CONNECTOR_DEFAULT_PORTS[browser]}/rpc`;
}

async function probeConnectorRpc(requestChrome: RequestChrome) {
  try {
    const connectorInfo = (await requestChrome("connector_info", {})) ?? {};
    const features = Array.isArray((connectorInfo as { features?: unknown }).features)
      ? ((connectorInfo as { features: unknown[] }).features.filter(
          (entry): entry is string => typeof entry === "string",
        ))
      : [];
    return {
      online: true as const,
      extensionId:
        typeof (connectorInfo as { extensionId?: unknown }).extensionId === "string"
          ? ((connectorInfo as { extensionId: string }).extensionId)
          : null,
      protocolVersion:
        typeof (connectorInfo as { protocolVersion?: unknown }).protocolVersion === "string"
          ? ((connectorInfo as { protocolVersion: string }).protocolVersion)
          : null,
      features,
    };
  } catch (error) {
    return {
      online: false as const,
      extensionId: null,
      protocolVersion: null,
      features: [] as string[],
      error: {
        code: (error as { code?: string })?.code ?? "CHROME_CONNECTOR_ERROR",
        message: toErrorMessage(error),
      },
    };
  }
}

const CONNECTOR_BROWSER_ORDER = ["chrome", "firefox"] as const;

/**
 * Stands in for an endpoint this run deliberately did not dial (see the shared-override rule in
 * `buildChromeConnectorStatus`). Same error shape the real client throws when nothing listens, so the
 * probe classifies it as "offline" instead of leaking a fake success into the report.
 */
const notProbedRequest: RequestChrome = async () => {
  throw Object.assign(new Error("endpoint not probed (a shared request override pins the other one)"), {
    code: "CHROME_CONNECTOR_UNAVAILABLE",
  });
};

/** Extension id each build reports in `connector_info` (see CONNECTOR_BROWSER_EXTENSION_IDS). */
function expectedExtensionIdFor(browser: ConnectorBrowser, chromeExtensionId: string): string {
  return browser === "firefox" ? NOLO_FIREFOX_CONNECTOR_EXTENSION_ID : chromeExtensionId;
}

/**
 * RPC client per build, honouring the injected overrides (tests / alternate ports). Shared by `status`
 * and `doctor` so a diagnostic run can never dial an endpoint the status scan deliberately skipped:
 * with a shared `requestChrome` override only `sharedOverrideTarget` is real and every other build
 * answers with the "not probed" rejection.
 */
function makeRequestFor(
  args: Pick<ChromeCommandDeps, "requestChrome" | "requestChromeFor">,
  sharedOverrideTarget: ConnectorBrowser,
): (browser: ConnectorBrowser) => RequestChrome {
  return (browser) => {
    const perBrowser = args.requestChromeFor?.(browser);
    if (perBrowser) return perBrowser;
    if (!args.requestChrome) return createChromeConnectorClient({ browser }).request;
    return browser === sharedOverrideTarget ? args.requestChrome : notProbedRequest;
  };
}

/**
 * Probes both endpoints. Never throws: an offline build is a value, not an error — the whole point of
 * reporting per browser is that one can be asleep while the other answers.
 */
async function probeBrowserStatuses(args: {
  env: EnvLike;
  chromeExtensionId: string;
  requestFor: (browser: ConnectorBrowser) => RequestChrome;
}): Promise<Record<ConnectorBrowser, ConnectorBrowserStatus>> {
  const entries = await Promise.all(
    CONNECTOR_BROWSER_ORDER.map(async (browser) => {
      const probe = await probeConnectorRpc(args.requestFor(browser));
      const build = probe.online ? resolveConnectorBrowser(probe.extensionId) : null;
      const status: ConnectorBrowserStatus = {
        browser,
        endpoint: resolveConnectorEndpoint(browser, args.env),
        expectedExtensionId: expectedExtensionIdFor(browser, args.chromeExtensionId),
        nativeHost: {
          manifestPath: null,
          installed: false,
          wrapperPath: null,
          installedWrapperPath: null,
          wrapperPathMatches: false,
          allowedOriginMatches: false,
        },
        token: { path: null, present: false },
        rpc: {
          online: probe.online,
          extensionId: probe.extensionId,
          build,
          protocolVersion: probe.protocolVersion,
          features: probe.features,
          ...(probe.online ? {} : { error: probe.error }),
        },
        usable: probe.online,
      };
      return [browser, status] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<ConnectorBrowser, ConnectorBrowserStatus>;
}

/**
 * Selection summary. Mirrors the ops commands' routing rule exactly: one usable build → picked
 * automatically; both usable → an unqualified call fails with `MULTIPLE_BROWSERS_AVAILABLE`.
 */
function summarizeBrowsers(
  statuses: Record<ConnectorBrowser, ConnectorBrowserStatus>,
  explicit: ConnectorBrowser | null,
): ConnectorBrowsersReport {
  const online = CONNECTOR_BROWSER_ORDER.filter((browser) => statuses[browser].usable);
  const requiresExplicitBrowser = online.length > 1;
  const autoSelected = requiresExplicitBrowser ? null : (online[0] ?? null);
  return {
    chrome: statuses.chrome,
    firefox: statuses.firefox,
    online: [...online],
    autoSelected,
    requiresExplicitBrowser,
    explicit,
    // Falls back to Chrome only to keep the legacy single-browser fields non-null-shaped (the old
    // report always described the Chrome endpoint when nothing was connected).
    selected: explicit ?? autoSelected ?? "chrome",
  };
}

/** Fills one build's manifest/token facts; a platform without a manifest path leaves them unset. */
function fillBrowserInstallFacts(
  status: ConnectorBrowserStatus,
  args: { home: string; connectorRoot: string; platform: string; chromeExtensionId: string },
) {
  try {
    const paths = resolveNativeHostInstallPaths({
      home: args.home,
      connectorRoot: args.connectorRoot,
      platform: args.platform,
      browser: status.browser,
    });
    const installedManifest = existsSync(paths.nativeManifestPath)
      ? readJsonFile(paths.nativeManifestPath)
      : null;
    status.nativeHost = {
      manifestPath: paths.nativeManifestPath,
      installed: installedManifest !== null,
      // Doctor 的 native_host 检查读的是 per-browser facts；不在这里落两条路径，它就只能说
      // 「指向另一个 checkout」而给不出「装的是谁 / 应该是谁」。
      wrapperPath: paths.wrapperPath,
      installedWrapperPath:
        typeof installedManifest?.path === "string" ? installedManifest.path : null,
      wrapperPathMatches:
        typeof installedManifest?.path === "string" && installedManifest.path === paths.wrapperPath,
      allowedOriginMatches:
        status.browser === "firefox"
          ? Array.isArray(installedManifest?.allowed_extensions) &&
            installedManifest.allowed_extensions.includes(NOLO_FIREFOX_CONNECTOR_EXTENSION_ID)
          : Array.isArray(installedManifest?.allowed_origins) &&
            installedManifest.allowed_origins.includes(
              `chrome-extension://${args.chromeExtensionId}/`,
            ),
    };
    status.token = { path: paths.tokenPath, present: false };
    if (existsSync(paths.tokenPath)) {
      try {
        status.token.present = readFileSync(paths.tokenPath, "utf8").trim().length > 0;
      } catch {
        status.token.present = false;
      }
    }
  } catch {
    // Unsupported platform (or unresolvable paths): the per-browser block reports RPC only.
  }
}

function resolveStatusNextStep(report: ChromeConnectorStatusReport) {
  // Advice follows the manifest that was actually checked (connected build, else the one that
  // exists) so an offline Firefox-only setup is not told to install a Chrome manifest.
  const targetBrowser = report.rpc.browser ?? report.nativeHost.browser;
  const installCmd =
    targetBrowser === "firefox"
      ? "nolo chrome install --browser firefox"
      : "nolo chrome install";
  const connectedLabel = browserLabel(targetBrowser);
  const browserText = connectedLabel === "browser" ? "the browser" : connectedLabel;
  if (!report.connectorRoot) {
    if (report.rpc.online && report.rpc.protocolVersion === report.rpc.expectedProtocolVersion) {
      return (
        "The Nolo Browser Connector is online, but this CLI cannot see a connector checkout, so `nolo chrome " +
        "install` / manifest checks are unavailable here. Set NOLO_CHROME_CONNECTOR_ROOT (or run the " +
        "CLI from a repo checkout) to enable them."
      );
    }
    return (
      "Run the CLI from a repo checkout that contains packages/desktop-chrome-connector, " +
      "or set NOLO_CHROME_CONNECTOR_ROOT to one, then rerun `nolo chrome status`."
    );
  }
  if (!report.nativeHost.supported) {
    return (
      "This platform has no supported native messaging host install (Chrome looks the host up " +
      `through a registry value on Windows), so non-interactive install is not available: ${report.nativeHost.platformError ?? "unsupported platform"}`
    );
  }
  if (!report.nativeHost.installed || !report.token.present) {
    return installCmd;
  }
  if (!report.nativeHost.wrapperPathMatches || !report.nativeHost.allowedOriginMatches) {
    const installedWrapperPath = report.nativeHost.installedWrapperPath;
    // A healthy install owned by a *different* checkout (the common worktree case) is a fact to
    // report, not a reason to reinstall: suggesting `nolo chrome install` here is how the user gets
    // walked into pointing Chrome at a checkout that is about to be deleted.
    if (
      !report.nativeHost.wrapperPathMatches &&
      installedWrapperPath &&
      installedWrapperPath !== report.nativeHost.wrapperPath &&
      existsSync(installedWrapperPath)
    ) {
      return (
        `Native host is installed for a different checkout (${installedWrapperPath}); this CLI is ` +
        `looking at ${report.connectorRoot}. Run \`nolo chrome status\` from the checkout that ` +
        `installed it, or run \`${installCmd}\` from here only if ${browserText} should switch to this one.`
      );
    }
    return (
      `${installCmd} (the installed manifest does not point at this checkout's wrapper / ` +
      `extension id, which ${browserText} silently ignores)`
    );
  }
  if (!report.rpc.online) {
    return (
      `Load the unpacked extension from ${report.extension.path} in chrome://extensions (Chrome) ` +
      "or about:debugging#/runtime/this-firefox (Firefox), or install the Nolo Browser Connector " +
      "from https://nolo.chat/downloads, then rerun `nolo chrome status`."
    );
  }
  if (report.rpc.extensionId && report.rpc.browser === null) {
    return (
      `The connected extension (${report.rpc.extensionId}) is not a recognized Nolo Browser ` +
      "Connector build; reload it (`nolo chrome reload`) or remove the other copy, then rerun " +
      "`nolo chrome status`."
    );
  }
  if (report.rpc.protocolVersion !== report.rpc.expectedProtocolVersion) {
    return (
      "nolo chrome reload (the running extension does not speak protocol " +
      `${report.rpc.expectedProtocolVersion}; a reload restarts the worker with the files on disk)`
    );
  }
  if (report.rpc.missingFeatures.length > 0) {
    return (
      `nolo chrome reload (the running extension is missing ${report.rpc.missingFeatures.join(", ")}); ` +
      "if that persists, the checkout's extension is older than the CLI expects."
    );
  }
  if (report.browsers.requiresExplicitBrowser) {
    return (
      "Both Chrome and Firefox connectors are online, so every unqualified `nolo browser <op>` call " +
      "fails with MULTIPLE_BROWSERS_AVAILABLE: pass --browser chrome or --browser firefox. The " +
      `single-browser lines above describe ${browserLabel(report.browsers.selected)} (--browser, else Chrome).`
    );
  }
  return `The Nolo Browser Connector is online (${connectedLabel}): connector tools execute against this ${connectedLabel} profile.`;
}

export async function buildChromeConnectorStatus(
  args: Omit<ChromeCommandDeps, "installNativeHost" | "nodePath"> & { browser?: ConnectorBrowser } = {},
): Promise<ChromeConnectorStatusReport> {
  const env = args.env ?? process.env;
  const home = args.home ?? env.HOME ?? "";
  const platform = args.platform ?? process.platform;
  const browserTarget = args.browser;

  let connectorRoot: string | null = args.connectorRoot ?? null;
  let rootError: string | null = null;
  if (!connectorRoot) {
    try {
      connectorRoot = resolveCliConnectorRoot({ env });
    } catch (error) {
      rootError = toErrorMessage(error);
    }
  }

  const extensionManifest = connectorRoot ? readExtensionManifest(connectorRoot) : null;
  const expectedId =
    extensionManifest && typeof extensionManifest.key === "string"
      ? extensionIdFromPublicKey(extensionManifest.key)
      : NOLO_CHROME_CONNECTOR_EXTENSION_ID;

  // Both builds are probed on every status run (in parallel, ~400ms worst case), before the report is
  // shaped: `status` under-reporting Firefox is the bug this answers — Chrome's worker being asleep
  // must not read as "the connector is down".
  // A shared `requestChrome` override (tests, alternate port) stands for the ONE endpoint this run is
  // about: `--browser`, else Chrome. The other build is reported offline instead of dialing its real
  // port — a test or an alternate-port install must never reach the user's browser, and letting one
  // stub answer both endpoints would invent a MULTIPLE_BROWSERS_AVAILABLE that nobody observed.
  const sharedOverrideTarget: ConnectorBrowser = browserTarget ?? "chrome";
  const requestFor = makeRequestFor(args, sharedOverrideTarget);
  const browserStatuses = await probeBrowserStatuses({
    env,
    chromeExtensionId: expectedId,
    requestFor,
  });
  const browsersReport = summarizeBrowsers(browserStatuses, browserTarget ?? null);

  const report: ChromeConnectorStatusReport = {
    ok: false,
    connectorRoot,
    extension: {
      path: connectorRoot ? resolve(connectorRoot, "extension") : null,
      expectedId,
    },
    nativeHost: {
      supported: true,
      installed: false,
      manifestPath: null,
      wrapperPath: null,
      installedWrapperPath: null,
      wrapperPathMatches: false,
      allowedOriginMatches: false,
      browser: null,
    },
    token: { path: null, present: false },
    uploadRoots: { roots: [], isDefault: false },
    deploy: {
      localSha: null,
      onlineSha: null,
      sync: "unknown",
    },
    rpc: {
      online: false,
      extensionId: null,
      protocolVersion: null,
      features: [],
      browser: null,
      missingFeatures: [...FULL_SUPPORT_CHROME_FEATURES],
      expectedProtocolVersion: NOLO_CHROME_CONNECTOR_PROTOCOL_VERSION,
    },
    browsers: browsersReport,
    nextStep: "",
  };

  try {
    const rootsInfo = resolveUploadRoots({ ...env, ...(home ? { HOME: home } : {}) });
    report.uploadRoots = {
      roots: rootsInfo.roots,
      isDefault: rootsInfo.isDefault,
    };
  } catch (error) {
    report.uploadRoots = {
      roots: [],
      isDefault: false,
      error: toErrorMessage(error),
    };
  }

  let localHeadSha: string | null = null;
  try {
    localHeadSha = (args.resolveLocalHeadSha ?? resolveLocalHeadSha)();
  } catch {
    localHeadSha = null;
  }

  let onlineBuildSha: string | null = null;
  try {
    onlineBuildSha = await (args.fetchOnlineBuildSha ?? fetchOnlineBuildSha)();
  } catch {
    onlineBuildSha = null;
  }

  let sync: DeploySyncStatus = "unknown";
  try {
    const compareShas = args.compareDeployShas ?? compareDeployShas;
    sync = compareShas(localHeadSha, onlineBuildSha);
  } catch {
    sync = "unknown";
  }

  report.deploy = {
    localSha: localHeadSha,
    onlineSha: onlineBuildSha,
    sync,
  };

  // Token + 127.0.0.1 only, so the live probe runs even when no checkout was found: an installed CLI
  // pointing at a desktop-installed native host is a healthy state and must not read as "offline".
  // The probe itself already ran for BOTH builds above; the fields below describe the one this run is
  // about: an explicit --browser, else the auto-selected build, else Chrome (the legacy default).
  const selectedBrowser: ConnectorBrowser = browsersReport.selected ?? "chrome";
  const probe = browserStatuses[selectedBrowser].rpc;
  report.rpc.online = probe.online;
  report.rpc.extensionId = probe.extensionId;
  report.rpc.protocolVersion = probe.protocolVersion;
  report.rpc.features = probe.features;
  report.rpc.browser = probe.online
    ? (resolveConnectorBrowser(probe.extensionId) ??
       (probe.extensionId === expectedId ? "chrome" : null))
    : null;
  report.rpc.missingFeatures = expectedFeaturesForBrowser(report.rpc.browser).filter(
    (feature) => !probe.features.includes(feature),
  );
  if (!probe.online) report.rpc.error = probe.error;

  if (!connectorRoot) {
    if (rootError) report.connectorRootError = rootError;
    report.nativeHost.browser = report.rpc.browser;
    report.ok =
      report.rpc.online &&
      report.rpc.browser !== null &&
      probe.protocolVersion === NOLO_CHROME_CONNECTOR_PROTOCOL_VERSION &&
      report.rpc.missingFeatures.length === 0;
    report.nextStep = resolveStatusNextStep(report);
    return report;
  }

  // An explicit --browser pins which manifest to audit; otherwise follow the connected build (a
  // live Firefox session is checked against the Mozilla manifest's `allowed_extensions` gecko id).
  // With nothing connected, prefer whichever manifest exists so a Firefox-only setup is not told
  // to install a Chrome manifest it does not need.
  let manifestBrowser: ConnectorBrowser =
    browserTarget ?? (report.rpc.browser === "firefox" ? "firefox" : "chrome");
  if (!report.rpc.browser) {
    try {
      const chromeManifestPath = resolveNativeHostInstallPaths({
        home,
        connectorRoot,
        platform,
        browser: "chrome",
      }).nativeManifestPath;
      const firefoxManifestPath = resolveNativeHostInstallPaths({
        home,
        connectorRoot,
        platform,
        browser: "firefox",
      }).nativeManifestPath;
      if (!existsSync(chromeManifestPath) && existsSync(firefoxManifestPath)) {
        manifestBrowser = "firefox";
      }
    } catch {
      // Unsupported platform: keep the Chrome default; the paths resolution below reports it.
    }
  }
  report.nativeHost.browser = manifestBrowser;

  let paths: ReturnType<typeof resolveNativeHostInstallPaths> | null = null;
  try {
    paths = resolveNativeHostInstallPaths({
      home,
      connectorRoot,
      platform,
      browser: manifestBrowser,
    });
  } catch (error) {
    // An unsupported platform must produce a status answer, not a crash.
    report.nativeHost.supported = false;
    report.nativeHost.platformError = toErrorMessage(error);
    report.nextStep = resolveStatusNextStep(report);
    return report;
  }

  report.nativeHost.manifestPath = paths.nativeManifestPath;
  report.nativeHost.wrapperPath = paths.wrapperPath;
  report.token.path = paths.tokenPath;

  // Per-build manifest/token facts for BOTH builds (the block above only covers the selected one).
  if (connectorRoot) {
    for (const browser of CONNECTOR_BROWSER_ORDER) {
      fillBrowserInstallFacts(browserStatuses[browser], {
        home,
        connectorRoot,
        platform,
        chromeExtensionId: expectedId,
      });
    }
  }

  const installedManifest = existsSync(paths.nativeManifestPath)
    ? readJsonFile(paths.nativeManifestPath)
    : null;
  report.nativeHost.installed = installedManifest !== null;
  report.nativeHost.installedWrapperPath =
    typeof installedManifest?.path === "string" ? installedManifest.path : null;
  report.nativeHost.wrapperPathMatches =
    report.nativeHost.installedWrapperPath === paths.wrapperPath;
  report.nativeHost.allowedOriginMatches =
    manifestBrowser === "firefox"
      ? Array.isArray(installedManifest?.allowed_extensions) &&
        installedManifest.allowed_extensions.includes(NOLO_FIREFOX_CONNECTOR_EXTENSION_ID)
      : Array.isArray(installedManifest?.allowed_origins) &&
        installedManifest.allowed_origins.includes(`chrome-extension://${expectedId}/`);

  if (existsSync(paths.tokenPath)) {
    try {
      report.token.present = readFileSync(paths.tokenPath, "utf8").trim().length > 0;
    } catch {
      report.token.present = false;
    }
  }

  report.ok =
    report.nativeHost.supported &&
    report.nativeHost.installed &&
    report.nativeHost.wrapperPathMatches &&
    report.nativeHost.allowedOriginMatches &&
    report.token.present &&
    probe.online &&
    report.rpc.browser !== null &&
    probe.protocolVersion === NOLO_CHROME_CONNECTOR_PROTOCOL_VERSION &&
    report.rpc.missingFeatures.length === 0;
  report.nextStep = resolveStatusNextStep(report);
  return report;
}

function yesNo(value: boolean) {
  return value ? "ok" : "mismatch";
}

/** `Chrome` / `Firefox` + its RPC port, so the line answers "which port was even tried". */
function endpointPort(endpoint: string): string {
  try {
    return new URL(endpoint).port || "(default)";
  } catch {
    return endpoint;
  }
}

function formatBrowserStatusLine(status: ConnectorBrowserStatus): string {
  const rpcText = status.rpc.online
    ? `RPC online  build ${status.rpc.build ?? "unrecognized"}  extension ${
        status.rpc.extensionId ?? "unknown"
      }  protocolVersion ${status.rpc.protocolVersion ?? "unknown"}`
    : `RPC offline  ${
        status.rpc.error ? `${status.rpc.error.code}: ${status.rpc.error.message}` : "(no detail)"
      }`;
  const installText = status.nativeHost.manifestPath
    ? `manifest ${status.nativeHost.installed ? "installed" : "missing"}  token ${
        status.token.present ? "present" : "missing"
      }`
    : "manifest (not resolved)";
  const verdict = !status.usable
    ? "unusable"
    : status.rpc.build && status.rpc.build !== status.browser
      ? `usable, but answers as the ${browserLabel(status.rpc.build)} build`
      : "usable";
  return `${rpcText}  port ${endpointPort(status.endpoint)}  ${installText}  -> ${verdict}`;
}

/**
 * The routing rule in one line: one build online → it is picked automatically; both online → the
 * unqualified call fails with `MULTIPLE_BROWSERS_AVAILABLE` and `--browser` becomes mandatory.
 */
function describeBrowserSelection(browsers: ConnectorBrowsersReport): string {
  const explicitNote = browsers.explicit
    ? `  [--browser ${browsers.explicit} pins this report]`
    : "";
  if (browsers.requiresExplicitBrowser) {
    return (
      "none — both Chrome and Firefox are online, so pass --browser chrome|firefox " +
      `(an unqualified call fails with MULTIPLE_BROWSERS_AVAILABLE)${explicitNote}`
    );
  }
  if (browsers.autoSelected) {
    return (
      `${browsers.autoSelected} — only ${browserLabel(browsers.autoSelected)} answered, ` +
      `so a bare \`nolo browser <op>\` routes to it${explicitNote}`
    );
  }
  return (
    "none — no connector answered, so a bare `nolo browser <op>` fails with " +
    `CHROME_CONNECTOR_UNAVAILABLE${explicitNote}`
  );
}

export function formatChromeConnectorStatus(report: ChromeConnectorStatusReport) {
  const lines: string[] = ["Nolo Browser Connector"];
  lines.push(
    `  connector source : ${report.connectorRoot ?? "(not found)"}`,
  );
  lines.push(
    `  extension        : ${report.extension.path ?? "(not found)"} (id ${report.extension.expectedId})`,
  );
  lines.push(
    `  native manifest  : ${
      !report.nativeHost.supported
        ? "(unsupported platform)"
        : report.nativeHost.manifestPath
          ? `${report.nativeHost.manifestPath} [${report.nativeHost.installed ? "installed" : "missing"}]`
          : "(not resolved)"
    }`,
  );
  if (report.nativeHost.supported && report.nativeHost.installed) {
    // 不匹配时必须同时给出「装的是谁」和「应该是谁」：只打一个 mismatch + 实际路径，用户没法判断
    // 这是别的 checkout、已删除的 worktree，还是打包后的 launcher。
    const installed = report.nativeHost.installedWrapperPath ?? "unreadable";
    const expected = report.nativeHost.wrapperPath ?? "(not resolved)";
    lines.push(`    wrapper path   : ${yesNo(report.nativeHost.wrapperPathMatches)} (${installed})`);
    // 不匹配时补一行期望路径（匹配时不加，避免每次 status 都是一堆噪音）。
    if (!report.nativeHost.wrapperPathMatches) {
      lines.push(`    expected path  : ${expected}`);
    }
    lines.push(`    allowed origins: ${yesNo(report.nativeHost.allowedOriginMatches)}`);
  }
  lines.push(
    `  token            : ${report.token.present ? "present" : "missing"}${
      report.token.path ? ` ${report.token.path}` : ""
    }`,
  );
  if (report.uploadRoots.error) {
    lines.push(`  upload roots     : error (${report.uploadRoots.error})`);
  } else if (report.uploadRoots.roots.length > 0) {
    const originLabel = report.uploadRoots.isDefault ? "default" : "configured";
    lines.push(`  upload roots     : ${report.uploadRoots.roots.join(", ")} (${originLabel})`);
  } else {
    lines.push(`  upload roots     : (none)`);
  }
  const localShort = report.deploy.localSha ? report.deploy.localSha.slice(0, 7) : "unknown";
  const onlineShort = report.deploy.onlineSha ? report.deploy.onlineSha.slice(0, 7) : "unknown";
  lines.push(`  deploy status    : local ${localShort}  online ${onlineShort} (${report.deploy.sync})`);
  // Both builds, always: Chrome's service worker sleeping must not read as "the connector is down"
  // while Firefox is answering. Then one line saying what an unqualified `nolo browser <op>` does.
  for (const browser of CONNECTOR_BROWSER_ORDER) {
    lines.push(`  ${`${browserLabel(browser)}${browser === "chrome" ? " " : ""}`.padEnd(16)}: ${formatBrowserStatusLine(report.browsers[browser])}`);
  }
  lines.push(`  auto selection   : ${describeBrowserSelection(report.browsers)}`);
  const rpc = report.rpc;
  if (rpc.online) {
    lines.push(
      `  RPC              : online  browser ${rpc.browser ?? "unrecognized"}  extension ${
        rpc.extensionId ?? "unknown"
      }  ` +
        `protocolVersion ${rpc.protocolVersion ?? "unknown"}  features ${
          rpc.features.length > 0 ? rpc.features.join(", ") : "(none)"
        }`,
    );
  } else {
    lines.push(
      `  RPC              : offline  ${rpc.error ? `${rpc.error.code}: ${rpc.error.message}` : ""}`.trimEnd(),
    );
  }
  lines.push(`Next step: ${report.nextStep}`);
  return `${lines.join("\n")}\n`;
}

export async function runChromeStatusCommand(
  args: string[],
  deps: Omit<ChromeCommandDeps, "installNativeHost" | "nodePath"> = {},
) {
  const output = deps.output ?? process.stdout;
  const browser = readBrowserOption(args);
  if (browser === null) {
    output.write('[nolo] Chrome connector status failed: --browser must be "chrome" or "firefox".\n');
    return 1;
  }
  let report: ChromeConnectorStatusReport;
  try {
    report = await buildChromeConnectorStatus({ ...deps, browser });
  } catch (error) {
    output.write(`[nolo] Chrome connector status failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
  if (args.includes("--json")) {
    output.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    output.write(formatChromeConnectorStatus(report));
  }
  return report.ok ? 0 : 1;
}

/** `--browser chrome|firefox`（同时接受 `--browser=firefox` 写法）；未给返回 undefined，非法值返回 null。 */
function readBrowserOption(args: string[]): "chrome" | "firefox" | null | undefined {
  const equalsForm = args.find((arg) => arg.startsWith("--browser="));
  const index = args.indexOf("--browser");
  const raw =
    equalsForm !== undefined
      ? equalsForm.slice("--browser=".length)
      : index >= 0
        ? args[index + 1]
        : undefined;
  if (raw === undefined) return undefined;
  const value = raw.trim();
  if (value === "chrome" || value === "firefox") return value;
  return null;
}

export async function runChromeInstallCommand(args: string[], deps: ChromeCommandDeps = {}) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  const parsed = readBrowserOption(args);
  if (parsed === null) {
    output.write(
      '[nolo] Chrome native host install failed: --browser must be "chrome" or "firefox".\n',
    );
    return 1;
  }
  const browser = parsed ?? "chrome";
  const install = deps.installNativeHost ??
    (installNativeHostManifest as (options?: InstallOptions) => InstallResult);

  let connectorRoot: string;
  try {
    connectorRoot = deps.connectorRoot ?? resolveCliConnectorRoot({ env });
  } catch (error) {
    output.write(`[nolo] Chrome native host install failed: ${toErrorMessage(error)}\n`);
    return 1;
  }

  // Refuse to point the user's real Chrome profile at a checkout that will be deleted. An explicit
  // NOLO_CHROME_CONNECTOR_ROOT (or --force) means the caller knows which checkout they want.
  const explicitRoot = (env.NOLO_CHROME_CONNECTOR_ROOT ?? "").trim().length > 0;
  const worktree = detectWorktreeCheckout(connectorRoot);
  if (worktree && !explicitRoot && !args.includes("--force")) {
    output.write(
      "[nolo] Chrome native host install failed: refusing to install from a git worktree " +
        `(${worktree.worktreeRoot}). The wrapper it would write execs the native host inside that ` +
        "worktree, so the connector would stop working as soon as the worktree is removed. Run this " +
        `from the main checkout${worktree.mainRoot ? ` (${worktree.mainRoot})` : ""}, or re-run with ` +
        "--force / NOLO_CHROME_CONNECTOR_ROOT=<checkout> if Chrome should really use this one.\n",
    );
    return 1;
  }

  let result: InstallResult;
  try {
    result = install({
      home: deps.home ?? env.HOME ?? "",
      connectorRoot,
      browser,
      ...(deps.platform ? { platform: deps.platform } : {}),
      ...(deps.nodePath ? { nodePath: deps.nodePath } : {}),
    });
  } catch (error) {
    output.write(`[nolo] Chrome native host install failed: ${toErrorMessage(error)}\n`);
    return 1;
  }

  if (args.includes("--json")) {
    output.write(`${JSON.stringify({ ok: true, ...result }, null, 2)}\n`);
  } else {
    output.write(
      [
        `Nolo Browser Connector native host installed (${browser}).`,
        `  manifest : ${result.nativeManifestPath}`,
        `  wrapper  : ${result.wrapperPath} -> ${result.nodePath}`,
        `  token    : ${result.tokenPath} (an existing token is kept, so reruns are idempotent)`,
        `  extension: ${result.extensionId}`,
        `Next step: load the unpacked extension from ${resolve(connectorRoot, "extension")} in ` +
          (browser === "firefox"
            ? "about:debugging#/runtime/this-firefox, or install the signed Nolo Browser Connector " +
              "add-on from https://nolo.chat/downloads, then run `nolo chrome status`."
            : "chrome://extensions (Developer mode), or install the Nolo Browser Connector from " +
              "https://nolo.chat/downloads (Chrome or Firefox), then run `nolo chrome status`."),
        "",
      ].join("\n"),
    );
  }
  return 0;
}

export async function runChromeReloadCommand(args: string[], deps: ChromeCommandDeps = {}) {
  const output = deps.output ?? process.stdout;
  const browser = readBrowserOption(args);
  if (browser === null) {
    output.write('[nolo] Chrome connector reload failed: --browser must be "chrome" or "firefox".\n');
    return 1;
  }
  // Deliberately *not* the full verified client: reload is the recovery path when the running
  // extension is stale (older protocol / missing features), so a protocol/features handshake would
  // turn the one fix that exists into a dead end. --browser selects which host's extension to
  // reload.
  const requestChrome =
    deps.requestChrome ?? createChromeConnectorClient({ browser }).request;
  try {
    // But an *explicit* --browser still gets an identity check first: a wrong endpoint override (or
    // a stale shared-port install where Firefox grabbed Chrome's port) must not reload the other
    // browser. Identity only — a stale build of the *correct* browser still reloads, which is the
    // whole point of the recovery path. Skipped when no --browser was given (ambient endpoint, same
    // as before) and when the host is unreachable (let reload itself report that failure).
    if (browser) {
      try {
        const info = (await requestChrome("connector_info", {})) as
          | { extensionId?: unknown }
          | undefined;
        const connectedBrowser = resolveConnectorBrowser(
          typeof info?.extensionId === "string" ? info.extensionId : null,
        );
        if (connectedBrowser !== null && connectedBrowser !== browser) {
          const mismatch = new Error(
            `the connector on this endpoint answers as ${browserLabel(connectedBrowser)}, ` +
              `not ${browserLabel(browser)} — refusing to reload the wrong browser. ` +
              "Check NOLO_CHROME_CONNECTOR_RPC_URL / the per-browser port overrides.",
          ) as Error & { code?: string };
          mismatch.code = "CHROME_CONNECTOR_EXTENSION_MISMATCH";
          throw mismatch;
        }
      } catch (error) {
        // Propagate only the identity refusal; a plain RPC failure here must not mask reload's own
        // (better) error reporting below.
        if ((error as { code?: string })?.code === "CHROME_CONNECTOR_EXTENSION_MISMATCH") {
          throw error;
        }
      }
    }
    const result = await requestChrome("reload_extension", {});
    if (args.includes("--json")) {
      output.write(`${JSON.stringify({ ok: true, result }, null, 2)}\n`);
    } else {
      output.write(
        `Reload requested: ${JSON.stringify(result ?? {})}\n` +
          "The connector service worker restarts within ~1s; verify with `nolo chrome status`.\n",
      );
    }
    return 0;
  } catch (error) {
    const code = (error as { code?: string })?.code ?? "CHROME_CONNECTOR_ERROR";
    output.write(`[nolo] Chrome connector reload failed: ${code} ${toErrorMessage(error)}\n`);
    if (code === "CHROME_CONNECTOR_UNAVAILABLE") {
      output.write(
        "The native host is not reachable: open Chrome or Firefox with the Nolo Browser Connector " +
          "extension enabled, or install it from https://nolo.chat/downloads (or load the unpacked " +
          "connector extension in chrome://extensions), then rerun `nolo chrome reload`.\n",
      );
    }
    return 1;
  }
}

/* ------------------------------------------------------------------------------------------------
 * `nolo browser doctor` — the Web Store install-to-working-browser walkthrough.
 *
 * `status` reports facts; `doctor` walks the same facts in dependency order (manifest → token →
 * bridge → extension handshake → a real `list_tabs` round trip) and turns the *first* broken link
 * into recovery steps a user can follow without reading source. The last check is the only one that
 * proves the whole path end to end: an ordinary `list_tabs` request over the same RPC the tool family
 * uses, counting the tabs an agent could actually drive.
 *
 * The most common state after installing from the Chrome Web Store is "extension fine, native bridge
 * missing" — so the checks never say "broken", they say *which* link is missing and that the
 * extension itself is not the problem.
 * ---------------------------------------------------------------------------------------------- */

export type DoctorCheckStatus = "pass" | "warn" | "fail";

export type ChromeDoctorCheckId =
  | "native_host"
  | "auth_token"
  | "rpc_bridge"
  | "extension_handshake"
  | "tabs_roundtrip";

export type ChromeDoctorCheck = {
  id: ChromeDoctorCheckId;
  label: string;
  status: DoctorCheckStatus;
  summary: string;
};

export type ChromeDoctorTabsProbe = {
  /** False when the round trip was skipped because a prerequisite check failed. */
  probed: boolean;
  /** Controllable tabs the live round trip returned; null when it did not run or failed. */
  count: number | null;
  error?: { code: string; message: string };
};

export type ChromeConnectorDoctorReport = {
  ok: boolean;
  browser: ConnectorBrowser;
  verifyCommand: string;
  /** Ordered, dependency-first: the first non-`pass` check is what the recovery steps fix. */
  checks: ChromeDoctorCheck[];
  recoverySteps: string[];
  tabs: ChromeDoctorTabsProbe;
  /** The `status` report the checks were derived from (facts, not a second scan). */
  status: ChromeConnectorStatusReport;
};

/** ` --browser firefox` only for Firefox: Chrome is the default of every setup command, so it stays quiet. */
function browserFlagSuffix(browser: ConnectorBrowser): string {
  return browser === "firefox" ? " --browser firefox" : "";
}

/** One real `list_tabs` over the live RPC — the only check that proves the whole chain, not a link. */
async function probeTabsRoundtrip(requestChrome: RequestChrome): Promise<ChromeDoctorTabsProbe> {
  try {
    const result = (await requestChrome("list_tabs", {})) as { tabs?: unknown } | undefined;
    const tabs = result?.tabs;
    if (!Array.isArray(tabs)) {
      return {
        probed: true,
        count: null,
        error: {
          code: "CHROME_CONNECTOR_BAD_RESPONSE",
          message: "list_tabs returned no tabs array",
        },
      };
    }
    return { probed: true, count: tabs.length };
  } catch (error) {
    return {
      probed: true,
      count: null,
      error: {
        code: (error as { code?: string })?.code ?? "CHROME_CONNECTOR_ERROR",
        message: toErrorMessage(error),
      },
    };
  }
}

function buildNativeHostDoctorCheck(
  status: ChromeConnectorStatusReport,
  target: ConnectorBrowserStatus,
): ChromeDoctorCheck {
  const label = "Native Messaging host";
  const facts = target.nativeHost;
  if (!status.nativeHost.supported) {
    return {
      id: "native_host",
      label,
      status: "fail",
      summary: `this platform has no supported native host install (${status.nativeHost.platformError ?? "unsupported platform"})`,
    };
  }
  if (!status.connectorRoot) {
    return {
      id: "native_host",
      label,
      status: "warn",
      summary: `cannot check: this CLI cannot see a connector checkout${
        status.connectorRootError ? ` (${status.connectorRootError})` : ""
      }; set NOLO_CHROME_CONNECTOR_ROOT or run the CLI from a repo checkout`,
    };
  }
  if (!facts.manifestPath) {
    return {
      id: "native_host",
      label,
      status: "warn",
      summary: `cannot check: the ${browserLabel(target.browser)} native host paths did not resolve on this platform`,
    };
  }
  if (!facts.installed) {
    return {
      id: "native_host",
      label,
      status: "fail",
      summary: `no native messaging host manifest at ${facts.manifestPath} — ${browserLabel(
        target.browser,
      )} has nothing to talk to (a Web Store install never creates it)`,
    };
  }
  if (!facts.wrapperPathMatches || !facts.allowedOriginMatches) {
    const problems: string[] = [];
    if (!facts.wrapperPathMatches) {
      // Doctor 是「按输出自己动手修」的入口，所以这里必须打全两条路径，而不是只说「指向别处」。
      problems.push(
        `its wrapper path points at ${facts.installedWrapperPath ?? "an unreadable path"} instead of this checkout's ${
          facts.wrapperPath ?? "(not resolved)"
        }`,
      );
    }
    if (!facts.allowedOriginMatches) {
      problems.push(`its allowed origins do not include extension ${target.expectedExtensionId}`);
    }
    return {
      id: "native_host",
      label,
      status: "warn",
      summary: `${facts.manifestPath} is installed but ${problems.join(" and ")}`,
    };
  }
  return {
    id: "native_host",
    label,
    status: "pass",
    summary: `${facts.manifestPath} registered and allows extension ${target.expectedExtensionId}`,
  };
}

function buildAuthTokenDoctorCheck(
  status: ChromeConnectorStatusReport,
  target: ConnectorBrowserStatus,
): ChromeDoctorCheck {
  const label = "RPC auth token";
  const path = target.token.path ?? status.token.path;
  if (!status.nativeHost.supported) {
    return {
      id: "auth_token",
      label,
      status: "warn",
      summary: "not applicable: this platform has no supported native host install",
    };
  }
  // Without a connector checkout the status report never resolves the token path (it returns early),
  // so "absent" here means "unknown", not "missing": an installed CLI talking to a desktop-installed
  // bridge is a healthy state. The live RPC probe — not this static file check — decides usability.
  if (!status.connectorRoot) {
    return {
      id: "auth_token",
      label,
      status: "warn",
      summary:
        "cannot check: no connector checkout is visible here, so the token file was not inspected " +
        "(the live RPC probe below is the authority — a working bridge authenticates fine)",
    };
  }
  if (target.token.present) {
    return {
      id: "auth_token",
      label,
      status: "pass",
      summary: `token present${path ? ` at ${path}` : ""}`,
    };
  }
  return {
    id: "auth_token",
    label,
    status: "fail",
    summary: `no connector token${path ? ` at ${path}` : ""} — the bridge rejects unauthenticated calls`,
  };
}

function buildRpcBridgeDoctorCheck(target: ConnectorBrowserStatus): ChromeDoctorCheck {
  const label = "Local RPC bridge";
  const rpc = target.rpc;
  if (rpc.online) {
    return {
      id: "rpc_bridge",
      label,
      status: "pass",
      summary: `answering on ${target.endpoint} (extension ${rpc.extensionId ?? "unknown"})`,
    };
  }
  const code = rpc.error?.code ?? "CHROME_CONNECTOR_ERROR";
  if (code === "UNAUTHORIZED") {
    return {
      id: "rpc_bridge",
      label,
      status: "fail",
      summary: `something answers on ${target.endpoint} but rejects this machine's token (UNAUTHORIZED) — the token file and the running native host disagree`,
    };
  }
  if (code === "CHROME_CONNECTOR_UNAVAILABLE") {
    return {
      id: "rpc_bridge",
      label,
      status: "warn",
      summary: `nothing is listening on ${target.endpoint} — the extension's background service worker is most likely asleep, which is normal, not broken`,
    };
  }
  return {
    id: "rpc_bridge",
    label,
    status: "warn",
    summary: `${code}: ${rpc.error?.message ?? "(no detail)"}`,
  };
}

function buildHandshakeDoctorCheck(
  target: ConnectorBrowserStatus,
  browser: ConnectorBrowser,
): ChromeDoctorCheck {
  const label = "Extension handshake";
  const rpc = target.rpc;
  if (!rpc.online) {
    return {
      id: "extension_handshake",
      label,
      status: "warn",
      summary: "cannot verify while the RPC bridge is offline (see rpc_bridge)",
    };
  }
  // A local checkout signs the extension with its own key, so `connector_info` reports an id that is
  // not one of the published store ids: accept it when it matches the *expected* id of this checkout
  // (exactly what `status` does when it resolves `rpc.browser`).
  const recognizedBrowser =
    rpc.build ?? (rpc.extensionId === target.expectedExtensionId ? target.browser : null);
  if (recognizedBrowser === null) {
    return {
      id: "extension_handshake",
      label,
      status: "fail",
      summary: `the connected extension ${rpc.extensionId ?? "(unknown id)"} is not a recognized Nolo Browser Connector build`,
    };
  }
  if (recognizedBrowser !== browser) {
    return {
      id: "extension_handshake",
      label,
      status: "fail",
      summary: `the bridge answers as the ${browserLabel(recognizedBrowser)} build, not ${browserLabel(browser)}`,
    };
  }
  const expected = expectedFeaturesForBrowser(browser);
  const missing = expected.filter((feature) => !rpc.features.includes(feature));
  const problems: string[] = [];
  if (rpc.protocolVersion !== NOLO_CHROME_CONNECTOR_PROTOCOL_VERSION) {
    problems.push(
      `protocol ${rpc.protocolVersion ?? "unknown"} (this CLI speaks ${NOLO_CHROME_CONNECTOR_PROTOCOL_VERSION})`,
    );
  }
  if (missing.length > 0) problems.push(`missing features ${missing.join(", ")}`);
  if (problems.length > 0) {
    return {
      id: "extension_handshake",
      label,
      status: "fail",
      summary: `${browserLabel(browser)} build ${rpc.extensionId ?? "unknown"} reports ${problems.join("; ")}`,
    };
  }
  return {
    id: "extension_handshake",
    label,
    status: "pass",
    summary: `${browserLabel(browser)} build ${rpc.extensionId ?? "unknown"} speaks protocol ${
      rpc.protocolVersion
    } with all ${expected.length} required features`,
  };
}

function buildDoctorRecoverySteps(args: {
  browser: ConnectorBrowser;
  checks: ChromeDoctorCheck[];
  tabs: ChromeDoctorTabsProbe;
  ok: boolean;
  requiresExplicitBrowser: boolean;
  rpcUnauthorized: boolean;
}): string[] {
  const { browser, checks, tabs, ok, requiresExplicitBrowser, rpcUnauthorized } = args;
  const installCmd = `nolo browser install${browserFlagSuffix(browser)}`;
  const doctorCmd = `nolo browser doctor${browserFlagSuffix(browser)}`;
  const reloadCmd = `nolo browser reload${browserFlagSuffix(browser)}`;
  const browserName = browserLabel(browser);
  const statusOf = (id: ChromeDoctorCheckId) => checks.find((check) => check.id === id)?.status;

  // Every browser-specific instruction follows the connected build: a Firefox user has no
  // chrome://extensions and no Chrome Web Store (same rule `resolveStatusNextStep` follows).
  const extensionsPage =
    browser === "firefox" ? "about:debugging#/runtime/this-firefox" : "chrome://extensions";
  const installHint =
    browser === "firefox"
      ? `If the extension is not installed yet: install Nolo Browser Connector from https://nolo.chat/downloads, or load the local extension/ directory from ${extensionsPage}.`
      : `If the extension is not installed yet: install Nolo Browser Connector from the Chrome Web Store, or load the local extension/ directory with Developer mode in ${extensionsPage}.`;
  const restrictedPages =
    browser === "firefox"
      ? "about: pages and the connector's own pages"
      : "chrome:// pages, the Web Store and extension pages";
  const wakeHint = `click the 「Nolo 浏览器连接器」 icon in the browser toolbar to wake the background service worker (icon hidden? open ${extensionsPage}, confirm it is enabled and click Reload)`;

  if (ok) {
    const count = tabs.count ?? 0;
    const steps = [
      `End-to-end ready: ${browserName} is online and the connector round trip works (${count} controllable ${
        count === 1 ? "tab" : "tabs"
      } detected).`,
    ];
    if (requiresExplicitBrowser) {
      // The two builds share one implementation, so an unqualified op is ambiguous and would fail:
      // never hand out a bare command that errors immediately.
      steps.push(
        "Both the Chrome and Firefox connectors are online, so every unqualified `nolo browser <op>` " +
          `fails with MULTIPLE_BROWSERS_AVAILABLE — pass the browser explicitly, e.g. \`nolo browser list-tabs --browser ${browser}\`.`,
      );
    } else {
      steps.push("Next: `nolo browser list-tabs` lists the tabs an agent can drive.");
    }
    return steps;
  }

  // Missing manifest / missing token: the state every Web Store first install starts in. Only a real
  // `fail` lands here — a `warn` means "these files could not be inspected from here", where
  // suggesting `nolo browser install` would be advice that cannot work.
  if (statusOf("native_host") === "fail" || statusOf("auth_token") === "fail") {
    const howToWake =
      browser === "firefox"
        ? `open ${extensionsPage} and click Reload on the connector`
        : `open ${extensionsPage}, make sure the extension is enabled and click Reload`;
    return [
      `The ${browserName} extension itself is fine — it needs this machine's native bridge before it can drive your browser (the store package never includes one).`,
      `1. Run: ${installCmd}`,
      `2. Click the 「Nolo 浏览器连接器」 icon in the browser toolbar to wake the local bridge (icon hidden? ${howToWake}).`,
      `3. Run: ${doctorCmd}  to verify.`,
      installHint,
    ];
  }

  if (statusOf("rpc_bridge") !== "pass") {
    if (rpcUnauthorized) {
      return [
        "The native bridge is installed but rejects this machine's token, so nothing can talk to it.",
        `1. Run: ${installCmd}  (rewrites the token and the manifest together).`,
        "2. Click the 「Nolo 浏览器连接器」 icon in the browser toolbar to restart the bridge with the new token.",
        `3. Run: ${doctorCmd}  to verify.`,
      ];
    }
    return [
      "Nothing is answering on the local bridge yet — the connector's background service worker is not awake, which is normal rather than a broken install.",
      `If the extension is already installed: ${wakeHint}.`,
      installHint,
      `Then run: ${doctorCmd}  to verify.`,
    ];
  }

  if (statusOf("extension_handshake") === "fail") {
    return [
      `The bridge is answering, but the running ${browserName} build is not what this CLI expects (older protocol, missing features, or another connector copy answering).`,
      `1. Run: ${reloadCmd}  (restarts the extension worker with the files on disk).`,
      `2. If that does not help, open ${extensionsPage} and click Reload on the Nolo Browser Connector; remove any second copy of the connector.`,
      `3. Run: ${doctorCmd}  to verify.`,
    ];
  }

  return [
    `Every link up to the extension is ready, but a real tab round trip failed${
      tabs.error ? ` (${tabs.error.code})` : ""
    } — usually no controllable window/tab is open.`,
    `1. Open a normal https:// page in a regular window (${restrictedPages} cannot be controlled).`,
    "2. Click the 「Nolo 浏览器连接器」 icon once to wake the worker.",
    `3. Run: ${doctorCmd}  to verify.`,
  ];
}

/**
 * Runs the ordered checks and the live round trip. Never throws for a broken connector: every failure
 * is a `fail`/`warn` check plus recovery steps — the command exists precisely for the broken states.
 */
export async function buildChromeConnectorDoctorReport(
  args: Omit<ChromeCommandDeps, "installNativeHost" | "nodePath"> & {
    browser?: ConnectorBrowser;
  } = {},
): Promise<ChromeConnectorDoctorReport> {
  const status = await buildChromeConnectorStatus(args);
  const browser: ConnectorBrowser =
    status.browsers.explicit ?? status.browsers.autoSelected ?? "chrome";
  const target = status.browsers[browser];

  const checks: ChromeDoctorCheck[] = [
    buildNativeHostDoctorCheck(status, target),
    buildAuthTokenDoctorCheck(status, target),
    buildRpcBridgeDoctorCheck(target),
    buildHandshakeDoctorCheck(target, browser),
  ];

  const handshakeReady =
    checks.find((check) => check.id === "extension_handshake")?.status === "pass" && target.rpc.online;
  let tabs: ChromeDoctorTabsProbe;
  if (!handshakeReady) {
    tabs = { probed: false, count: null };
    const blocker = target.rpc.online
      ? "the extension handshake (extension_handshake)"
      : "the RPC bridge (rpc_bridge)";
    checks.push({
      id: "tabs_roundtrip",
      label: "Tab round trip (list_tabs)",
      status: "warn",
      summary: `not run: ${blocker} is not ready, so no real tab round trip can be attempted yet`,
    });
  } else {
    // Same endpoint resolution the status scan used: with a shared request override only the
    // overridden build is dialable, so a test can never reach the user's real browser.
    const requestFor = makeRequestFor(args, args.browser ?? "chrome");
    tabs = await probeTabsRoundtrip(requestFor(browser));
    checks.push({
      id: "tabs_roundtrip",
      label: "Tab round trip (list_tabs)",
      status: tabs.error ? "fail" : "pass",
      summary: tabs.error
        ? `list_tabs failed (${tabs.error.code}: ${tabs.error.message})`
        : `list_tabs returned ${tabs.count} controllable tab(s)`,
    });
  }

  // The live chain is what "works right now" means: bridge answering, a recognized build that speaks
  // this protocol with the required features, and a real `list_tabs` round trip. A `warn` is "could
  // not inspect that file from here" (an installed CLI has no checkout next to it, yet the connector
  // is fine), so only a `fail` — a real break — fails the run.
  const liveChainOk = (["rpc_bridge", "extension_handshake", "tabs_roundtrip"] as const).every(
    (id) => checks.find((check) => check.id === id)?.status === "pass",
  );
  const ok = liveChainOk && !checks.some((check) => check.status === "fail");

  return {
    ok,
    browser,
    verifyCommand: `nolo browser doctor${browserFlagSuffix(browser)}`,
    checks,
    recoverySteps: buildDoctorRecoverySteps({
      browser,
      checks,
      tabs,
      ok,
      requiresExplicitBrowser: status.browsers.requiresExplicitBrowser,
      rpcUnauthorized: target.rpc.error?.code === "UNAUTHORIZED",
    }),
    tabs,
    status,
  };
}

export function formatChromeConnectorDoctor(report: ChromeConnectorDoctorReport) {
  const mark = (status: DoctorCheckStatus) =>
    status === "pass" ? "[pass]" : status === "warn" ? "[warn]" : "[FAIL]";
  const lines: string[] = ["Nolo Browser Connector — doctor"];
  lines.push(`  browser          : ${browserLabel(report.browser)}`);
  lines.push(`  endpoint         : ${report.status.browsers[report.browser].endpoint}`);
  if (report.status.browsers.requiresExplicitBrowser) {
    lines.push(
      "  note             : both Chrome and Firefox connectors are online, so every unqualified " +
        "`nolo browser <op>` fails with MULTIPLE_BROWSERS_AVAILABLE — pass --browser chrome or --browser firefox.",
    );
  }
  lines.push("Checks:");
  for (const check of report.checks) {
    lines.push(`  ${mark(check.status)} ${check.id.padEnd(19)}: ${check.summary}`);
  }
  lines.push(
    report.ok
      ? "Result           : end-to-end ready."
      : "Result           : not ready yet — follow the recovery steps below.",
  );
  lines.push("Recovery:");
  for (const step of report.recoverySteps) lines.push(`  ${step}`);
  lines.push(`Verify with      : ${report.verifyCommand}`);
  return `${lines.join("\n")}\n`;
}

export async function runChromeDoctorCommand(
  args: string[],
  deps: Omit<ChromeCommandDeps, "installNativeHost" | "nodePath"> = {},
) {
  const output = deps.output ?? process.stdout;
  const browser = readBrowserOption(args);
  if (browser === null) {
    output.write('[nolo] Browser connector doctor failed: --browser must be "chrome" or "firefox".\n');
    return 1;
  }
  let report: ChromeConnectorDoctorReport;
  try {
    report = await buildChromeConnectorDoctorReport({ ...deps, ...(browser ? { browser } : {}) });
  } catch (error) {
    output.write(`[nolo] Browser connector doctor failed: ${toErrorMessage(error)}\n`);
    return 1;
  }
  if (args.includes("--json")) {
    output.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    output.write(formatChromeConnectorDoctor(report));
  }
  return report.ok ? 0 : 1;
}
