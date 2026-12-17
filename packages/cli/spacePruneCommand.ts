import { isRecord } from "core/isRecord";
import { createSpaceKey } from "create/space/spaceKeys";
import {
  buildPruneDanglingPatch,
  buildSpaceDanglingRefReport,
  classifySpaceContentTarget,
  formatSpaceDanglingRefReport,
  type SpaceContentRefProbeResult,
} from "create/space/danglingRefs";
import { isTombstoneRecord } from "database/tombstones";
import { readOption, resolveAuthToken, resolveServerUrl } from "./cliEnvHelpers";
import { hasCliFlag } from "./cliParseArgs";
import { normalizeSpaceIdInput } from "./cliSpaceHelpers";

export interface SpacePruneCommandDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  output?: { write(chunk: string): unknown };
}

function printPruneUsage(output: { write(chunk: string): unknown }) {
  output.write(`Usage:
  nolo space prune --space <spaceId> [--apply] [--json]

Options:
  --space <spaceId>   Target space ID to inspect (with or without space- prefix).
  --apply             Remove confirmed dangling (missing/tombstoned) references from space.contents.
                      Without --apply, runs in safe dry-run mode.
  --json              Emit machine-readable JSON output.
`);
}

export async function runSpacePruneCommand(
  args: string[],
  deps: SpacePruneCommandDeps = {},
): Promise<number> {
  const output = deps.output ?? process.stdout;
  if (hasCliFlag(args, "--help") || hasCliFlag(args, "-h")) {
    printPruneUsage(output);
    return 0;
  }

  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const serverUrl = resolveServerUrl(args, env).replace(/\/+$/, "");
  const authToken = resolveAuthToken(args, env);
  if (!authToken) {
    throw new Error("space prune requires an auth token. Pass --token or set AUTH_TOKEN.");
  }

  const spaceIdRaw = readOption(args, "--space") ?? readOption(args, "--space-id");
  if (!spaceIdRaw?.trim()) {
    throw new Error("space prune requires --space <spaceId>.");
  }
  const spaceId = normalizeSpaceIdInput(spaceIdRaw);
  if (!spaceId) {
    throw new Error(`Invalid --space: ${spaceIdRaw}`);
  }

  const apply = hasCliFlag(args, "--apply") || hasCliFlag(args, "--fix");
  const jsonOutput = hasCliFlag(args, "--json");
  const headers = { Authorization: `Bearer ${authToken}` };

  const spaceKey = createSpaceKey.space(spaceId);
  const spaceRes = await fetchImpl(
    `${serverUrl}/api/v1/db/read/${encodeURIComponent(spaceKey)}`,
    { headers },
  );
  if (spaceRes.status === 404) {
    throw new Error(`Space not found: ${spaceId}`);
  }
  if (!spaceRes.ok) {
    throw new Error(`Failed to read space ${spaceId}: HTTP ${spaceRes.status}`);
  }
  let spaceRecord: Record<string, unknown> | null;
  try {
    const parsedSpace = await spaceRes.json();
    spaceRecord = isRecord(parsedSpace) ? parsedSpace : null;
  } catch {
    throw new Error(`Failed to parse space ${spaceId} response as JSON.`);
  }
  if (!spaceRecord || isTombstoneRecord(spaceRecord)) {
    throw new Error(`Space is deleted or unavailable: ${spaceId}`);
  }

  const probeTarget = async (contentKey: string): Promise<SpaceContentRefProbeResult> => {
    const res = await fetchImpl(
      `${serverUrl}/api/v1/db/read/${encodeURIComponent(contentKey)}`,
      { headers },
    );
    if (res.status === 404) {
      return { status: "missing" };
    }
    if (!res.ok) {
      return { status: "unreadable" };
    }
    let parsed: unknown;
    try {
      parsed = await res.json();
    } catch {
      // Fail closed: malformed/truncated 200 response must not be classified as missing.
      return { status: "unreadable" };
    }
    if (!isRecord(parsed)) {
      return { status: "unreadable" };
    }
    return { status: classifySpaceContentTarget(parsed), record: parsed };
  };

  const spaceName =
    Object.hasOwn(spaceRecord, "name") && typeof spaceRecord.name === "string"
      ? spaceRecord.name
      : spaceId;
  const spaceContents =
    Object.hasOwn(spaceRecord, "contents") && isRecord(spaceRecord.contents)
      ? spaceRecord.contents
      : {};

  const report = await buildSpaceDanglingRefReport({
    spaceId,
    spaceName,
    contents: spaceContents,
    probeTarget,
  });

  let prunedCount = 0;
  if (apply && report.dangling.length > 0) {
    const contentsPatch = buildPruneDanglingPatch(report.dangling);
    const patchRes = await fetchImpl(
      `${serverUrl}/api/v1/db/patch/${encodeURIComponent(spaceKey)}`,
      {
        method: "PATCH",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: contentsPatch,
          updatedAt: Date.now(),
        }),
      },
    );
    if (!patchRes.ok) {
      const detail = await patchRes.text().catch(() => "");
      throw new Error(`Failed to prune space ${spaceId}: HTTP ${patchRes.status} ${detail}`.trim());
    }
    prunedCount = Object.keys(contentsPatch).length;
  }

  if (jsonOutput) {
    output.write(
      `${JSON.stringify({ ...report, applied: apply, prunedCount }, null, 2)}\n`,
    );
    return 0;
  }

  output.write(
    `${formatSpaceDanglingRefReport(report, { applied: apply, prunedCount })}\n`,
  );
  return 0;
}
