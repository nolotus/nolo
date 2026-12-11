import { hasFlag, readOption, type AppCommandDeps } from "./appCommandShared";

export async function runAppScreenshotCommand(
  args: string[],
  _deps?: AppCommandDeps,
): Promise<number> {
  const firstPositional = args.find((arg) => !arg.startsWith("-"));
  const appId = firstPositional || readOption(args, "--app");
  if (!appId) {
    process.stderr.write(
      "Usage: nolo app screenshot <appId> [--deployment <id>] [--path </route>] [--viewport desktop|tablet|mobile] [--full-page]\n",
    );
    return 1;
  }
  const mcpArgs: Record<string, unknown> = { appId };
  const deployment = readOption(args, "--deployment");
  const routePath = readOption(args, "--path");
  const viewport = readOption(args, "--viewport");
  if (deployment) mcpArgs.deploymentId = deployment;
  if (routePath) mcpArgs.path = routePath;
  if (viewport) mcpArgs.viewport = viewport;
  if (hasFlag(args, "--full-page")) mcpArgs.fullPage = true;
  process.stdout.write(
    `${JSON.stringify({ ok: true, tool: "capture_app_screenshot", args: mcpArgs }, null, 2)}\n`,
  );
  return 0;
}
