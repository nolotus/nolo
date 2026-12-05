// packages/desktop/src/bun/noloBrowserPageAgent.ts
//
// Self-contained page-side scripts injected into <electrobun-webview> tabs by
// Nolo Desktop's built-in browser RPC bridge.
//
// Design invariants:
// 1. Zero external dependencies: every generated script is a self-contained IIFE
//    that communicates back to the host exclusively via
//    `__electrobunSendToHost({ type: "nolo-browser-rpc-result", requestId, ... })`.
// 2. Zero DOM mutation for element refs: `read_page` stores collected element
//    references in `window.__noloBrowserSnapshot` keyed by `snapshotToken` so
//    subsequent `click`/`type`/`set_select_value`/`read_select_options_list`
//    calls resolve exact live DOM nodes without dirtying page attributes.
// 3. Bounded outputs: text, HTML, options, console entries, and eval results are
//    always capped inside the page before crossing the host-message bridge.

export type PageAgentReadPageArgs = {
  selector?: string;
  viewportOnly?: boolean;
  includeHtml?: boolean;
  snapshotToken: string;
};

export type PageAgentTargetArgs = {
  elementIndex?: number;
  snapshotToken?: string;
  selector?: string;
};

export type PageAgentClickArgs = PageAgentTargetArgs & {
  probeOnly?: boolean;
};

export type PageAgentTypeArgs = PageAgentTargetArgs & {
  text: string;
  clearFirst?: boolean;
  pressEnter?: boolean;
  probeOnly?: boolean;
};

export type PageAgentSetSelectValueArgs = PageAgentTargetArgs & {
  value?: string;
  label?: string;
  probeOnly?: boolean;
};

export type PageAgentReadSelectOptionsArgs = PageAgentTargetArgs & {
  offset?: number;
  limit?: number;
};

export type PageAgentPressArgs = {
  key: string;
  selector?: string;
  elementIndex?: number;
  snapshotToken?: string;
  probeOnly?: boolean;
};

export type PageAgentScrollArgs = {
  selector?: string;
  deltaX?: number;
  deltaY?: number;
  to?: "top" | "bottom";
};

export type PageAgentReadConsoleArgs = {
  limit?: number;
  clear?: boolean;
};

export type PageAgentEvalArgs = {
  expression: string;
  awaitPromise?: boolean;
  timeoutMs?: number;
};

