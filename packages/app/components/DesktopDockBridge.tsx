import type React from "react";
import { useDesktopDockBridge } from "app/hooks/useDesktopDockBridge";

/**
 * Dock 桥接的懒加载挂载点：只有桌面壳才挂，web 侧不进入首屏静态闭包且零副作用。
 * 组件本身不渲染任何内容。
 */
const DesktopDockBridge: React.FC = () => {
  useDesktopDockBridge();
  return null;
};

export default DesktopDockBridge;
