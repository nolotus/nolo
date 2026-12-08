// packages/desktop/src/bun/noloBrowserRpc.ts
//
// Built-in Nolo Desktop Browser RPC controller + local HTTP JSON-RPC server.
//
// Speaks the exact same protocol (`protocolVersion: "2"`) as the Chrome/Firefox
// Nolo Browser Connector extensions so `executeChromeConnectorTool`, Desktop
// Agents, and `nolo browser --browser desktop` can drive Nolo Desktop's built-in
// Electrobun browser window with zero extension installation.

import { createServer, type Server } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  CONNECTOR_PROTOCOL_VERSION,
  buildCompactObservation,
  createElementRefRegistry,
  createOpenedTabSet,
  decideCloseTab,
  decideIrreversibleAction,
  resolveActionTarget,
  summarizeConsoleEntries,
} from "../../../desktop-chrome-connector/extension/compactObservation.js";
import type {
  ChromeConnectorClient,
  ChromeConnectorError,
  ChromeConnectorRequestPayload,
} from "../../../desktop-chrome-connector/chromeConnector";
import type { BrowserTab } from "./browserTabs";
import {
  buildClickScript,
  buildEvalScript,
  buildPressScript,
  buildReadConsoleScript,
  buildReadPageScript,
  buildReadSelectOptionsScript,
  buildScrollScript,
  buildSetSelectValueScript,
  buildTypeScript,
} from "./noloBrowserPageAgent";

export const NOLO_DESKTOP_BROWSER_CONNECTOR_ID = "nolo-desktop-browser@nolo.chat";
export const NOLO_DESKTOP_BROWSER_DEFAULT_PORT = 38949;

export const NOLO_DESKTOP_BROWSER_FEATURES: readonly string[] = Object.freeze([
  "tabs",
  "compact_observation_v2",
  "action_gate",
  "browser_debug",
  "eval",
  "approval_inbox",
]);

export type NoloBrowserHostAdapter = {
  listTabs(): BrowserTab[];
  getActiveTabId(): string;
  isWindowOpen(): boolean;
  openTab(options: {
    url: string;
    active?: boolean;
    waitForLoad?: boolean;
    timeoutMs?: number;
  }): Promise<BrowserTab>;
  closeTab(tabId: string): Promise<boolean>;
  selectTab(tabId: string): Promise<boolean>;
  executeInTab(tabId: string, script: string, timeoutMs?: number): Promise<unknown>;
};

type ApprovalRecord = {
  approvalId: string;
  action: string;
  tabId: string;
  targetName: string;
  targetTag?: string;
  url?: string;
  expression?: string;
  status: "pending" | "approved" | "denied";
  consumed: boolean;
  createdAt: number;
  expiresAt: number;
};

const APPROVAL_TTL_MS = 5 * 60 * 1000;
const MAX_RPC_BODY_BYTES = 1024 * 1024;