const SHARED_HELPERS_SOURCE = `
const CONSOLE_CAP = 200;
const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[role=button]",
  "[role=link]",
  "[role=textbox]",
  "[role=combobox]",
  "[role=checkbox]",
  "[role=radio]",
  "[role=switch]",
  "[role=tab]",
  "[role=menuitem]",
  "[role=option]",
  "[contenteditable=true]",
  "[contenteditable='']"
].join(",");

function ensureConsoleHook() {
  if (window.__noloConsoleHookInstalled) return;
  window.__noloConsoleHookInstalled = true;
  window.__noloConsoleBuffer = Array.isArray(window.__noloConsoleBuffer) ? window.__noloConsoleBuffer : [];
  const levels = ["log", "info", "warn", "error", "debug"];
  for (const level of levels) {
    const orig = console[level];
    if (typeof orig !== "function") continue;
    console[level] = function(...args) {
      try {
        const text = args.map((item) => {
          if (typeof item === "string") return item;
          if (item instanceof Error) return item.stack || item.message || String(item);
          try { return JSON.stringify(item); } catch { return String(item); }
        }).join(" ").slice(0, 2000);
        window.__noloConsoleBuffer.push({
          type: level,
          level,
          text,
          timestamp: Date.now(),
        });
        if (window.__noloConsoleBuffer.length > CONSOLE_CAP) {
          window.__noloConsoleBuffer.splice(0, window.__noloConsoleBuffer.length - CONSOLE_CAP);
        }
      } catch {}
      return orig.apply(this, args);
    };
  }
}

function normalizeWhitespace(value) {
  return String(value || "").replace(/\\s+/g, " ").trim();
}

function isElementVisible(el, viewportOnly) {
  if (!el || !(el instanceof Element)) return false;
  const style = window.getComputedStyle(el);
  if (!style || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return false;
  if (viewportOnly) {
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) return false;
  }
  return true;
}

function computeAccessibleName(el) {
  if (!el || !(el instanceof Element)) return "";
  const ariaLabel = normalizeWhitespace(el.getAttribute("aria-label"));
  if (ariaLabel) return ariaLabel;
  const labelledBy = normalizeWhitespace(el.getAttribute("aria-labelledby"));
  if (labelledBy) {
    const parts = labelledBy.split(/\\s+/).map((id) => {
      const target = document.getElementById(id);
      return target ? normalizeWhitespace(target.innerText || target.textContent) : "";
    }).filter(Boolean);
    if (parts.length) return parts.join(" ");
  }
  if (el.id) {
    try {
      const label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      const labelText = label ? normalizeWhitespace(label.innerText || label.textContent) : "";
      if (labelText) return labelText;
    } catch {}
  }
  const closestLabel = el.closest && el.closest("label");
  if (closestLabel && closestLabel !== el) {
    const cloneText = normalizeWhitespace(closestLabel.innerText || closestLabel.textContent);
    if (cloneText) return cloneText;
  }
  const placeholder = normalizeWhitespace(el.getAttribute("placeholder"));
  if (placeholder) return placeholder;
  const title = normalizeWhitespace(el.getAttribute("title"));
  if (title) return title;
  const alt = normalizeWhitespace(el.getAttribute("alt"));
  if (alt) return alt;
  const tag = (el.tagName || "").toLowerCase();
  if (tag === "input" && (el.type === "submit" || el.type === "button" || el.type === "reset")) {
    const val = normalizeWhitespace(el.value);
    if (val) return val;
  }
  return normalizeWhitespace(el.innerText || el.textContent).slice(0, 200);
}

function describeElement(el) {
  const tag = (el.tagName || "").toLowerCase();
  const role = normalizeWhitespace(el.getAttribute("role")) || undefined;
  const type = tag === "input" ? normalizeWhitespace(el.getAttribute("type") || "text") : undefined;
  const name = computeAccessibleName(el);
  const disabled = Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
  const readonly = Boolean(el.readOnly || el.getAttribute("aria-readonly") === "true");
  const href = tag === "a" ? normalizeWhitespace(el.getAttribute("href")) || undefined : undefined;
  let value;
  if (tag === "input") {
    if (el.type === "password") value = el.value ? "[redacted]" : "";
    else if (el.type === "checkbox" || el.type === "radio") value = el.checked ? "checked" : "unchecked";
    else value = String(el.value || "").slice(0, 120);
  } else if (tag === "textarea") {
    value = String(el.value || "").slice(0, 120);
  } else if (tag === "select") {
    const selected = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    value = selected ? normalizeWhitespace(selected.textContent || selected.value) : String(el.value || "");
  } else if (el.isContentEditable) {
    value = normalizeWhitespace(el.innerText || el.textContent).slice(0, 120);
  }
  const entry = { tag, name, disabled, readonly };
  if (role) entry.role = role;
  if (type) entry.type = type;
  if (href) entry.href = href;
  if (typeof value === "string" && value.length > 0) entry.value = value;
  if (tag === "select") {
    const opts = Array.from(el.options || []);
    entry.optionCount = opts.length;
    entry.options = opts.slice(0, 24).map((opt) => ({
      value: String(opt.value || ""),
      label: normalizeWhitespace(opt.textContent || opt.label || ""),
      disabled: Boolean(opt.disabled),
      selected: Boolean(opt.selected),
    }));
  }
  return entry;
}

function computePageSignature(root, elements) {
  const text = normalizeWhitespace((root && (root.innerText || root.textContent)) || "");
  const head = text.slice(0, 240);
  const tail = text.slice(-120);
  const elSummary = elements.slice(0, 40).map((e) => [e.tag, e.name.slice(0, 32), e.value || "", e.disabled ? "1" : "0"].join(":")).join("|");
  return [location.href, document.title || "", String(text.length), head, tail, String(elements.length), elSummary].join("\\n");
}

function resolveTarget(args) {
  if (typeof args.elementIndex === "number") {
    const snap = window.__noloBrowserSnapshot;
    if (!snap || (args.snapshotToken && snap.token !== args.snapshotToken)) {
      return { error: { code: "STALE_ELEMENT_REF", message: "The page changed since the last read_page. Call browser_read_page again." } };
    }
    const el = snap.elements[args.elementIndex];
    if (!el || !el.isConnected) {
      return { error: { code: "STALE_ELEMENT_REF", message: "The referenced element is no longer in the DOM. Call browser_read_page again." } };
    }
    return { element: el };
  }
  if (typeof args.selector === "string" && args.selector.trim()) {
    try {
      const el = document.querySelector(args.selector.trim());
      if (!el) {
        return { error: { code: "ELEMENT_NOT_FOUND", message: "No element matched selector: " + args.selector } };
      }
      return { element: el };
    } catch (err) {
      return { error: { code: "INVALID_SELECTOR", message: String(err && err.message ? err.message : err) } };
    }
  }
  return { error: { code: "ELEMENT_TARGET_REQUIRED", message: "Provide elementRef from browser_read_page or a CSS selector." } };
}

function setNativeValue(el, nextValue) {
  const tag = (el.tagName || "").toLowerCase();
  const proto = tag === "textarea"
    ? window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype
    : tag === "select"
      ? window.HTMLSelectElement && window.HTMLSelectElement.prototype
      : window.HTMLInputElement && window.HTMLInputElement.prototype;
  const descriptor = proto && Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor && typeof descriptor.set === "function") {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
}
`;

