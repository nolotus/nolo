import type { AppSelectedNode } from "./appInspectorStore";

export const NOLO_INSPECTOR_MESSAGE_SOURCE = "nolo-inspector" as const;

export type InspectorToHostMessage =
  | { source: typeof NOLO_INSPECTOR_MESSAGE_SOURCE; type: "ready" }
  | { source: typeof NOLO_INSPECTOR_MESSAGE_SOURCE; type: "selected"; node: AppSelectedNode };

export type HostToInspectorMessage = {
  source: typeof NOLO_INSPECTOR_MESSAGE_SOURCE;
  type: "set-inspecting";
  value: boolean;
};

export interface PreviewToolbarConfig {
  appId: string;
  deploymentId: string;
  sourceCommit?: string;
  exitHref: string;
  canPromote?: boolean;
}

export function isInspectorToHostMessage(data: unknown): data is InspectorToHostMessage {
  if (!data || typeof data !== "object") return false;
  const rec = data as Record<string, unknown>;
  if (rec.source !== NOLO_INSPECTOR_MESSAGE_SOURCE) return false;
  if (rec.type === "ready") return true;
  if (rec.type === "selected" && rec.node && typeof rec.node === "object") {
    const node = rec.node as Record<string, unknown>;
    return typeof node.cssPath === "string" && typeof node.tagName === "string";
  }
  return false;
}

/**
 * 构建注入到被预览页面（本地开发预览、托管 App 编辑台沙箱或 `@deploymentId` 预览页）的自包含 IIFE。
 * - 统一单一真值：替代原先 `installInspector.ts` 与 `inspectorClientSource.ts` 的双份 DOM 采集逻辑。
 * - 当传入 `previewBar` 且页面处于顶层窗口（非 iframe 内嵌）时，额外渲染极简预览浮条（版本标识、点选批注、一键上线、退出预览）。
 */
