import {
  createAppRuntimeHostBridge,
  type AppRuntimeHostErrorEvent,
} from "./appRuntimeHostBridge";

/**
 * Single-truth Browser entry for the Trusted App Host shell.
 * Bundled from `appRuntimeHostBridge.ts` into `packages/server/.render-dist/app-host.js`
 * so the host page never maintains a handwritten parallel MessageChannel bridge.
 *
 * Security & UX invariants:
 * - Login & Consent UI ALWAYS render in the Trusted Host origin, NEVER inside the untrusted iframe.
 * - Safe return URL validation strictly allows `/apps/...` paths only.
 * - Destroys the MessageChannel on sign-out, user switch, or deployment update so stale frames
 *   never receive another user's data.
 */
interface NoloHostBootstrapConfig {
  appId: string;
  appName?: string;
  publisherId?: string;
  deploymentId: string;
  apiBasePath?: string;
  maxConcurrent?: number;
  timeoutMs?: number;
}

interface ConsentCapabilityItem {
  alias: string;
  kind: string;
  bindingMode: "fixed" | "user";
  required: boolean;
  operations: string[];
  description?: string;
  externalDataNotice?: string;
  willAutoCreate: boolean;
  templateTitle?: string;
  alreadyBoundResourceId?: string;
}

interface ConsentPreviewPayload {
  appId: string;
  appName: string;
  publisherId: string;
  deploymentId?: string;
  consentSnapshotHash?: string;
  grantRevision: number;
  requiredCapabilities: ConsentCapabilityItem[];
  addedCapabilities: ConsentCapabilityItem[];
  externalDataNotices: string[];
}