function wrapPageScript(requestId: string, body: string, args: unknown): string {
  return `(() => {
  const __requestId = ${JSON.stringify(requestId)};
  const __args = ${JSON.stringify(args)};
  const __reply = (payload) => {
    try {
      globalThis.__electrobunSendToHost && globalThis.__electrobunSendToHost(Object.assign({ type: "nolo-browser-rpc-result", requestId: __requestId }, payload));
    } catch {}
  };
  Promise.resolve().then(async () => {
    ${SHARED_HELPERS_SOURCE}
    ensureConsoleHook();
    ${body}
  }).then(
    (result) => __reply({ ok: true, result }),
    (err) => __reply({
      ok: false,
      error: {
        code: (err && typeof err.code === "string" && err.code) || "PAGE_EXECUTION_ERROR",
        message: (err && err.message) ? String(err.message) : String(err),
        ...(err && err.details !== undefined ? { details: err.details } : {}),
      },
    })
  );
})();`;
}

export function buildReadPageScript(requestId: string, args: PageAgentReadPageArgs): string {
  return wrapPageScript(
    requestId,
    `
    let root = document.body || document.documentElement;
    let region = "";
    if (typeof __args.selector === "string" && __args.selector.trim()) {
      region = __args.selector.trim();
      try {
        root = document.querySelector(region);
      } catch (err) {
        return { ok: false, code: "INVALID_SELECTOR", message: String(err && err.message ? err.message : err), region };
      }
      if (!root) {
        return { ok: false, code: "REGION_NOT_FOUND", message: "Selector did not match any element: " + region, region };
      }
    }
    const candidates = Array.from(root.querySelectorAll(INTERACTIVE_SELECTOR));
    const domElements = [];
    const described = [];
    for (const el of candidates) {
      if (!isElementVisible(el, Boolean(__args.viewportOnly))) continue;
      const idx = domElements.length;
      domElements.push(el);
      const info = describeElement(el);
      info.index = idx;
      described.push(info);
    }
    window.__noloBrowserSnapshot = {
      token: __args.snapshotToken,
      elements: domElements,
      capturedAt: Date.now(),
    };
    const rawText = String((root && (root.innerText || root.textContent)) || "").trim().slice(0, 60000);
    const rawHtml = __args.includeHtml && root ? String(root.outerHTML || "").slice(0, 20000) : "";
    const signature = computePageSignature(root, described);
    return {
      ok: true,
      url: location.href,
      title: document.title || "",
      region,
      text: rawText,
      ...(rawHtml ? { html: rawHtml } : {}),
      elementCount: described.length,
      elements: described,
      signature,
      snapshotToken: __args.snapshotToken,
    };
    `,
    args,
  );
}

