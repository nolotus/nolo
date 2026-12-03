// scripts/dev/webBuilderKind.js
// 生产 web 打包引擎选择（NOLO_WEB_BUILDER）。
//
// 默认必须是 esbuild：`NOLO_WEB_BUILDER` 未设置/空串/显式 "esbuild" 都走既有链路，
// 行为与引入本开关之前完全一致。
//
// bun 只在「生产模式 cloud web 构建」这一格开放（phase 1）。其它组合一律在
// 构建开始前（发布任何产物之前）显式失败，而不是构建到一半报错或悄悄落回 esbuild：
//   - dev/watch（timestamp === "dev"）：dev 由 esDev/esbuild watch 负责，不在本开关范围；
//   - desktop edition（NOLO_WEB_EDITION=desktop）：桌面打包契约（fail-closed 校验 +
//     固定产物面）仍由 esbuild 负责，不扩桌面构建面；
//   - NOLO_WEB_SKIP_METAFILE=1：Bun 路径靠 metafile 定位 entry JS/CSS 并校验产物，
//     没有 metafile 就无法证明发布的是真实字节；
//   - NOLO_WEB_SOURCEMAP=1：Bun 路径不产出 sourcemap，不能假装支持。
import { isProduction } from "../../packages/app/utils/env.ts";

export const DEFAULT_WEB_BUILDER = "esbuild";
export const SUPPORTED_WEB_BUILDERS = Object.freeze(["esbuild", "bun"]);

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
 * @returns {"esbuild" | "bun"}
 */
export const resolveWebBuilderKind = ({
  env = process.env,
  production = isProduction,
} = {}) => {
  const raw = (env.NOLO_WEB_BUILDER ?? "").trim().toLowerCase();
  if (raw === "" || raw === "esbuild") return "esbuild";
  if (raw !== "bun") {
    throw new WebBuilderUnsupportedError(
      `未知的 NOLO_WEB_BUILDER: "${env.NOLO_WEB_BUILDER}"（可选：${SUPPORTED_WEB_BUILDERS.join(" / ")}）`
    );
  }

  const blockers = [];
  if (!production) {
    blockers.push("dev/watch 构建仍由 esbuild 负责（NOLO_WEB_BUILDER=bun 仅支持 NODE_ENV=production）");
  }
  if ((env.NOLO_WEB_EDITION ?? "").trim() === "desktop") {
    blockers.push("desktop edition 打包仍走 esbuild（NOLO_WEB_EDITION=desktop 不支持 bun）");
  }
  if ((env.NOLO_WEB_SKIP_METAFILE ?? "").trim() === "1") {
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
