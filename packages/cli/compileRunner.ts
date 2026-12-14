/**
 * Standalone Bun.build compile runner for the compiled CLI binary.
 *
 * This script is invoked as a separate bun process (via spawnSync) to
 * avoid module-resolution flakiness when Bun.build is called from within
 * `bun test`. Running in a fresh process gives Bun.build the same module
 * resolution environment as `bun build --compile` CLI.
 *
 * Args (passed via env NOLO_COMPILE_* to avoid CLI arg parsing issues):
 *   NOLO_COMPILE_ENTRY      - source entry path (index.ts)
 *   NOLO_COMPILE_OUTFILE    - output binary path
 *   NOLO_COMPILE_TARGET     - optional target (e.g. "bun-linux-x64")
 *   NOLO_COMPILE_EXTERNAL   - JSON array of external specifiers
 *   NOLO_COMPILE_LEVEL_SHIM - optional absolute path to levelLazyShim.mjs
 *   NOLO_COMPILE_TSCONFIG   - absolute path to tsconfig.json
 */

async function main() {
  const entry = process.env.NOLO_COMPILE_ENTRY;
  const outfile = process.env.NOLO_COMPILE_OUTFILE;
  const target = process.env.NOLO_COMPILE_TARGET;
  const externalJson = process.env.NOLO_COMPILE_EXTERNAL;
  const levelShimPath = process.env.NOLO_COMPILE_LEVEL_SHIM;
  const tsconfig = process.env.NOLO_COMPILE_TSCONFIG;

  const mode = process.env.NOLO_COMPILE_MODE ?? "compile";
  const outdir = process.env.NOLO_COMPILE_OUTDIR;

  if (!entry || (mode === "bun-js" ? !outdir : !outfile)) {
    console.error("Missing required NOLO_COMPILE_* env vars");
    process.exit(1);
  }

  const external = externalJson ? JSON.parse(externalJson) : [];

  const plugins: Bun.BunPlugin[] = levelShimPath
    ? [
        {
          name: "cli-compile-shims",
          setup(build) {
            build.onResolve({ filter: /^level$/ }, () => ({
              path: levelShimPath,
            }));
          },
        },
      ]
    : [];

  const result =
    mode === "bun-js"
      ? await Bun.build({
          entrypoints: [entry],
          tsconfig,
          outdir: outdir!,
          target: "bun",
          minify: true,
          splitting: false,
          external,
          plugins,
        })
      : await Bun.build({
          entrypoints: [entry],
          tsconfig,
          compile: target
            ? { target: target as Bun.Build.CompileTarget, outfile: outfile! }
            : { outfile: outfile! },
          external,
          plugins,
        });

  if (!result.success) {
    for (const log of result.logs) {
      // 输出完整 BuildMessage（含 position 文件/行/列），便于定位编译失败
      console.error(log);
    }
    process.exit(1);
  }
}

await main();