declare global {
  interface Window {
    __NOLO_HOST_CONFIG__?: NoloHostBootstrapConfig;
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isSafeHostReturnPath(path: string): boolean {
  if (!path.startsWith("/apps/") || path.startsWith("//")) return false;
  if (path.includes("\\") || path.includes("..")) return false;
  return /^\/apps\/[A-Za-z0-9._~/%-]+(?:\?[A-Za-z0-9._~=&%-]*)?$/.test(path);
}

function describeOperations(ops: string[]): string {
  const canWrite = ops.some((op) => op === "write" || op === "append" || op === "invoke");
  const canRead = ops.some((op) => op === "read" || op === "query" || op === "schema_read");
  if (canRead && canWrite) return "Read & Modify";
  if (canWrite) return "Modify";
  return "Read-only";
}

function ensureOverlayRoot(): HTMLDivElement {
  let root = document.getElementById("nolo-host-overlay") as HTMLDivElement | null;
  if (!root) {
    root = document.createElement("div");
    root.id = "nolo-host-overlay";
    document.body.appendChild(root);
  }
  return root;
}

(function bootstrapTrustedAppHost() {
  const cfg = window.__NOLO_HOST_CONFIG__;
  const frame = document.getElementById("nolo-app-frame") as HTMLIFrameElement | null;
  if (!cfg || !frame) return;

  const baseUrl = (cfg.apiBasePath ?? "").replace(/\/+$/, "");
  let activePromptPromise: Promise<"retry" | "handled" | "pass"> | null = null;
  let initialSubject: string | null | undefined = undefined;

  const clearOverlay = () => {
    const root = document.getElementById("nolo-host-overlay");
    if (root) {
      root.innerHTML = "";
      root.style.display = "none";
    }
  };

  const fetchCurrentSubject = async (): Promise<string | null> => {
    try {
      const res = await fetch(
        `${baseUrl}/api/apps/${encodeURIComponent(cfg.appId)}/runtime/auth/self/getUser`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Nolo-App-Runtime": "1",
            "X-Nolo-Deployment-Id": cfg.deploymentId,
          },
          body: "{}",
        },
      );
      if (!res.ok) return null;
      const body = (await res.json().catch(() => null)) as { data?: { subject?: string } | null } | null;
      return typeof body?.data?.subject === "string" ? body.data.subject : null;
    } catch {
      return null;
    }
  };

  const showBanner = (bannerType: string, message: string, buttonLabel: string, onClick: () => void) => {
    const root = ensureOverlayRoot();
    root.style.display = "flex";
    root.innerHTML = `
      <div class="nolo-host-card" role="alertdialog" aria-modal="true" data-nolo-host-banner="${escapeHtml(bannerType)}">
        <h2 class="nolo-host-title">${escapeHtml(cfg.appName || "App Update")}</h2>
        <p class="nolo-host-desc">${escapeHtml(message)}</p>
        <div class="nolo-host-actions">
          <button type="button" class="nolo-host-btn-primary" data-nolo-host-action="primary">${escapeHtml(buttonLabel)}</button>
        </div>
      </div>
    `;
    const btn = root.querySelector('[data-nolo-host-action="primary"]');
    btn?.addEventListener("click", onClick);
  };

  const showLoginCard = (): Promise<"handled"> =>
    new Promise((resolve) => {
      const root = ensureOverlayRoot();
      root.style.display = "flex";
      const currentPath = `${window.location.pathname}${window.location.search}`;
      const safeReturn = isSafeHostReturnPath(currentPath)
        ? currentPath
        : `/apps/${encodeURIComponent(cfg.appId)}/host`;
      const loginHref = `/login?returnTo=${encodeURIComponent(safeReturn)}`;
      const title = cfg.appName || "this app";

      root.innerHTML = `
        <div class="nolo-host-card" role="dialog" aria-modal="true" data-nolo-host-dialog="login">
          <h2 class="nolo-host-title">Sign in to continue</h2>
          <p class="nolo-host-desc">Sign in to your Nolo account to save your own data in <strong>${escapeHtml(title)}</strong>. You'll return right back here.</p>
          <div class="nolo-host-actions">
            <button type="button" class="nolo-host-btn-secondary" data-nolo-login-dismiss>Continue browsing</button>
            <a class="nolo-host-btn-primary" data-nolo-login-link href="${escapeHtml(loginHref)}">Sign in with Nolo</a>
          </div>
        </div>
      `;
      root.querySelector("[data-nolo-login-dismiss]")?.addEventListener("click", () => {
        clearOverlay();
        resolve("handled");
      });
    });

  const fetchConsentPreview = async (): Promise<ConsentPreviewPayload> => {
    const res = await fetch(
      `${baseUrl}/api/apps/${encodeURIComponent(cfg.appId)}/user-grant`,
      {
        method: "GET",
        credentials: "same-origin",
        headers: { "X-Nolo-App-Runtime": "1" },
      },
    );
    const body = (await res.json().catch(() => null)) as (ConsentPreviewPayload & { error?: string; message?: string }) | null;
    if (!res.ok || !body) {
      throw new Error(body?.message || body?.error || "Unable to load permission details.");
    }
    return body;
  };

  const showConsentDialog = async (initialReasonMessage?: string): Promise<"retry" | "handled"> => {
    let preview: ConsentPreviewPayload;
    try {
      preview = await fetchConsentPreview();
    } catch {
      return "handled";
    }
    const isDeploymentMismatch = (candidate: ConsentPreviewPayload): boolean =>
      Boolean(candidate.deploymentId && candidate.deploymentId !== cfg.deploymentId);

    if (isDeploymentMismatch(preview)) {
      showBanner(
        "deployment-changed",
        "A newer version of this app was published. Reload to switch safely.",
        "Reload App",
        () => window.location.reload(),
      );
      return "handled";
    }

    return new Promise((resolve) => {
      const root = ensureOverlayRoot();
      root.style.display = "flex";

      const renderForm = (current: ConsentPreviewPayload, errorText?: string) => {
        const capabilities = current.requiredCapabilities ?? [];
        const hasExternal = (current.externalDataNotices ?? []).length > 0;
        const itemsHtml = capabilities
          .map((cap) => {
            const ownerLabel = cap.bindingMode === "user" ? "Belongs to you" : "Shared by app author";
            const scopeLabel = describeOperations(cap.operations);
            const autoLabel =
              cap.bindingMode === "user"
                ? cap.alreadyBoundResourceId
                  ? `Using your existing ${cap.kind}`
                  : cap.willAutoCreate
                    ? `Will create your personal table "${cap.templateTitle || cap.alias}" (owned by you)`
                    : `Choose an existing ${cap.kind} to connect`
                : "Read-only shared data";
            const optionalCheckbox = !cap.required
              ? `<label class="nolo-host-opt"><input type="checkbox" data-nolo-opt-alias="${escapeHtml(cap.alias)}" /> Include optional permission</label>`
              : `<span class="nolo-host-badge">Required</span>`;
            const existingPicker =
              cap.bindingMode === "user" && !cap.alreadyBoundResourceId
                ? `<div class="nolo-host-picker">
                     <label class="nolo-host-picker-label">Or enter an existing ${escapeHtml(cap.kind)} ID (optional):</label>
                     <input type="text" class="nolo-host-input" data-nolo-select-alias="${escapeHtml(cap.alias)}" data-nolo-select-kind="${escapeHtml(cap.kind)}" placeholder="Leave blank to auto-create" />
                   </div>`
                : "";
            const externalNote = cap.externalDataNotice
              ? `<p class="nolo-host-notice">External data handling: ${escapeHtml(cap.externalDataNotice)}</p>`
              : "";
            return `
              <li class="nolo-host-cap-item" data-nolo-cap-alias="${escapeHtml(cap.alias)}">
                <div class="nolo-host-cap-head">
                  <strong>${escapeHtml(cap.templateTitle || cap.alias)}</strong>
                  <span class="nolo-host-scope">${escapeHtml(scopeLabel)}</span>
                </div>
                <div class="nolo-host-cap-meta">${escapeHtml(ownerLabel)} · ${escapeHtml(autoLabel)} ${optionalCheckbox}</div>
                ${cap.description ? `<p class="nolo-host-cap-desc">${escapeHtml(cap.description)}</p>` : ""}
                ${externalNote}
                ${existingPicker}
              </li>
            `;
          })
          .join("");

        const externalAckHtml = hasExternal
          ? `<label class="nolo-host-ack" data-nolo-external-ack-wrap>
               <input type="checkbox" data-nolo-external-ack />
               <span>I understand that data delivered to this app may be processed as described above.</span>
             </label>`
          : "";

        root.innerHTML = `
          <div class="nolo-host-card" role="dialog" aria-modal="true" data-nolo-host-dialog="consent">
            <h2 class="nolo-host-title">${escapeHtml(current.appName || cfg.appName || "Allow Data Access")}</h2>
            <p class="nolo-host-subtitle">Author: ${escapeHtml(current.publisherId || cfg.publisherId || "Nolo Creator")}</p>
            <p class="nolo-host-desc">${escapeHtml(initialReasonMessage || "Review what this app wants to access. Your personal data always stays in your own Nolo account.")}</p>
            <div class="nolo-host-error" role="alert" data-nolo-consent-error style="${errorText ? "" : "display:none;"}">${errorText ? escapeHtml(errorText) : ""}</div>
            <ul class="nolo-host-cap-list">${itemsHtml}</ul>
            ${externalAckHtml}
            <div class="nolo-host-actions">
              <button type="button" class="nolo-host-btn-secondary" data-nolo-consent-cancel>Cancel</button>
              <button type="button" class="nolo-host-btn-primary" data-nolo-consent-approve>Allow &amp; Continue</button>
            </div>
          </div>
        `;

        const showInlineError = (msg: string) => {
          const errEl = root.querySelector("[data-nolo-consent-error]") as HTMLDivElement | null;
          if (errEl) {
            errEl.textContent = msg;
            errEl.style.display = "block";
          }
        };

        const computeSelection = () => {
          const approvedAliases: string[] = [];
          const selectedResources: Record<string, { kind: string; id: string }> = {};
          let approvedHasExternal = false;
          for (const cap of capabilities) {
            const optBox = !cap.required
              ? (root.querySelector(
                  `[data-nolo-opt-alias="${CSS.escape(cap.alias)}"]`,
                ) as HTMLInputElement | null)
              : null;
            // R5: Unchecked optional capability MUST be skipped even if its resource input has text
            const isApproved = cap.required || Boolean(optBox?.checked);
            if (!isApproved) continue;

            approvedAliases.push(cap.alias);
            if (cap.externalDataNotice) approvedHasExternal = true;

            const picker = root.querySelector(
              `[data-nolo-select-alias="${CSS.escape(cap.alias)}"]`,
            ) as HTMLInputElement | null;
            const pickedId = picker?.value.trim();
            if (pickedId) {
              selectedResources[cap.alias] = { kind: cap.kind, id: pickedId };
            }
          }
          return { approvedAliases, selectedResources, approvedHasExternal };
        };

        const syncExternalAckVisibility = () => {
          const ackWrap = root.querySelector("[data-nolo-external-ack-wrap]") as HTMLElement | null;
          if (!ackWrap) return;
          const { approvedHasExternal } = computeSelection();
          ackWrap.style.display = approvedHasExternal ? "flex" : "none";
        };
        syncExternalAckVisibility();
        for (const optEl of Array.from(root.querySelectorAll("[data-nolo-opt-alias]"))) {
          optEl.addEventListener("change", syncExternalAckVisibility);
        }

        root.querySelector("[data-nolo-consent-cancel]")?.addEventListener("click", () => {
          clearOverlay();
          resolve("handled");
        });

        root.querySelector("[data-nolo-consent-approve]")?.addEventListener("click", async () => {
          const approveBtn = root.querySelector("[data-nolo-consent-approve]") as HTMLButtonElement | null;
          const ackCheckbox = root.querySelector("[data-nolo-external-ack]") as HTMLInputElement | null;

          // R5 & R6: Compute actually approved scope first; require external notice ack ONLY if approved scope has one,
          // and show inline validation errors without wiping form inputs.
          const { approvedAliases, selectedResources, approvedHasExternal } = computeSelection();
          if (approvedHasExternal && !ackCheckbox?.checked) {
            showInlineError("Please confirm the external data handling notice to continue.");
            return;
          }

          if (approveBtn) {
            approveBtn.disabled = true;
            approveBtn.textContent = "Setting up...";
          }

          try {
            const postRes = await fetch(
              `${baseUrl}/api/apps/${encodeURIComponent(cfg.appId)}/user-grant`,
              {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  "Content-Type": "application/json",
                  "X-Nolo-App-Runtime": "1",
                  ...(current.deploymentId ? { "X-Nolo-Deployment-Id": current.deploymentId } : {}),
                },
                body: JSON.stringify({
                  approvedAliases,
                  ...(Object.keys(selectedResources).length > 0 ? { selectedResources } : {}),
                  acknowledgeExternalData: approvedHasExternal ? Boolean(ackCheckbox?.checked) : false,
                  expectedGrantRevision: current.grantRevision,
                  expectedDeploymentId: current.deploymentId,
                  consentSnapshotHash: current.consentSnapshotHash,
                }),
              },
            );

            if (postRes.ok) {
              clearOverlay();
              resolve("retry");
              return;
            }

            const errBody = (await postRes.json().catch(() => null)) as { code?: string; error?: string; message?: string } | null;
            if (postRes.status === 409) {
              // Snapshot or deployment changed since preview -> refresh preview cleanly for re-confirmation,
              // or abort the stale host if deploymentId rolled forward.
              const refreshed = await fetchConsentPreview();
              if (isDeploymentMismatch(refreshed)) {
                clearOverlay();
                showBanner(
                  "deployment-changed",
                  "A newer version of this app was published. Reload to switch safely.",
                  "Reload App",
                  () => window.location.reload(),
                );
                resolve("handled");
                return;
              }
              renderForm(
                refreshed,
                "App permissions were updated while you were reviewing. Please check the latest details and confirm again.",
              );
              return;
            }

            if (approveBtn) {
              approveBtn.disabled = false;
              approveBtn.textContent = "Allow & Continue";
            }
            showInlineError(
              errBody?.message || errBody?.error || "Could not save your authorization. Please try again.",
            );
          } catch {
            if (approveBtn) {
              approveBtn.disabled = false;
              approveBtn.textContent = "Allow & Continue";
            }
            showInlineError("Network error while saving authorization. Please try again.");
          }
        });
      };

      renderForm(preview);
    });
  };

  const handleRecoverableError = (
    event: AppRuntimeHostErrorEvent,
  ): Promise<"retry" | "handled" | "pass"> => {
    if (event.code === "DEPLOYMENT_CHANGED") {
      // Server enforces X-Nolo-Deployment-Id on every runtime request; show the reload
      // banner while returning "handled" so the iframe receives the 409 error cleanly.
      showBanner(
        "deployment-changed",
        "A newer version of this app was published. Reload to switch safely.",
        "Reload App",
        () => window.location.reload(),
      );
      return Promise.resolve("handled");
    }

    if (activePromptPromise) {
      return activePromptPromise;
    }

    if (event.code === "AUTH_REQUIRED") {
      activePromptPromise = showLoginCard().finally(() => {
        activePromptPromise = null;
      });
      return activePromptPromise;
    }

    if (event.code === "CONSENT_REQUIRED" || event.code === "GRANT_REVOKED") {
      activePromptPromise = showConsentDialog(event.message).finally(() => {
        activePromptPromise = null;
      });
      return activePromptPromise;
    }

    return Promise.resolve("pass");
  };

  const bridge = createAppRuntimeHostBridge({
    getTargetWindow: () => frame.contentWindow,
    appId: cfg.appId,
    deploymentId: cfg.deploymentId,
    baseUrl,
    getAuthHeaders: () => ({}),
    credentials: "same-origin",
    ...(cfg.maxConcurrent !== undefined ? { maxConcurrent: cfg.maxConcurrent } : {}),
    ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
    onRecoverableError: handleRecoverableError,
  });

  // Track initial authenticated subject so account switches / sign-out NEVER leak data across channels (F3)
  void fetchCurrentSubject().then((sub) => {
    initialSubject = sub;
  });

  const verifySessionUnchanged = async () => {
    if (initialSubject === undefined) return;
    const latest = await fetchCurrentSubject();
    if (latest !== initialSubject) {
      bridge.destroy();
      showBanner(
        "session-changed",
        "Your Nolo sign-in status changed. Reload to continue safely with the current account.",
        "Reload App",
        () => window.location.reload(),
      );
    }
  };

  window.addEventListener("storage", () => {
    void verifySessionUnchanged();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      void verifySessionUnchanged();
    }
  });

  const appHostPrefix = `/apps/${encodeURIComponent(cfg.appId)}`;
  const rawAppHostPrefix = `/apps/${cfg.appId}`;

  const sanitizeRouterPath = (raw: unknown): string | null => {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\x00-\x1f\x7f]/.test(raw)) {
      return null;
    }
    const parts = raw.split("/").filter(Boolean);
    if (parts.some((seg) => seg === "." || seg === "..")) return null;
    return parts.length > 0 ? `/${parts.join("/")}` : "/";
  };

  const sanitizeRouterQuery = (raw: unknown): string => {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return "";
    if (!raw.startsWith("?") || /[\x00-\x1f\x7f]/.test(raw)) return "";
    return raw;
  };

  const sanitizeRouterHash = (raw: unknown): string => {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return "";
    if (!raw.startsWith("#") || /[\x00-\x1f\x7f]/.test(raw)) return "";
    return raw;
  };

  const extractHostAppPath = (pathname: string): string => {
    let rest = "/";
    if (pathname === appHostPrefix || pathname === `${appHostPrefix}/`) {
      rest = "/";
    } else if (pathname.startsWith(`${appHostPrefix}/`)) {
      rest = pathname.slice(appHostPrefix.length) || "/";
    } else if (pathname === rawAppHostPrefix || pathname === `${rawAppHostPrefix}/`) {
      rest = "/";
    } else if (pathname.startsWith(`${rawAppHostPrefix}/`)) {
      rest = pathname.slice(rawAppHostPrefix.length) || "/";
    }
    if (rest === "/host" || rest === "/host/") return "/";
    return rest;
  };

  window.addEventListener("message", (event: MessageEvent) => {
    const msg = event.data as Record<string, unknown> | null;
    if (event.source !== frame.contentWindow || !msg || typeof msg !== "object" || msg.version !== 1) {
      return;
    }
    if (msg.type === "nolo:runtime:sdk-ready") {
      bridge.connect();
      return;
    }
    if (msg.type === "nolo:router:navigate") {
      const safePath = sanitizeRouterPath(msg.path);
      if (!safePath) return;
      const safeSearch = sanitizeRouterQuery(msg.search);
      const safeHash = sanitizeRouterHash(msg.hash);
      const nextUrl = `${appHostPrefix}${safePath === "/" ? "/" : safePath}${safeSearch}${safeHash}`;
      const historyState = { __noloHostRoute: true, path: safePath, search: safeSearch, hash: safeHash };
      try {
        if (msg.replace === true) {
          window.history.replaceState(historyState, "", nextUrl);
        } else {
          window.history.pushState(historyState, "", nextUrl);
        }
      } catch {
        // Ignore history API failures in restricted contexts.
      }
      if (typeof msg.title === "string") {
        const cleanTitle = msg.title.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 256);
        if (cleanTitle) {
          document.title = cleanTitle;
        }
      }
    }
  });

  window.addEventListener("popstate", () => {
    const appPath = extractHostAppPath(window.location.pathname);
    try {
      frame.contentWindow?.postMessage(
        {
          version: 1,
          type: "nolo:router:popstate",
          path: appPath,
          search: window.location.search || "",
          hash: window.location.hash || "",
        },
        "*",
      );
    } catch {
      // Ignore postMessage failure if frame is detached.
    }
  });
  frame.addEventListener("load", () => {
    bridge.connect();
  });
  window.addEventListener("beforeunload", () => {
    bridge.destroy();
  });
})();
