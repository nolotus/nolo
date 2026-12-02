import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { setInspecting, setSelectedNode } from "./appInspectorStore";
import { installInspector } from "./installInspector";
import {
  isInspectorToHostMessage,
  NOLO_INSPECTOR_MESSAGE_SOURCE,
  type HostToInspectorMessage,
} from "./inspectorProtocol";

export interface UseIframeInspectorBridgeOptions {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  targetId: string | null | undefined;
  inspecting: boolean;
  /** Optional expected origin when strictly known; allows `"null"` for CSP-sandboxed frames when source window matches. */
  expectedOrigin?: string | null;
}

/**
 * 统一宿主侧 iframe 点选批注桥接 Hook（由 AppDetailPage 与 LocalPreviewPanel 共用）：
 * 1. 优先走 `postMessage`（支持 CSP 沙箱 `Origin: null` 隔离的托管 App 与跨端口本地预览，靠 `event.source === contentWindow` 精确鉴源）。
 * 2. 若子页面未注入桥接脚本但与宿主同源（如单测或纯静态同源页），自动回退到直接挂载 `installInspector(contentDocument)`。
 */
export function useIframeInspectorBridge({
  iframeRef,
  targetId,
  inspecting,
  expectedOrigin,
}: UseIframeInspectorBridgeOptions) {
  const [bridgeReady, setBridgeReady] = useState(false);
  const [canInspect, setCanInspect] = useState(true);
  const unmountDirectRef = useRef<(() => void) | null>(null);

  const clearDirectInspector = useCallback(() => {
    if (unmountDirectRef.current) {
      unmountDirectRef.current();
      unmountDirectRef.current = null;
    }
  }, []);

  const postInspectState = useCallback(
    (value: boolean): boolean => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return false;
      const msg: HostToInspectorMessage = {
        source: NOLO_INSPECTOR_MESSAGE_SOURCE,
        type: "set-inspecting",
        value,
      };
      // `set-inspecting` 不含任何敏感凭据，且接收窗口已由 `iframeRef.current.contentWindow` 精确锁定；
      // 使用 `"*"` 才能兼容 CSP `sandbox` 无 `allow-same-origin` 时的不透明 `null` 源。
      win.postMessage(msg, "*");
      return true;
    },
    [iframeRef],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      if (expectedOrigin && event.origin !== "null" && event.origin !== expectedOrigin) {
        return;
      }
      if (!isInspectorToHostMessage(event.data)) return;

      if (event.data.type === "ready") {
        setBridgeReady(true);
        setCanInspect(true);
        postInspectState(inspecting);
        return;
      }

      if (event.data.type === "selected" && targetId) {
        setSelectedNode({ appKey: targetId, node: event.data.node });
        setInspecting(false);
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [expectedOrigin, iframeRef, inspecting, postInspectState, targetId]);

  const syncInspector = useCallback(() => {
    if (!inspecting || !targetId) {
      clearDirectInspector();
      postInspectState(false);
      return;
    }

    if (bridgeReady) {
      clearDirectInspector();
      postInspectState(true);
      return;
    }

    // 同源无注入兜底（如静态 HTML 成品或组件测试）；跨域/CSP 沙箱则发 postMessage 等待桥接脚本响应。
    try {
      const doc = iframeRef.current?.contentDocument;
      if (doc?.body) {
        clearDirectInspector();
        setCanInspect(true);
        unmountDirectRef.current = installInspector(doc, (node) => {
          setSelectedNode({ appKey: targetId, node });
          setInspecting(false);
          clearDirectInspector();
        });
        return;
      }
    } catch {
      // Opaque CSP sandbox origin throws SecurityError on contentDocument access — use postMessage below.
    }

    const posted = postInspectState(true);
    setCanInspect(posted);
  }, [bridgeReady, clearDirectInspector, iframeRef, inspecting, postInspectState, targetId]);

  useEffect(() => {
    syncInspector();
  }, [syncInspector]);

  useEffect(() => {
    return () => {
      clearDirectInspector();
      setInspecting(false);
    };
  }, [clearDirectInspector]);

  const handleFrameLoad = useCallback(() => {
    setBridgeReady(false);
    syncInspector();
  }, [syncInspector]);

  return { canInspect, bridgeReady, handleFrameLoad };
}
