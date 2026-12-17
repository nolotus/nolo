import { parseArgs } from "node:util";
import { hasFlag, hasHelpArg, readOption, type AppCommandDeps } from "./appCommandShared";

const USAGE =
  "Usage: nolo app screenshot <appId> [--deployment <id>] [--path </route>] [--viewport desktop|tablet|mobile] [--full-page]\n";
const VALID_VIEWPORTS = new Set(["desktop", "tablet", "mobile"]);

function readFirstPositional(args: string[]): string | undefined {
  const { positionals } = parseArgs({
    args,
    strict: false,
    allowPositionals: true,
    options: {
      app: { type: "string" },
      deployment: { type: "string" },
      path: { type: "string" },
      viewport: { type: "string" },
      "full-page": { type: "boolean" },
    },
  });
  return positionals.find((value) => value.trim().length > 0)?.trim();
}

export async function runAppScreenshotCommand(
  args: string[],
  _deps?: AppCommandDeps,
): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(USAGE);
    return 0;
  }
  const appId = readOption(args, "--app")?.trim() || readFirstPositional(args);
  if (!appId) {
    process.stderr.write(USAGE);
    return 1;
  }
  const viewport = readOption(args, "--viewport")?.trim();
  if (viewport && !VALID_VIEWPORTS.has(viewport)) {
    process.stderr.write(`Invalid --viewport "${viewport}". Expected desktop, tablet, or mobile.\n`);
    return 1;
  }
  const mcpArgs: Record<string, unknown> = { appId };
  const deployment = readOption(args, "--deployment")?.trim();
  const routePath = readOption(args, "--path")?.trim();
  if (deployment) mcpArgs.deploymentId = deployment;
  if (routePath) mcpArgs.path = routePath;
  if (viewport) mcpArgs.viewport = viewport;
  if (hasFlag(args, "--full-page")) mcpArgs.fullPage = true;
  process.stdout.write(
    `${JSON.stringify({ ok: true, tool: "capture_app_screenshot", args: mcpArgs }, null, 2)}\n`,
  );
  return 0;
}