export function buildInspectorClientScript(previewBar?: PreviewToolbarConfig): string {
  const barJson = previewBar ? JSON.stringify(previewBar) : "null";
  return `(function () {
  if (window.__noloInspectorInstalled) return;
  window.__noloInspectorInstalled = true;

  var SOURCE = ${JSON.stringify(NOLO_INSPECTOR_MESSAGE_SOURCE)};
  var BAR = ${barJson};
  var doc = document;
  var inspecting = false;
  var overlay = null;
  var label = null;
  var barRoot = null;
  var inspectBtn = null;
  var toastEl = null;

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = doc.createElement("div");
    overlay.style.cssText = "position:absolute;pointer-events:none;border:2px solid #3b82f6;background:rgba(59,130,246,0.1);z-index:2147483646;box-sizing:border-box;transition:top 80ms ease-out,left 80ms ease-out,width 80ms ease-out,height 80ms ease-out,opacity 80ms ease-out;";
    label = doc.createElement("div");
    label.style.cssText = "position:absolute;top:-24px;left:-2px;background:#3b82f6;color:#fff;padding:2px 6px;font:12px/1.4 ui-monospace,monospace;border-radius:4px 4px 0 0;white-space:nowrap;";
    overlay.appendChild(label);
    return overlay;
  }

  function hideOverlay() {
    if (overlay && overlay.parentElement) overlay.parentElement.removeChild(overlay);
  }

  function isChrome(el) {
    if (!el || el === doc.body || el === doc.documentElement || el === overlay || el === label) return true;
    if (barRoot && (el === barRoot || barRoot.contains(el))) return true;
    return false;
  }

  function getCssPath(el) {
    var path = [];
    var current = el;
    while (current && current.nodeType === 1) {
      var selector = current.nodeName.toLowerCase();
      if (current.id) {
        path.unshift(selector + "#" + current.id);
        break;
      }
      var sibling = current.previousElementSibling;
      var nth = 1;
      while (sibling) {
        if (sibling.nodeName.toLowerCase() === selector) nth++;
        sibling = sibling.previousElementSibling;
      }
      if (nth > 1 || current.nextElementSibling) selector += ":nth-of-type(" + nth + ")";
      path.unshift(selector);
      current = current.parentElement;
    }
    return path.join(" > ");
  }

  function findNearestLoc(el) {
    var cur = el;
    while (cur && cur.nodeType === 1) {
      var loc = cur.getAttribute("data-nolo-loc");
      if (loc) return loc;
      cur = cur.parentElement;
    }
    return undefined;
  }

  function collect(el) {
    return {
      cssPath: getCssPath(el),
      tagName: el.tagName.toLowerCase(),
      classList: Array.prototype.slice.call(el.classList),
      textSnippet: (el.innerText || "").trim().slice(0, 80),
      outerHTMLSnippet: (el.outerHTML || "").slice(0, 1000),
      noloLoc: findNearestLoc(el)
    };
  }

  function showToast(msg) {
    if (!toastEl) {
      toastEl = doc.createElement("div");
      toastEl.style.cssText = "position:fixed;bottom:64px;right:16px;z-index:2147483647;background:#18181b;color:#fafafa;padding:8px 12px;border-radius:8px;font:12px/1.4 -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,0.28);max-width:340px;";
      doc.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.display = "block";
    clearTimeout(toastEl.__timer);
    toastEl.__timer = setTimeout(function () { toastEl.style.display = "none"; }, 2800);
  }

  function setInspecting(next) {
    inspecting = next;
    doc.documentElement.style.cursor = next ? "crosshair" : "";
    if (inspectBtn) {
      inspectBtn.style.background = next ? "#2563eb" : "rgba(255,255,255,0.12)";
      inspectBtn.textContent = next ? "取消点选" : "点选批注";
    }
    if (!next) hideOverlay();
  }

  function onMouseOver(e) {
    if (!inspecting) return;
    var target = e.target;
    if (isChrome(target)) { hideOverlay(); return; }
    var rect = target.getBoundingClientRect();
    var box = ensureOverlay();
    box.style.width = rect.width + "px";
    box.style.height = rect.height + "px";
    box.style.left = rect.left + window.scrollX + "px";
    box.style.top = rect.top + window.scrollY + "px";
    var loc = findNearestLoc(target);
    var firstClass = target.classList && target.classList[0] ? "." + target.classList[0] : "";
    label.innerText = target.tagName.toLowerCase() + firstClass + (loc ? " (" + loc + ")" : "");
    if (!box.parentElement) doc.body.appendChild(box);
  }

  function onClick(e) {
    if (!inspecting) return;
    var target = e.target;
    if (isChrome(target)) return;
    e.preventDefault();
    e.stopPropagation();
    var node = collect(target);
    setInspecting(false);
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ source: SOURCE, type: "selected", node: node }, "*");
      return;
    }
    if (BAR) {
      var note = window.prompt("输入对所选元素的修改意见（确认后自动复制完整定位上下文）：", "");
      if (note === null) return;
      var payload = [
        "[Nolo App 预览批注]",
        "App: " + BAR.appId + " (@" + BAR.deploymentId.slice(-6) + ")",
        "路径: " + window.location.pathname,
        node.noloLoc ? "源码位置: " + node.noloLoc : "选择器: " + node.cssPath,
        node.textSnippet ? "当前文本: " + JSON.stringify(node.textSnippet) : "",
        "修改要求: " + (note.trim() || "（请补充）")
      ].filter(Boolean).join("\\n");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(payload).then(function () {
          showToast("已复制定位与批注，可直接粘贴给 Agent 修改");
        }).catch(function () { showToast(payload); });
      } else {
        showToast(payload);
      }
    }
  }

  doc.addEventListener("mouseover", onMouseOver, true);
  doc.addEventListener("click", onClick, true);

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (!data || data.source !== SOURCE) return;
    if (data.type === "set-inspecting") setInspecting(Boolean(data.value));
  });

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ source: SOURCE, type: "ready" }, "*");
  }

  if (BAR && window.self === window.top) {
    function mountBar() {
      if (barRoot || !doc.body) return;
      barRoot = doc.createElement("div");
      barRoot.setAttribute("data-nolo-preview-bar", "1");
      barRoot.style.cssText = "position:fixed;bottom:16px;right:16px;z-index:2147483647;display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:999px;background:rgba(24,24,27,0.92);color:#f4f4f5;backdrop-filter:blur(10px);box-shadow:0 8px 28px rgba(0,0,0,0.32);font:12px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;border:1px solid rgba(255,255,255,0.14);";

      var badge = doc.createElement("span");
      badge.style.cssText = "padding:4px 8px;border-radius:999px;background:rgba(59,130,246,0.22);color:#93c5fd;font-family:ui-monospace,monospace;font-weight:600;";
      badge.textContent = "Preview @" + BAR.deploymentId.slice(-6) + (BAR.sourceCommit ? " · " + BAR.sourceCommit.slice(0, 7) : "");
      barRoot.appendChild(badge);

      inspectBtn = doc.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.textContent = "点选批注";
      inspectBtn.style.cssText = "border:0;border-radius:999px;padding:6px 10px;background:rgba(255,255,255,0.12);color:#fff;font-size:12px;font-weight:500;cursor:pointer;";
      inspectBtn.onclick = function () { setInspecting(!inspecting); };
      barRoot.appendChild(inspectBtn);

      if (BAR.canPromote) {
        var promoteBtn = doc.createElement("button");
        promoteBtn.type = "button";
        promoteBtn.textContent = "设为线上版";
        promoteBtn.style.cssText = "border:0;border-radius:999px;padding:6px 10px;background:#10b981;color:#052e16;font-size:12px;font-weight:600;cursor:pointer;";
        promoteBtn.onclick = function () {
          if (!window.confirm("确认将该预览版本（@" + BAR.deploymentId.slice(-6) + "）直接切换为正式线上版本？")) return;
          promoteBtn.disabled = true;
          promoteBtn.textContent = "切换中...";
          fetch("/api/app/deploy/promote", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ appId: BAR.appId, deploymentId: BAR.deploymentId })
          }).then(function (r) {
            if (!r.ok) throw new Error("HTTP " + r.status);
            showToast("已切换为正式线上版！");
            setTimeout(function () { window.location.href = BAR.exitHref; }, 600);
          }).catch(function (err) {
            promoteBtn.disabled = false;
            promoteBtn.textContent = "设为线上版";
            showToast("上线切换失败: " + (err && err.message ? err.message : "请重试"));
          });
        };
        barRoot.appendChild(promoteBtn);
      }

      var exitLink = doc.createElement("a");
      exitLink.href = BAR.exitHref;
      exitLink.textContent = "退出预览";
      exitLink.style.cssText = "color:#a1a1aa;text-decoration:none;padding:4px 6px;font-size:12px;";
      barRoot.appendChild(exitLink);

      doc.body.appendChild(barRoot);
    }
    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", mountBar);
    else mountBar();
  }
})();`;
}
