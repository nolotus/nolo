import {
  createAppRuntimeHostBridge,
  type AppRuntimeHostErrorEvent,
} from "./appRuntimeHostBridge";
import {
  getAppHostCopy,
  NOLO_BRAND_MARK_MONO_SVG,
  NOLO_BRAND_MARK_SVG,
  resolveAppHostLocale,
  type AppHostCopy,
} from "./appHostI18n";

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
  appIconHref?: string;
  publisherId?: string;
  deploymentId: string;
  isPreview?: boolean;
  previewToken?: string;
  apiBasePath?: string;
  locale?: string;
  branding?: { accentColor?: string; loginTagline?: string };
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

function describeOperations(ops: string[], copy: AppHostCopy): string {
  const canWrite = ops.some((op) => op === "write" || op === "append" || op === "invoke");
  const canRead = ops.some((op) => op === "read" || op === "query" || op === "schema_read");
  if (canRead && canWrite) return copy.scopeReadWrite;
  if (canWrite) return copy.scopeWrite;
  return copy.scopeReadOnly;
}

function readStoredBrowserLocale(): string | null {
  try {
    return window.localStorage?.getItem("i18nextLng") ?? null;
  } catch {
    return null;
  }
}

function isSafeIconHref(href: string | undefined): href is string {
  if (!href || typeof href !== "string") return false;
  return (
    href.startsWith("data:image/svg+xml,") ||
    href.startsWith("https://") ||
    href.startsWith("http://") ||
    (href.startsWith("/") && !href.startsWith("//"))
  );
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
  const diagId = (() => {
    try {
      const id = new URLSearchParams(window.location.search).get("__diag_id");
      return id && id.length <= 64 ? id : null;
    } catch {
      return null;
    }
  })();
  const diagQueue: Array<{ kind: "console_error" | "page_error" | "failed_request"; message: string }> = [];
  let diagFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const flushDiagnostics = () => {
    if (!diagId || diagQueue.length === 0) return;
    const batch = diagQueue.splice(0, 20);
    try {
      void fetch(`${baseUrl}/api/apps/${encodeURIComponent(cfg.appId)}/runtime/diagnostics`, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diagId, events: batch }),
      });
    } catch {
      // Best-effort diagnostics beacon.
    }
  };
  const pushDiagnostic = (kind: "console_error" | "page_error" | "failed_request", message: string) => {
    if (!diagId || !message) return;
    diagQueue.push({ kind, message: String(message).slice(0, 300) });
    if (diagQueue.length >= 10) {
      if (diagFlushTimer) { clearTimeout(diagFlushTimer); diagFlushTimer = null; }
      flushDiagnostics();
    } else if (!diagFlushTimer) {
      diagFlushTimer = setTimeout(() => {
        diagFlushTimer = null;
        flushDiagnostics();
      }, 200);
    }
  };
  if (diagId) {
    window.addEventListener("error", (ev) => {
      pushDiagnostic("page_error", ev.message || (ev.error instanceof Error ? ev.error.message : "Host script error"));
    });
    window.addEventListener("unhandledrejection", (ev) => {
      const r = ev.reason;
      pushDiagnostic("page_error", r instanceof Error ? r.message : String(r ?? "Unhandled rejection"));
    });
    const origErr = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      try {
        pushDiagnostic("console_error", args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      } catch {
        pushDiagnostic("console_error", String(args[0] ?? "console.error"));
      }
      origErr(...args);
    };
    window.addEventListener("pagehide", flushDiagnostics);
  }
  let activePromptPromise: Promise<"retry" | "handled" | "pass"> | null = null;
  let initialSubject: string | null | undefined = undefined;

  const getCopy = (): AppHostCopy => {
    const locale = resolveAppHostLocale({
      stored: readStoredBrowserLocale(),
      serverLocale: cfg.locale,
      navigatorLanguages: typeof navigator !== "undefined" ? navigator.languages : undefined,
      navigatorLanguage: typeof navigator !== "undefined" ? navigator.language : undefined,
    });
    return getAppHostCopy(locale);
  };

  const renderAppIconHtml = (): string => {
    if (isSafeIconHref(cfg.appIconHref)) {
      return `<img class="nolo-host-app-icon" src="${escapeHtml(cfg.appIconHref)}" alt="" />`;
    }
    return `<span class="nolo-host-app-icon nolo-host-brand-icon">${NOLO_BRAND_MARK_SVG}</span>`;
  };

  const renderBrandHeader = (title: string, subtitle?: string): string => `
    <div class="nolo-host-brand-head">
      ${renderAppIconHtml()}
      <div class="nolo-host-brand-meta">
        <div class="nolo-host-brand-row">
          <h2 class="nolo-host-title">${escapeHtml(title)}</h2>
          <span class="nolo-host-brand-pill">${escapeHtml(getCopy().brandBadge)}</span>
        </div>
        ${subtitle ? `<p class="nolo-host-subtitle">${escapeHtml(subtitle)}</p>` : ""}
      </div>
    </div>
  `;

  const renderTrustFooter = (copy: AppHostCopy): string => `
    <div class="nolo-host-trust-footer">
      <span class="nolo-host-trust-mark">${NOLO_BRAND_MARK_SVG}</span>
      <span>${escapeHtml(copy.trustFooter)}</span>
    </div>
  `;

  const clearOverlay = () => {
    const root = document.getElementById("nolo-host-overlay");
    if (root) {
      root.innerHTML = "";
      root.style.display = "none";
    }
  };

  type SubjectCheckResult =
    | { kind: "ok"; subject: string | null }
    | { kind: "deployment-changed" }
    | { kind: "transient-error" };

  const resolvedPreviewToken = cfg.isPreview
    ? cfg.previewToken?.trim() || undefined
    : undefined;
  const previewAuthHeaders = (): Record<string, string> =>
    resolvedPreviewToken ? { "X-Nolo-Preview-Token": resolvedPreviewToken } : {};

  const fetchCurrentSubject = async (): Promise<SubjectCheckResult> => {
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
            ...previewAuthHeaders(),
          },
          body: "{}",
        },
      );
      if (res.status === 409) {
        const errBody = (await res.json().catch(() => null)) as { code?: string; error?: string } | null;
        if (errBody?.code === "DEPLOYMENT_CHANGED" || errBody?.error === "DEPLOYMENT_CHANGED") {
          return { kind: "deployment-changed" };
        }
        return { kind: "transient-error" };
      }
      if (res.status === 401) {
        return { kind: "ok", subject: null };
      }
      if (!res.ok) {
        return { kind: "transient-error" };
      }
      const body = (await res.json().catch(() => null)) as { data?: { subject?: string } | null } | null;
      return { kind: "ok", subject: typeof body?.data?.subject === "string" ? body.data.subject : null };
    } catch {
      return { kind: "transient-error" };
    }
  };

  const showBanner = (bannerType: string, message: string, buttonLabel: string, onClick: () => void) => {
    const copy = getCopy();
    const root = ensureOverlayRoot();
    root.style.display = "flex";
    root.innerHTML = `
      <div class="nolo-host-card" role="alertdialog" aria-modal="true" data-nolo-host-banner="${escapeHtml(bannerType)}">
        ${renderBrandHeader(cfg.appName || copy.appUpdateTitle)}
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
      const copy = getCopy();
      const root = ensureOverlayRoot();
      root.style.display = "flex";
      const currentPath = `${window.location.pathname}${window.location.search}`;
      const safeReturn = isSafeHostReturnPath(currentPath)
        ? currentPath
        : `/apps/${encodeURIComponent(cfg.appId)}/host`;
      const loginHref = `/login?returnTo=${encodeURIComponent(safeReturn)}`;
      const title = cfg.appName || copy.loginFallbackAppName;
      const customTagline = typeof cfg.branding?.loginTagline === "string" && cfg.branding.loginTagline.trim()
        ? cfg.branding.loginTagline.trim().slice(0, 120)
        : null;
      const descHtml = customTagline
        ? escapeHtml(customTagline)
        : `${escapeHtml(copy.loginDescBefore)}<strong>${escapeHtml(title)}</strong>${escapeHtml(copy.loginDescAfter)}`;

      root.innerHTML = `
        <div class="nolo-host-card" role="dialog" aria-modal="true" data-nolo-host-dialog="login">
          ${renderBrandHeader(copy.loginTitle, cfg.appName || undefined)}
          <p class="nolo-host-desc">${descHtml}</p>
          <div class="nolo-host-actions">
            <button type="button" class="nolo-host-btn-secondary" data-nolo-login-dismiss>${escapeHtml(copy.continueBrowsing)}</button>
            <a class="nolo-host-btn-primary nolo-host-btn-brand" data-nolo-login-link href="${escapeHtml(loginHref)}">
              <span class="nolo-host-btn-mark">${NOLO_BRAND_MARK_MONO_SVG}</span>
              <span>${escapeHtml(copy.signInWithNolo)}</span>
            </a>
          </div>
          ${renderTrustFooter(copy)}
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
      const copy = getCopy();
      showBanner(
        "deployment-changed",
        copy.deploymentChangedMsg,
        copy.reloadApp,
        () => window.location.reload(),
      );
      return "handled";
    }

    return new Promise((resolve) => {
      const copy = getCopy();
      const root = ensureOverlayRoot();
      root.style.display = "flex";

      const renderForm = (current: ConsentPreviewPayload, errorText?: string) => {
        const capabilities = current.requiredCapabilities ?? [];
        const hasExternal = (current.externalDataNotices ?? []).length > 0;
        const itemsHtml = capabilities
          .map((cap) => {
            const ownerLabel = cap.bindingMode === "user" ? copy.ownerUser : copy.ownerShared;
            const scopeLabel = describeOperations(cap.operations, copy);
            const autoLabel =
              cap.bindingMode === "user"
                ? cap.alreadyBoundResourceId
                  ? copy.existingResource(cap.kind)
                  : cap.willAutoCreate
                    ? copy.autoCreateTable(cap.templateTitle || cap.alias)
                    : copy.chooseExistingResource(cap.kind)
                : copy.readOnlySharedData;
            const optionalCheckbox = !cap.required
              ? `<label class="nolo-host-opt"><input type="checkbox" data-nolo-opt-alias="${escapeHtml(cap.alias)}" /> ${escapeHtml(copy.optionalPermission)}</label>`
              : `<span class="nolo-host-badge">${escapeHtml(copy.requiredBadge)}</span>`;
            const existingPicker =
              cap.bindingMode === "user" && !cap.alreadyBoundResourceId
                ? `<div class="nolo-host-picker">
                     <label class="nolo-host-picker-label">${escapeHtml(copy.existingPickerLabel(cap.kind))}</label>
                     <input type="text" class="nolo-host-input" data-nolo-select-alias="${escapeHtml(cap.alias)}" data-nolo-select-kind="${escapeHtml(cap.kind)}" placeholder="${escapeHtml(copy.existingPickerPlaceholder)}" />
                   </div>`
                : "";
            const externalNote = cap.externalDataNotice
              ? `<p class="nolo-host-notice">${escapeHtml(copy.externalDataPrefix)}${escapeHtml(cap.externalDataNotice)}</p>`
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
               <span>${escapeHtml(copy.externalDataAck)}</span>
             </label>`
          : "";

        root.innerHTML = `
          <div class="nolo-host-card" role="dialog" aria-modal="true" data-nolo-host-dialog="consent">
            ${renderBrandHeader(
              current.appName || cfg.appName || copy.consentFallbackTitle,
              copy.authorLabel(current.publisherId || cfg.publisherId || copy.creatorFallback),
            )}
            <p class="nolo-host-desc">${escapeHtml(initialReasonMessage || copy.consentDefaultDesc)}</p>
            <div class="nolo-host-error" role="alert" data-nolo-consent-error style="${errorText ? "" : "display:none;"}">${errorText ? escapeHtml(errorText) : ""}</div>
            <ul class="nolo-host-cap-list">${itemsHtml}</ul>
            ${externalAckHtml}
            <div class="nolo-host-actions">
              <button type="button" class="nolo-host-btn-secondary" data-nolo-consent-cancel>${escapeHtml(copy.cancel)}</button>
              <button type="button" class="nolo-host-btn-primary nolo-host-btn-brand" data-nolo-consent-approve>${escapeHtml(copy.allowAndContinue)}</button>
            </div>
            ${renderTrustFooter(copy)}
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
            showInlineError(copy.externalDataRequiredError);
            return;
          }

          if (approveBtn) {
            approveBtn.disabled = true;
            approveBtn.textContent = copy.settingUp;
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
                  ...previewAuthHeaders(),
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
                  copy.deploymentChangedMsg,
                  copy.reloadApp,
                  () => window.location.reload(),
                );
                resolve("handled");
                return;
              }
              renderForm(refreshed, copy.permissionsUpdatedError);
              return;
            }

            if (approveBtn) {
              approveBtn.disabled = false;
              approveBtn.textContent = copy.allowAndContinue;
            }
            showInlineError(errBody?.message || errBody?.error || copy.saveAuthError);
          } catch {
            if (approveBtn) {
              approveBtn.disabled = false;
              approveBtn.textContent = copy.allowAndContinue;
            }
            showInlineError(copy.networkAuthError);
          }
        });
      };

      renderForm(preview);
    });
  };

  const handleRecoverableError = (
    event: AppRuntimeHostErrorEvent,
  ): Promise<"retry" | "handled" | "pass"> => {
    if (diagId) {
      pushDiagnostic("failed_request", `${event.code}: ${event.message || "runtime error"}`);
    }
    if (event.code === "DEPLOYMENT_CHANGED") {
      const copy = getCopy();
      // Server enforces X-Nolo-Deployment-Id on every runtime request; show the reload
      // banner while returning "handled" so the iframe receives the 409 error cleanly.
      showBanner(
        "deployment-changed",
        copy.deploymentChangedMsg,
        copy.reloadApp,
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
    ...(cfg.isPreview ? { isPreview: true } : {}),
    ...(resolvedPreviewToken ? { previewToken: resolvedPreviewToken } : {}),
    ...(cfg.apiBasePath ? { apiBasePath: cfg.apiBasePath } : {}),
    baseUrl,
    getAuthHeaders: () => ({}),
    credentials: "same-origin",
    ...(cfg.maxConcurrent !== undefined ? { maxConcurrent: cfg.maxConcurrent } : {}),
    ...(cfg.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
    onRecoverableError: handleRecoverableError,
  });

  // Track initial authenticated subject so account switches / sign-out NEVER leak data across channels (F3)
  void fetchCurrentSubject().then((res) => {
    if (res.kind === "ok") {
      initialSubject = res.subject;
    }
  });

  const verifySessionUnchanged = async () => {
    const res = await fetchCurrentSubject();
    if (res.kind === "transient-error") return;
    if (res.kind === "deployment-changed") {
      const copy = getCopy();
      showBanner(
        "deployment-changed",
        copy.deploymentChangedMsg,
        copy.reloadApp,
        () => window.location.reload(),
      );
      return;
    }
    if (initialSubject === undefined) {
      initialSubject = res.subject;
      return;
    }
    if (res.subject !== initialSubject) {
      const copy = getCopy();
      bridge.destroy();
      showBanner(
        "session-changed",
        copy.sessionChangedMsg,
        copy.reloadApp,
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

  const baseAppHostPrefix = `/apps/${encodeURIComponent(cfg.appId)}`;
  const rawBaseAppHostPrefix = `/apps/${cfg.appId}`;
  const previewPathMatch = window.location.pathname.match(new RegExp(`^/apps/${cfg.appId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(@[^/]+)`));
  const previewSeg = previewPathMatch ? `/${previewPathMatch[1]}` : "";
  const appHostPrefix = `${baseAppHostPrefix}${previewSeg}`;
  const rawAppHostPrefix = `${rawBaseAppHostPrefix}${previewSeg}`;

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
    if (msg.type === "nolo:runtime:diagnostic" && diagId) {
      const kind = msg.kind === "console_error" || msg.kind === "page_error" || msg.kind === "failed_request"
        ? msg.kind
        : "page_error";
      if (typeof msg.message === "string") {
        pushDiagnostic(kind, msg.message);
      }
      return;
    }
    if (msg.type === "nolo:router:navigate") {
      const safePath = sanitizeRouterPath(msg.path);
      if (!safePath) return;
      const safeSearch = sanitizeRouterQuery(msg.search);
      const safeHash = sanitizeRouterHash(msg.hash);
      let mergedSearch = safeSearch;
      if (resolvedPreviewToken) {
        const sp = new URLSearchParams(mergedSearch.startsWith("?") ? mergedSearch.slice(1) : mergedSearch);
        if (!sp.get("__preview_token")) sp.set("__preview_token", resolvedPreviewToken);
        mergedSearch = `?${sp.toString()}`;
      }
      const nextUrl = `${appHostPrefix}${safePath === "/" ? "/" : safePath}${mergedSearch}${safeHash}`;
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