export function buildReadSelectOptionsScript(
  requestId: string,
  args: PageAgentReadSelectOptionsArgs,
): string {
  return wrapPageScript(
    requestId,
    `
    const resolved = resolveTarget(__args);
    if (resolved.error) {
      const e = new Error(resolved.error.message);
      e.code = resolved.error.code;
      throw e;
    }
    const el = resolved.element;
    if ((el.tagName || "").toLowerCase() !== "select") {
      const e = new Error("Target element is not a <select> control.");
      e.code = "NOT_A_SELECT";
      throw e;
    }
    const opts = Array.from(el.options || []);
    const offset = Math.max(0, Math.min(opts.length, Number(__args.offset) || 0));
    const limit = Math.max(1, Math.min(200, Number(__args.limit) || 100));
    const slice = opts.slice(offset, offset + limit).map((opt, i) => ({
      index: offset + i,
      value: String(opt.value || ""),
      label: normalizeWhitespace(opt.textContent || opt.label || ""),
      disabled: Boolean(opt.disabled),
      selected: Boolean(opt.selected),
    }));
    return {
      ok: true,
      name: computeAccessibleName(el),
      optionCount: opts.length,
      offset,
      nextOffset: offset + slice.length < opts.length ? offset + slice.length : null,
      options: slice,
    };
    `,
    args,
  );
}

export function buildClickScript(requestId: string, args: PageAgentClickArgs): string {
  return wrapPageScript(
    requestId,
    `
    const resolved = resolveTarget(__args);
    if (resolved.error) {
      const e = new Error(resolved.error.message);
      e.code = resolved.error.code;
      throw e;
    }
    const el = resolved.element;
    const info = describeElement(el);
    if (info.disabled) {
      const e = new Error("Target element is disabled.");
      e.code = "ELEMENT_DISABLED";
      throw e;
    }
    if (__args.probeOnly) {
      return { probed: true, target: info, url: location.href };
    }
    const beforeUrl = location.href;
    const beforeTitle = document.title || "";
    try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
    try { if (typeof el.focus === "function") el.focus(); } catch {}
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    if (typeof el.click === "function") {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    }
    return {
      clicked: true,
      target: info,
      beforeUrl,
      afterUrl: location.href,
      beforeTitle,
      afterTitle: document.title || "",
      urlChanged: location.href !== beforeUrl,
      activeTag: document.activeElement ? (document.activeElement.tagName || "").toLowerCase() : "",
    };
    `,
    args,
  );
}

export function buildTypeScript(requestId: string, args: PageAgentTypeArgs): string {
  return wrapPageScript(
    requestId,
    `
    const resolved = resolveTarget(__args);
    if (resolved.error) {
      const e = new Error(resolved.error.message);
      e.code = resolved.error.code;
      throw e;
    }
    const el = resolved.element;
    const info = describeElement(el);
    if (info.tag === "select") {
      const e = new Error("Cannot type into a native <select>; use browser_set_select_value instead.");
      e.code = "TYPE_ON_SELECT_REFUSED";
      throw e;
    }
    if (info.disabled) {
      const e = new Error("Target element is disabled.");
      e.code = "ELEMENT_DISABLED";
      throw e;
    }
    if (info.readonly) {
      const e = new Error("Target element is read-only.");
      e.code = "ELEMENT_READONLY";
      throw e;
    }
    if (__args.probeOnly) {
      return { probed: true, target: info, url: location.href };
    }
    try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
    try { if (typeof el.focus === "function") el.focus(); } catch {}
    const text = String(__args.text ?? "");
    const clearFirst = __args.clearFirst !== false;
    let actualValue = "";
    if (el.isContentEditable) {
      const next = clearFirst ? text : (String(el.textContent || "") + text);
      el.textContent = next;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      actualValue = String(el.textContent || "");
    } else {
      const prev = String(el.value || "");
      const next = clearFirst ? text : (prev + text);
      setNativeValue(el, next);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      actualValue = String(el.value || "");
    }
    if (__args.pressEnter) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      if (el.form && typeof el.form.requestSubmit === "function") {
        try { el.form.requestSubmit(); } catch {}
      }
    }
    return {
      typed: true,
      target: info,
      expectedValue: clearFirst ? text : undefined,
      actualValue: info.type === "password" ? "[redacted]" : actualValue.slice(0, 200),
      valueMatches: info.type === "password" ? true : (clearFirst ? actualValue === text : actualValue.endsWith(text)),
      url: location.href,
    };
    `,
    args,
  );
}