function rpcError(code: string, message: string, details?: unknown): ChromeConnectorError {
  const error = new Error(message) as ChromeConnectorError;
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function clampTimeout(raw: unknown, fallback = 15000, min = 500, max = 30000): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function createNoloBrowserRpc(options: {
  host: NoloBrowserHostAdapter;
  now?: () => number;
  createId?: () => string;
}): ChromeConnectorClient {
  const now = options.now ?? (() => Date.now());
  const createId = options.createId ?? (() => randomUUID());
  const refRegistry = createElementRefRegistry({ now });
  const openedTabs = createOpenedTabSet();
  const snapshotTokenByTab = new Map<string, string>();
  const approvals = new Map<string, ApprovalRecord>();

  const pruneExpiredApprovals = () => {
    const current = now();
    for (const [id, record] of approvals.entries()) {
      if (record.expiresAt <= current || record.consumed) {
        approvals.delete(id);
      }
    }
  };

  const resolveTabId = (rawTabId: unknown): string => {
    const explicit =
      typeof rawTabId === "string"
        ? rawTabId.trim()
        : typeof rawTabId === "number" && Number.isFinite(rawTabId)
          ? String(rawTabId)
          : "";
    const tabs = options.host.listTabs();
    if (explicit) {
      if (!tabs.some((tab) => tab.id === explicit)) {
        throw rpcError("TAB_NOT_FOUND", `Tab "${explicit}" was not found in Nolo Browser.`);
      }
      return explicit;
    }
    const activeId = options.host.getActiveTabId();
    if (activeId && tabs.some((tab) => tab.id === activeId)) {
      return activeId;
    }
    if (tabs.length > 0) {
      return tabs[0].id;
    }
    throw rpcError(
      "NO_OPEN_TABS",
      "Nolo Browser has no open tabs yet. Call browser_open_tab first.",
    );
  };

  const consumeOrRequireApproval = (input: {
    action: string;
    tabId: string;
    targetName: string;
    targetTag?: string;
    url?: string;
    expression?: string;
    approvalId?: unknown;
    message: string;
  }) => {
    pruneExpiredApprovals();
    const rawId = typeof input.approvalId === "string" ? input.approvalId.trim() : "";
    if (rawId) {
      const record = approvals.get(rawId);
      if (
        record &&
        record.status === "approved" &&
        !record.consumed &&
        record.expiresAt > now() &&
        record.action === input.action &&
        record.tabId === input.tabId &&
        record.targetName === input.targetName &&
        (input.expression === undefined || record.expression === input.expression)
      ) {
        record.consumed = true;
        approvals.delete(rawId);
        return;
      }
      throw rpcError(
        "APPROVAL_INVALID",
        "The provided approvalId is missing, expired, denied, already used, or does not match this action.",
        { approvalId: rawId },
      );
    }

    const approvalId = `appr-${createId()}`;
    const createdAt = now();
    approvals.set(approvalId, {
      approvalId,
      action: input.action,
      tabId: input.tabId,
      targetName: input.targetName,
      targetTag: input.targetTag,
      url: input.url,
      expression: input.expression,
      status: "pending",
      consumed: false,
      createdAt,
      expiresAt: createdAt + APPROVAL_TTL_MS,
    });
    throw rpcError("USER_APPROVAL_PENDING", input.message, {
      approvalId,
      status: "approval_pending",
      action: input.action,
      tabId: input.tabId,
      target: {
        name: input.targetName,
        ...(input.targetTag ? { tag: input.targetTag } : {}),
      },
      ...(input.url ? { url: input.url } : {}),
    });
  };

  const resolvePageTarget = (
    action: string,
    tabId: string,
    payload: ChromeConnectorRequestPayload,
  ): {
    elementIndex?: number;
    snapshotToken?: string;
    selector?: string;
    knownMeta?: { name: string; tag: string; url?: string };
  } => {
    const currentTab = options.host.listTabs().find((t) => t.id === tabId);
    const resolved = resolveActionTarget(payload, refRegistry, {
      tabId,
      action,
      ...(currentTab?.url ? { url: currentTab.url } : {}),
    });
    if (resolved && resolved.ok === false) {
      throw rpcError(resolved.code || "INVALID_TARGET", resolved.message || "Invalid element target.");
    }
    if (resolved && resolved.kind === "ref" && resolved.expect) {
      return {
        elementIndex: resolved.expect.index,
        snapshotToken: snapshotTokenByTab.get(tabId),
        knownMeta: {
          name: resolved.expect.name,
          tag: resolved.expect.tag,
          url: typeof resolved.expect.url === "string" && resolved.expect.url ? resolved.expect.url : currentTab?.url,
        },
      };
    }
    const selector =
      resolved && resolved.kind === "selector" && typeof resolved.selector === "string"
        ? resolved.selector
        : typeof payload.selector === "string"
          ? payload.selector.trim()
          : "";
    return { selector };
  };

  const request = async (
    action: string,
    payload: ChromeConnectorRequestPayload = {},
  ): Promise<unknown> => {
    switch (action) {
      case "connector_info": {
        return {
          extensionId: NOLO_DESKTOP_BROWSER_CONNECTOR_ID,
          protocolVersion: CONNECTOR_PROTOCOL_VERSION,
          features: [...NOLO_DESKTOP_BROWSER_FEATURES],
          browser: "desktop",
        };
      }

      case "list_tabs": {
        if (!options.host.isWindowOpen()) {
          return { tabs: [] };
        }
        const activeId = options.host.getActiveTabId();
        const tabs = options.host.listTabs().map((tab) => ({
          id: tab.id,
          url: tab.url,
          title: tab.title,
          active: tab.id === activeId,
          ...(openedTabs.has(tab.id) ? { openedByAgent: true } : {}),
        }));
        return { tabs };
      }

      case "open_tab": {
        const url = typeof payload.url === "string" ? payload.url.trim() : "";
        if (!url || !isHttpUrl(url)) {
          throw rpcError("INVALID_URL", "open_tab requires an http:// or https:// URL.");
        }
        const active = payload.active !== false;
        const waitForLoad = payload.waitForLoad === true;
        const timeoutMs = clampTimeout(payload.timeoutMs, 15000, 1000, 30000);
        const tab = await options.host.openTab({ url, active, waitForLoad, timeoutMs });
        openedTabs.add(tab.id);
        return {
          tab: {
            id: tab.id,
            url: tab.url,
            title: tab.title,
            active: options.host.getActiveTabId() === tab.id,
          },
          ...(waitForLoad ? { loaded: true } : {}),
        };
      }

      case "close_tab": {
        const rawTabId =
          typeof payload.tabId === "string"
            ? payload.tabId.trim()
            : typeof payload.tabId === "number" && Number.isFinite(payload.tabId)
              ? String(payload.tabId)
              : "";
        const tabs = options.host.listTabs();
        const exists = Boolean(rawTabId && tabs.some((t) => t.id === rawTabId));
        const decision = decideCloseTab({ exists, pinned: false });
        if (!decision.ok) {
          throw rpcError(
            decision.code || "TAB_NOT_FOUND",
            decision.message || "Tab not found.",
          );
        }
        const closed = await options.host.closeTab(rawTabId);
        openedTabs.remove(rawTabId);
        refRegistry.invalidate(rawTabId);
        snapshotTokenByTab.delete(rawTabId);
        return { closed, tabId: rawTabId };
      }

      case "read_page": {
        const tabId = resolveTabId(payload.tabId);
        const snapshotToken = createId();
        const reqId = createId();
        const script = buildReadPageScript(reqId, {
          selector: typeof payload.selector === "string" ? payload.selector : undefined,
          viewportOnly: payload.viewportOnly === true,
          includeHtml: payload.detail === "full",
          snapshotToken,
        });
        const raw = (await options.host.executeInTab(tabId, script, 15000)) as Record<
          string,
          unknown
        >;
        if (!raw || raw.ok === false) {
          throw rpcError(
            typeof raw?.code === "string" ? raw.code : "READ_FAILED",
            typeof raw?.message === "string" ? raw.message : "Failed to read page.",
          );
        }
        const observation = buildCompactObservation(raw, {
          detail: payload.detail,
          maxChars: payload.maxChars,
          maxElements: payload.maxElements,
          offset: payload.offset,
          includeText: payload.includeText,
          filter: payload.filter,
          region: typeof payload.selector === "string" ? payload.selector : undefined,
        });
        if (observation.ok === false || !("pageRevision" in observation)) {
          throw rpcError(
            "code" in observation && typeof observation.code === "string" && observation.code
              ? observation.code
              : "READ_FAILED",
            "message" in observation && typeof observation.message === "string" && observation.message
              ? observation.message
              : "Failed to read page.",
          );
        }
        snapshotTokenByTab.set(tabId, snapshotToken);
        refRegistry.remember({
          tabId,
          signature: String(raw.signature || ""),
          pageRevision: observation.pageRevision,
          region: typeof raw.region === "string" ? raw.region : "",
          url: typeof raw.url === "string" ? raw.url : "",
          textLength: typeof raw.text === "string" ? raw.text.length : 0,
          elementCount: Number(raw.elementCount) || 0,
          elements: Array.isArray(raw.elements) ? raw.elements : [],
        });
        return observation;
      }

      case "read_select_options_list": {
        const tabId = resolveTabId(payload.tabId);
        const target = resolvePageTarget(action, tabId, payload);
        const reqId = createId();
        const script = buildReadSelectOptionsScript(reqId, {
          elementIndex: target.elementIndex,
          snapshotToken: target.snapshotToken,
          selector: target.selector,
          offset: typeof payload.offset === "number" ? payload.offset : undefined,
          limit: typeof payload.limit === "number" ? payload.limit : undefined,
        });
        return await options.host.executeInTab(tabId, script, 10000);
      }

      case "click": {
        const tabId = resolveTabId(payload.tabId);
        const target = resolvePageTarget(action, tabId, payload);
        let targetName = target.knownMeta?.name ?? "";
        let targetTag = target.knownMeta?.tag;
        let targetUrl: string | undefined = target.knownMeta?.url;
        if (!target.knownMeta) {
          const probe = (await options.host.executeInTab(
            tabId,
            buildClickScript(createId(), {
              elementIndex: target.elementIndex,
              snapshotToken: target.snapshotToken,
              selector: target.selector,
              probeOnly: true,
            }),
            10000,
          )) as { target?: { name?: string; tag?: string }; url?: string };
          targetName = String(probe?.target?.name ?? "");
          targetTag = probe?.target?.tag;
          targetUrl = probe?.url;
        }
        const gate = decideIrreversibleAction({
          action: "click",
          name: targetName,
          tag: targetTag,
        });
        if (gate) {
          consumeOrRequireApproval({
            action: "click",
            tabId,
            targetName,
            targetTag,
            url: targetUrl,
            approvalId: payload.approvalId,
            message: gate.message,
          });
        }
        const result = await options.host.executeInTab(
          tabId,
          buildClickScript(createId(), {
            elementIndex: target.elementIndex,
            snapshotToken: target.snapshotToken,
            selector: target.selector,
          }),
          15000,
        );
        return result;
      }

      case "type": {
        const tabId = resolveTabId(payload.tabId);
        const target = resolvePageTarget(action, tabId, payload);
        const text = typeof payload.text === "string" ? payload.text : "";
        let targetName = target.knownMeta?.name ?? "";
        let targetTag = target.knownMeta?.tag;
        let targetUrl: string | undefined = target.knownMeta?.url;
        if (!target.knownMeta) {
          const probe = (await options.host.executeInTab(
            tabId,
            buildTypeScript(createId(), {
              elementIndex: target.elementIndex,
              snapshotToken: target.snapshotToken,
              selector: target.selector,
              text,
              probeOnly: true,
            }),
            10000,
          )) as { target?: { name?: string; tag?: string }; url?: string };
          targetName = String(probe?.target?.name ?? "");
          targetTag = probe?.target?.tag;
          targetUrl = probe?.url;
        }
        const gate = decideIrreversibleAction({
          action: "type",
          name: targetName,
          tag: targetTag,
        });
        if (gate) {
          consumeOrRequireApproval({
            action: "type",
            tabId,
            targetName,
            targetTag,
            url: targetUrl,
            approvalId: payload.approvalId,
            message: gate.message,
          });
        }
        return await options.host.executeInTab(
          tabId,
          buildTypeScript(createId(), {
            elementIndex: target.elementIndex,
            snapshotToken: target.snapshotToken,
            selector: target.selector,
            text,
            clearFirst: payload.clearFirst !== false,
            pressEnter: payload.pressEnter === true,
          }),
          15000,
        );
      }

      case "set_select_value": {
        const tabId = resolveTabId(payload.tabId);
        const target = resolvePageTarget(action, tabId, payload);
        let targetName = target.knownMeta?.name ?? "";
        let targetTag = target.knownMeta?.tag;
        let targetUrl: string | undefined = target.knownMeta?.url;
        if (!target.knownMeta) {
          const probe = (await options.host.executeInTab(
            tabId,
            buildSetSelectValueScript(createId(), {
              elementIndex: target.elementIndex,
              snapshotToken: target.snapshotToken,
              selector: target.selector,
              value: typeof payload.value === "string" ? payload.value : undefined,
              label: typeof payload.label === "string" ? payload.label : undefined,
              probeOnly: true,
            }),
            10000,
          )) as { target?: { name?: string; tag?: string }; url?: string };
          targetName = String(probe?.target?.name ?? "");
          targetTag = probe?.target?.tag;
          targetUrl = probe?.url;
        }
        const gate = decideIrreversibleAction({
          action: "set_select_value",
          name: targetName,
          tag: targetTag,
        });
        if (gate) {
          consumeOrRequireApproval({
            action: "set_select_value",
            tabId,
            targetName,
            targetTag,
            url: targetUrl,
            approvalId: payload.approvalId,
            message: gate.message,
          });
        }
        return await options.host.executeInTab(
          tabId,
          buildSetSelectValueScript(createId(), {
            elementIndex: target.elementIndex,
            snapshotToken: target.snapshotToken,
            selector: target.selector,
            value: typeof payload.value === "string" ? payload.value : undefined,
            label: typeof payload.label === "string" ? payload.label : undefined,
          }),
          15000,
        );
      }

      case "press": {
        const tabId = resolveTabId(payload.tabId);
        const key = typeof payload.key === "string" ? payload.key : "";
        if (!key) {
          throw rpcError("INVALID_ARGUMENTS", "press requires a non-empty key.");
        }
        const hasTarget =
          Boolean(payload.elementRef || payload.ref) ||
          (typeof payload.selector === "string" && payload.selector.trim().length > 0);
        const target = hasTarget ? resolvePageTarget(action, tabId, payload) : {};
        const probe = (await options.host.executeInTab(
          tabId,
          buildPressScript(createId(), {
            key,
            elementIndex: target.elementIndex,
            snapshotToken: target.snapshotToken,
            selector: target.selector,
            probeOnly: true,
          }),
          10000,
        )) as { target?: { name?: string; tag?: string }; url?: string };
        const targetName = String(probe?.target?.name ?? "");
        const gate = decideIrreversibleAction({
          action: "press",
          key,
          name: targetName,
          tag: probe?.target?.tag,
        });
        if (gate) {
          consumeOrRequireApproval({
            action: "press",
            tabId,
            targetName,
            targetTag: probe?.target?.tag,
            url: probe?.url,
            approvalId: payload.approvalId,
            message: gate.message,
          });
        }
        return await options.host.executeInTab(
          tabId,
          buildPressScript(createId(), {
            key,
            elementIndex: target.elementIndex,
            snapshotToken: target.snapshotToken,
            selector: target.selector,
          }),
          15000,
        );
      }

      case "scroll": {
        const tabId = resolveTabId(payload.tabId);
        return await options.host.executeInTab(
          tabId,
          buildScrollScript(createId(), {
            selector: typeof payload.selector === "string" ? payload.selector : undefined,
            deltaX: typeof payload.deltaX === "number" ? payload.deltaX : undefined,
            deltaY: typeof payload.deltaY === "number" ? payload.deltaY : undefined,
            to: payload.to === "top" || payload.to === "bottom" ? payload.to : undefined,
          }),
          10000,
        );
      }

      case "read_console": {
        const tabId = resolveTabId(payload.tabId);
        const raw = (await options.host.executeInTab(
          tabId,
          buildReadConsoleScript(createId(), {
            limit: typeof payload.limit === "number" ? payload.limit : undefined,
            clear: payload.clear === true,
          }),
          10000,
        )) as { entries?: Array<{ type?: string; level?: string }> };
        const rawEntries = Array.isArray(raw?.entries) ? raw.entries : [];
        const levelFilter =
          typeof payload.level === "string" && payload.level.trim()
            ? payload.level.trim().toLowerCase()
            : "";
        const filteredEntries = levelFilter
          ? rawEntries.filter((entry) => {
              const kind = String(entry?.type ?? entry?.level ?? "log").toLowerCase();
              return kind === levelFilter;
            })
          : rawEntries;
        return summarizeConsoleEntries(filteredEntries, {
          limit: typeof payload.limit === "number" ? payload.limit : undefined,
        });
      }

      case "eval_script": {
        const tabId = resolveTabId(payload.tabId);
        const expression = typeof payload.expression === "string" ? payload.expression : "";
        if (!expression.trim()) {
          throw rpcError("INVALID_ARGUMENTS", "eval_script requires a non-empty expression.");
        }
        const currentTabUrl = options.host.listTabs().find((t) => t.id === tabId)?.url;
        consumeOrRequireApproval({
          action: "eval_script",
          tabId,
          targetName: expression.slice(0, 120),
          url: currentTabUrl,
          expression,
          approvalId: payload.approvalId,
          message: "Executing arbitrary JavaScript in a tab requires explicit one-time user approval.",
        });
        const timeoutMs = clampTimeout(payload.timeoutMs, 5000, 100, 60000);
        return await options.host.executeInTab(
          tabId,
          buildEvalScript(createId(), {
            expression,
            awaitPromise: payload.awaitPromise === true,
            timeoutMs,
          }),
          timeoutMs + 2000,
        );
      }

      case "list_pending_approvals": {
        pruneExpiredApprovals();
        const pending = [...approvals.values()]
          .filter((record) => record.status === "pending" && !record.consumed)
          .sort((a, b) => a.expiresAt - b.expiresAt)
          .map((record) => {
            let origin = "";
            if (record.url) {
              try {
                origin = new URL(record.url).origin;
              } catch {
                origin = record.url;
              }
            }
            const summary = `${record.action}: ${record.targetName}`;
            return {
              approvalId: record.approvalId,
              action: record.action,
              tabId: record.tabId,
              origin,
              summary,
              target: record.targetName,
              targetName: record.targetName,
              targetTag: record.targetTag,
              url: record.url,
              createdAt: record.createdAt,
              expiresAt: record.expiresAt,
            };
          });
        return { ok: true, approvals: pending };
      }

      case "submit_approval_decision": {
        pruneExpiredApprovals();
        const approvalId = typeof payload.approvalId === "string" ? payload.approvalId.trim() : "";
        const decision =
          payload.decision === "allow_once" ||
          payload.decision === "approve" ||
          payload.decision === "allow"
            ? "approved"
            : payload.decision === "deny" || payload.decision === "reject"
              ? "denied"
              : null;
        if (!approvalId || !decision) {
          throw rpcError(
            "INVALID_ARGUMENTS",
            "submit_approval_decision requires approvalId and decision ('allow_once' | 'deny').",
          );
        }
        const record = approvals.get(approvalId);
        if (!record) {
          throw rpcError("USER_APPROVAL_EXPIRED", `Approval "${approvalId}" was not found or has expired.`);
        }
        if (record.status !== "pending") {
          throw rpcError(
            "USER_APPROVAL_REJECTED",
            `Approval "${approvalId}" has already been decided (${record.status}).`,
          );
        }
        record.status = decision;
        return {
          ok: true,
          approvalId,
          status: decision === "approved" ? "allowed" : "denied",
        };
      }

      case "detach": {
        return { detached: true };
      }

      default: {
        throw rpcError(
          "UNSUPPORTED_ACTION",
          `Nolo Desktop Browser does not support action "${action}".`,
        );
      }
    }
  };

  return { request };
}

export type NoloBrowserRpcServerHandle = {
  url: string;
  port: number;
  close(): Promise<void>;
};

export async function startNoloBrowserRpcServer(options: {
  rpc: ChromeConnectorClient;
  port?: number;
  token?: string;
  allowUnauthenticated?: boolean;
}): Promise<NoloBrowserRpcServerHandle> {
  const port = options.port ?? NOLO_DESKTOP_BROWSER_DEFAULT_PORT;
  const expectedToken = typeof options.token === "string" ? options.token.trim() : "";
  if (!expectedToken && !options.allowUnauthenticated) {
    throw new Error("startNoloBrowserRpcServer requires a non-empty token.");
  }

  const server: Server = createServer((req, res) => {
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };

    if (req.method !== "POST" || req.url !== "/rpc") {
      sendJson(404, { ok: false, error: { code: "NOT_FOUND", message: "Use POST /rpc" } });
      return;
    }

    if (expectedToken) {
      const provided = String(req.headers["x-nolo-chrome-connector-token"] ?? "");
      if (!provided || !constantTimeEquals(provided, expectedToken)) {
        sendJson(401, {
          ok: false,
          error: { code: "UNAUTHORIZED", message: "Invalid Nolo browser connector token." },
        });
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_RPC_BODY_BYTES) {
        aborted = true;
        sendJson(413, {
          ok: false,
          error: { code: "PAYLOAD_TOO_LARGE", message: "RPC payload exceeds 1 MB limit." },
        });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (aborted) return;
      let parsed: { action?: unknown; payload?: unknown };
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        sendJson(400, {
          ok: false,
          error: { code: "INVALID_JSON", message: "Request body must be valid JSON." },
        });
        return;
      }
      const action = typeof parsed.action === "string" ? parsed.action : "";
      const payload =
        parsed.payload && typeof parsed.payload === "object" && !Array.isArray(parsed.payload)
          ? (parsed.payload as ChromeConnectorRequestPayload)
          : {};
      if (!action) {
        sendJson(400, {
          ok: false,
          error: { code: "MISSING_ACTION", message: "RPC body requires an action string." },
        });
        return;
      }
      void options.rpc
        .request(action, payload)
        .then((result) => sendJson(200, { ok: true, result }))
        .catch((error: unknown) => {
          const err = error as ChromeConnectorError;
          sendJson(200, {
            ok: false,
            error: {
              code: typeof err?.code === "string" ? err.code : "DESKTOP_BROWSER_RPC_ERROR",
              message: err instanceof Error ? err.message : String(error),
              ...(err?.details !== undefined ? { details: err.details } : {}),
            },
          });
        });
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (err: Error) => rejectListen(err);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolveListen();
    });
  });
  server.unref();

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  return {
    url: `http://127.0.0.1:${actualPort}/rpc`,
    port: actualPort,
    close: () =>
      new Promise<void>((resolveClose) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolveClose();
        };
        const timer = setTimeout(finish, 500);
        timer.unref?.();
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
        server.close(finish);
      }),
  };
}
