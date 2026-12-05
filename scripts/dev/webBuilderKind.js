// scripts/dev/webBuilderKind.js
// Web 打包引擎选择（NOLO_WEB_BUILDER）。
//
// 当前仅支持原生 Bun.build（esbuild 已移除）：
// - `NOLO_WEB_BUILDER` 未设置/空串/显式 "bun" 走 Bun 打包；
// - 其它值（包括已移除的 "esbuild"）显式报错；
// - `NOLO_WEB_SKIP_METAFILE=1` 与 `NOLO_WEB_SOURCEMAP=1` 在构建开始前显式失败。
import { isProduction } from "../../packages/app/utils/env.ts";

export const DEFAULT_WEB_BUILDER = "bun";
export const SUPPORTED_WEB_BUILDERS = Object.freeze(["bun"]);

/** 不支持组合专用错误：调用方据此区分「配置错」与「构建失败」。 */
export class WebBuilderUnsupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = "WebBuilderUnsupportedError";
  }
}

/**
 * 解析本次构建使用的打包引擎。
 * @param {{ env?: Record<string, string | undefined>, production?: boolean }} [options]
 * @returns {"bun"}
 */
export const resolveWebBuilderKind = ({
  env = process.env,
  production = isProduction,
} = {}) => {
  const raw = (env.NOLO_WEB_BUILDER ?? "").trim().toLowerCase();
  if (raw !== "" && raw !== "bun") {
    throw new WebBuilderUnsupportedError(
      `未知的 NOLO_WEB_BUILDER: "${env.NOLO_WEB_BUILDER}"（可选：${SUPPORTED_WEB_BUILDERS.join(" / ")}）`
    );
  }

  const blockers = [];
  if (production && (env.NOLO_WEB_SKIP_METAFILE ?? "").trim() === "1") {
    blockers.push("bun 构建依赖 metafile 定位 entry JS/CSS 并校验产物，不能设 NOLO_WEB_SKIP_METAFILE=1");
  }
  if ((env.NOLO_WEB_SOURCEMAP ?? "").trim() === "1") {
    blockers.push("bun 构建不产出 sourcemap，不支持 NOLO_WEB_SOURCEMAP=1");
  }
  if (blockers.length > 0) {
    throw new WebBuilderUnsupportedError(
      `NOLO_WEB_BUILDER=bun 不支持的构建组合：\n- ${blockers.join("\n- ")}`
    );
  }
  return "bun";
};
