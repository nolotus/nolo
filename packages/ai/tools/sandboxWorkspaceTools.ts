// Minimal schema declarations for web-hosted sandbox storage/compute bridge tools.
// Actual execution runs exclusively on the server inside `developerServerTools.ts`
// against an authenticated, isolated web-hosted workspace lease.

export const materializeWorkspaceFileFunctionSchema = {
  name: "materializeWorkspaceFile",
  description: "Materialize an authorized Space/private file or persisted artifact into read-only sandbox input/.",
  parameters: {
    type: "object",
    properties: {
      fileId: { type: "string", description: "Target fileId or file-* dbKey (either fileId or logicalName)." },
      logicalName: { type: "string", description: "Persisted artifact logical name (either fileId or logicalName)." },
      spaceId: { type: "string", description: "Target Space ID (defaults to dialog Space)." },
      targetName: { type: "string", description: "Safe filename under input/." },
    },
  },
};

export const commitSandboxArtifactFunctionSchema = {
  name: "commitSandboxArtifact",
  description:
    "Verify and persist a file from sandbox output/ to Space or user artifact storage. Requires executionId from the succeeding execShell that created/modified outputPath (unchanged since).",
  parameters: {
    type: "object",
    properties: {
      outputPath: { type: "string", description: "Path under output/ (e.g. output/report.json or report.json)." },
      executionId: { type: "string", description: "Succeeding execShell executionId that produced outputPath." },
      logicalName: { type: "string", description: "Persisted logical name (defaults to basename)." },
      mimeType: { type: "string", description: "MIME type (inferred if omitted)." },
      spaceId: { type: "string", description: "Target Space ID (defaults to dialog Space or user)." },
      principalKind: { type: "string", enum: ["space", "user"], description: "Owner scope override." },
      expectedVersion: { type: "integer", description: "Optimistic concurrency version." },
      idempotencyKey: { type: "string", description: "Idempotency key for retries." },
    },
    required: ["outputPath", "executionId"],
  },
};

export const materializeSkillAssetsFunctionSchema = {
  name: "materializeSkillAssets",
  description:
    "Idempotently copy an allowlisted builtin executable skill or authorized bound-Space Skill Doc into sandbox work/skills/<skill>/.",
  parameters: {
    type: "object",
    properties: {
      skill: { type: "string", description: "Builtin skill name (e.g. cad-analysis) or bound-Space skill slug." },
    },
    required: ["skill"],
  },
};

export async function materializeWorkspaceFileClientStub() {
  return {
    rawData: {
      ok: false,
      error: "server_only_tool",
      message: "materializeWorkspaceFile must run inside a server web-hosted sandbox run.",
    },
    displayData: "materializeWorkspaceFile 仅在服务端隔离 Sandbox 运行中可用。",
  };
}

export async function materializeSkillAssetsClientStub() {
  return {
    rawData: {
      ok: false,
      error: "server_only_tool",
      message: "materializeSkillAssets must run inside a server web-hosted sandbox run.",
    },
    displayData: "materializeSkillAssets 仅在服务端隔离 Sandbox 运行中可用。",
  };
}

export async function commitSandboxArtifactClientStub() {
  return {
    rawData: {
      ok: false,
      error: "server_only_tool",
      message: "commitSandboxArtifact must run inside a server web-hosted sandbox run.",
    },
    displayData: "commitSandboxArtifact 仅在服务端隔离 Sandbox 运行中可用。",
  };
}