export function buildSetSelectValueScript(
  requestId: string,
  args: PageAgentSetSelectValueArgs,
): string {
  return wrapPageScript(
    requestId,
    `
    const resolved = resolveTarget(__args);
    if (resolved.error) {
      const e = new Error(resolved.error.message);
      e.code = resolved.error.code;
      throw e;
    }
    const el = resolved.element;
    const info = describeElement(el);
    if (info.tag !== "select") {
      const e = new Error("Target element is not a native <select>.");
      e.code = "NOT_A_SELECT";
      throw e;
    }
    if (info.disabled) {
      const e = new Error("Target <select> is disabled.");
      e.code = "ELEMENT_DISABLED";
      throw e;
    }
    if (__args.probeOnly) {
      return { probed: true, target: info, url: location.href };
    }
    const opts = Array.from(el.options || []);
    const preview = opts.slice(0, 12).map((opt) => ({
      value: String(opt.value || ""),
      label: normalizeWhitespace(opt.textContent || opt.label || ""),
      disabled: Boolean(opt.disabled),
      selected: Boolean(opt.selected),
    }));
    let matches = [];
    if (typeof __args.value === "string") {
      matches = opts.filter((opt) => String(opt.value || "") === __args.value);
    } else if (typeof __args.label === "string") {
      const needle = normalizeWhitespace(__args.label);
      matches = opts.filter((opt) => normalizeWhitespace(opt.textContent || opt.label || "") === needle);
    }
    if (matches.length === 0) {
      const e = new Error("Requested option was not found in <select>.");
      e.code = "OPTION_NOT_FOUND";
      e.details = { optionCount: opts.length, options: preview };
      throw e;
    }
    if (matches.length > 1) {
      const e = new Error("Multiple options matched the requested label; specify value instead.");
      e.code = "OPTION_AMBIGUOUS";
      e.details = { optionCount: opts.length, options: preview };
      throw e;
    }
    const chosen = matches[0];
    if (chosen.disabled) {
      const e = new Error("Requested option is disabled.");
      e.code = "OPTION_DISABLED";
      e.details = { optionCount: opts.length, options: preview };
      throw e;
    }
    try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
    try { if (typeof el.focus === "function") el.focus(); } catch {}
    setNativeValue(el, chosen.value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (!el.isConnected) {
      return {
        ok: false,
        effect: "uncertain",
        code: "SELECT_GONE",
        message: "The <select> element was removed from the DOM after change.",
      };
    }
    const readBackValue = String(el.value || "");
    const readBackOption = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    const readBackLabel = readBackOption ? normalizeWhitespace(readBackOption.textContent || readBackOption.label || "") : "";
    const verified = readBackValue === String(chosen.value || "");
    if (!verified) {
      const e = new Error("The page reverted or rejected the selected option.");
      e.code = "SELECT_VALUE_NOT_APPLIED";
      e.details = { requestedValue: chosen.value, actualValue: readBackValue, optionCount: opts.length };
      throw e;
    }
    return {
      ok: true,
      verified: true,
      value: readBackValue,
      label: readBackLabel,
      optionCount: opts.length,
    };
    `,
    args,
  );
}

