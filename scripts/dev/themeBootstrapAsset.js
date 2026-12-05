import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getThemeBootstrapUrl, themeBootstrapFile, themeBootstrapSource } from "../../packages/app/theme/themeBootstrap";

const VIRTUAL_THEME_BOOTSTRAP_ENTRY = "/theme-bootstrap.js";

export async function minifyThemeBootstrap(source = themeBootstrapSource) {
  const build = await Bun.build({
    entrypoints: [VIRTUAL_THEME_BOOTSTRAP_ENTRY],
    files: { [VIRTUAL_THEME_BOOTSTRAP_ENTRY]: source },
    minify: true,
    target: "browser",
  });
  if (!build.success || !build.outputs[0]) {
    const logs = (build.logs ?? []).map((entry) => entry?.message ?? String(entry)).join("\n");
    throw new Error(`[themeBootstrapAsset] Bun.build failed: ${logs || "no output"}`);
  }
  return await build.outputs[0].text();
}

/** Publish before the manifest: fail the build if the exact asset is not on disk. */
export async function writeThemeBootstrapAsset(outdir, publicPath) {
  const code = await minifyThemeBootstrap(themeBootstrapSource);
  const path = join(outdir, themeBootstrapFile);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, code);
  if (await readFile(path, "utf8") !== code) {
    throw new Error(`Theme bootstrap publication mismatch: ${path}`);
  }
  return { path, bytes: Buffer.byteLength(code), url: getThemeBootstrapUrl(publicPath) };
}