export function buildPressScript(requestId: string, args: PageAgentPressArgs): string {
  return wrapPageScript(
    requestId,
    `
    let el = document.activeElement || document.body || document.documentElement;
    if (typeof __args.elementIndex === "number" || (typeof __args.selector === "string" && __args.selector.trim())) {
      const resolved = resolveTarget(__args);
      if (resolved.error) {
        const e = new Error(resolved.error.message);
        e.code = resolved.error.code;
        throw e;
      }
      el = resolved.element;
    }
    const info = el instanceof Element ? describeElement(el) : { tag: "", name: "" };
    if (__args.probeOnly) {
      return { probed: true, target: info, url: location.href };
    }
    try { if (el && typeof el.focus === "function") el.focus(); } catch {}
    const key = String(__args.key || "");
    const init = { key, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    el.dispatchEvent(new KeyboardEvent("keypress", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
    if (key === "Enter" && el instanceof HTMLElement) {
      const tag = (el.tagName || "").toLowerCase();
      if (tag === "button" || tag === "a" || el.getAttribute("role") === "button") {
        el.click();
      } else if (el.form && typeof el.form.requestSubmit === "function") {
        try { el.form.requestSubmit(); } catch {}
      }
    }
    return {
      pressed: true,
      key,
      target: info,
      url: location.href,
    };
    `,
    args,
  );
}

export function buildScrollScript(requestId: string, args: PageAgentScrollArgs): string {
  return wrapPageScript(
    requestId,
    `
    let container = null;
    if (typeof __args.selector === "string" && __args.selector.trim()) {
      container = document.querySelector(__args.selector.trim());
      if (!container) {
        const e = new Error("No element matched scroll selector: " + __args.selector);
        e.code = "ELEMENT_NOT_FOUND";
        throw e;
      }
    }
    if (container) {
      if (__args.to === "top") container.scrollTop = 0;
      else if (__args.to === "bottom") container.scrollTop = container.scrollHeight;
      else container.scrollBy(Number(__args.deltaX) || 0, Number(__args.deltaY) || 0);
      return {
        scrollX: container.scrollLeft,
        scrollY: container.scrollTop,
        scrollWidth: container.scrollWidth,
        scrollHeight: container.scrollHeight,
      };
    }
    if (__args.to === "top") {
      window.scrollTo(0, 0);
    } else if (__args.to === "bottom") {
      window.scrollTo(0, document.documentElement.scrollHeight || document.body.scrollHeight || 0);
    } else {
      window.scrollBy(Number(__args.deltaX) || 0, Number(__args.deltaY) || 0);
    }
    return {
      scrollX: window.scrollX || window.pageXOffset || 0,
      scrollY: window.scrollY || window.pageYOffset || 0,
      scrollWidth: document.documentElement.scrollWidth || 0,
      scrollHeight: document.documentElement.scrollHeight || 0,
    };
    `,
    args,
  );
}

export function buildReadConsoleScript(requestId: string, args: PageAgentReadConsoleArgs): string {
  return wrapPageScript(
    requestId,
    `
    const buffer = Array.isArray(window.__noloConsoleBuffer) ? window.__noloConsoleBuffer.slice() : [];
    if (__args.clear) {
      window.__noloConsoleBuffer = [];
    }
    return { entries: buffer };
    `,
    args,
  );
}

export function buildEvalScript(requestId: string, args: PageAgentEvalArgs): string {
  return wrapPageScript(
    requestId,
    `
    const expr = String(__args.expression || "");
    const timeoutMs = Math.max(100, Math.min(60000, Number(__args.timeoutMs) || 5000));
    const run = async () => {
      const fn = new Function("return (\\n" + expr + "\\n);");
      let value = fn();
      if (__args.awaitPromise && value && typeof value.then === "function") {
        value = await value;
      }
      if (value === undefined) return { type: "undefined", value: null };
      if (value === null) return { type: "null", value: null };
      const t = typeof value;
      if (t === "string" || t === "number" || t === "boolean") {
        return { type: t, value: t === "string" ? value.slice(0, 8000) : value };
      }
      try {
        const serialized = JSON.stringify(value);
        if (serialized.length > 8000) {
          return { type: "object", value: serialized.slice(0, 8000) + "...[truncated]", truncated: true };
        }
        return { type: "object", value: JSON.parse(serialized) };
      } catch {
        return { type: t, value: String(value).slice(0, 8000) };
      }
    };
    const timer = new Promise((_, reject) =>
      setTimeout(() => {
        const e = new Error("eval_script timed out after " + timeoutMs + "ms");
        e.code = "EVAL_TIMEOUT";
        reject(e);
      }, timeoutMs)
    );
    return await Promise.race([run(), timer]);
    `,
    args,
  );
}
