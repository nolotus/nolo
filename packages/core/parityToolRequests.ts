/**
 * Single source of truth mapping the 22 parity tool calls (App / Automation / Table / Memory)
 * to authenticated Nolo HTTP requests. Shared by Web (`packages/ai/tools/parityTools.ts`)
 * and Server Agent Run (`packages/server/handlers/agentRun/parityServerTools.ts`) so
 * URL paths, query parameters, and request envelopes never drift.
 */

export const PARITY_TOOL_NAMES = [
  "appCreate",
  "appFileDelete",
  "appDeployStatus",
  "appDeployList",
  "appDeployPromote",
  "appMetadataUpdate",
  "appVisibilityConfigure",
  "appShareLinks",
  "appBindingsList",
  "appResourceBind",
  "appResourceUnbind",
  "appMigrate",
  "listAgentAutomations",
  "getAgentAutomation",
  "preflightAgentAutomation",
  "runAgentAutomationNow",
  "listAgentAutomationRuns",
  "tableList",
  "tableGetSchema",
  "tableUpsertRows",
  "listMemories",
  "exportMemories",
  "importMemories",
] as const;

export type ParityToolName = (typeof PARITY_TOOL_NAMES)[number];

export type ParityHttpStep = {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
};

const enc = (value: unknown): string => encodeURIComponent(String(value ?? "").trim());

const toQueryString = (entries: Record<string, unknown>): string => {
  const params = new URLSearchParams();
  for (const [k, val] of Object.entries(entries)) {
    if (val !== undefined && val !== null && val !== "") params.set(k, String(val));
  }
  return params.size ? `?${params.toString()}` : "";
};

export function buildParityToolSteps(
  toolName: ParityToolName,
  args: Record<string, any>,
  ctx: { userId?: string } = {},
): ParityHttpStep[] {
  switch (toolName) {
    case "appCreate":
      return [{ method: "POST", path: "/api/apps/create", body: args }];

    case "appFileDelete":
      return [
        {
          method: "POST",
          path: `/api/apps/${enc(args.appId)}/source`,
          body: {
            expectedCommit: args.expectedCommit,
            operations: (Array.isArray(args.paths) ? args.paths : []).map((path: string) => ({ op: "delete", path })),
            message: args.message ?? `Delete ${(args.paths ?? []).join(", ")}`,
            idempotencyKey: args.idempotencyKey,
          },
        },
      ];

    case "appDeployStatus":
      return [{ method: "POST", path: "/api/app/deploy/status", body: { ...args, jobId: args.jobId ?? args.deploymentId } }];

    case "appDeployList":
      return [{ method: "POST", path: "/api/app/deploy/list", body: { appId: args.appId, ...(args.limit !== undefined ? { limit: args.limit } : {}) } }];

    case "appDeployPromote":
      return [{
        method: "POST",
        path: "/api/app/deploy/promote",
        body: {
          appId: args.appId,
          deploymentId: args.deploymentId,
        },
      }];

    case "appMetadataUpdate": {
      const { appId, ...body } = args;
      return [{ method: "PATCH", path: `/api/apps/${enc(appId)}/metadata`, body }];
    }

    case "appVisibilityConfigure": {
      const { appId, access, listedIn, status, sourceAccess } = args;
      const steps: ParityHttpStep[] = [];
      if (access !== undefined || listedIn !== undefined || status !== undefined || sourceAccess !== undefined) {
        steps.push({
          method: "PATCH",
          path: `/api/apps/${enc(appId)}/visibility`,
          body: {
            ...(access !== undefined ? { access } : {}),
            ...(listedIn !== undefined ? { listedIn } : {}),
            ...(status !== undefined ? { appStatus: status } : {}),
            ...(sourceAccess !== undefined ? { sourceAccess } : {}),
          },
        });
      }
      steps.push({ method: "GET", path: `/api/apps/${enc(appId)}/publish-check` });
      return steps;
    }

    case "appShareLinks": {
      const { appId, action, label, passcode, expiresInHours, passId } = args;
      if (action === "list") {
        return [{ method: "GET", path: `/api/apps/${enc(appId)}/share-links` }];
      }
      if (action === "create") {
        return [{
          method: "POST",
          path: `/api/apps/${enc(appId)}/share-links`,
          body: {
            ...(label !== undefined ? { label } : {}),
            ...(passcode !== undefined ? { passcode } : {}),
            ...(expiresInHours !== undefined ? { expiresInHours } : {}),
          },
        }];
      }
      if (!passId || typeof passId !== "string" || !passId.trim()) {
        throw new Error("passId is required when action is 'revoke'");
      }
      return [{ method: "DELETE", path: `/api/apps/${enc(appId)}/share-links/${enc(passId.trim())}` }];
    }

    case "appBindingsList":
      return [{ method: "GET", path: `/api/apps/${enc(args.appId)}/bindings${toQueryString({ revision: args.revisionScope })}` }];

    case "appResourceBind": {
      const targetRef: Record<string, unknown> = { kind: args.targetKind, id: args.targetId };
      if (args.targetTableId) targetRef.tableId = args.targetTableId;
      if (args.targetSpaceId) targetRef.spaceId = args.targetSpaceId;
      if (args.targetAuthorityServer) targetRef.authorityServer = args.targetAuthorityServer;
      return [
        {
          method: "PUT",
          path: `/api/apps/${enc(args.appId)}/bindings/${enc(args.alias)}`,
          body: {
            targetRef,
            ...(Array.isArray(args.grantedOperations) && args.grantedOperations.length > 0 ? { grantedOperations: args.grantedOperations } : {}),
            ...(args.revisionScope ? { revisionScope: args.revisionScope } : {}),
            ...(typeof args.allowAppUsersRead === "boolean" ? { allowAppUsersRead: args.allowAppUsersRead } : {}),
          },
        },
      ];
    }

    case "appResourceUnbind":
      return [{ method: "DELETE", path: `/api/apps/${enc(args.appId)}/bindings/${enc(args.alias)}` }];

    case "appMigrate":
      return [{ method: "POST", path: "/api/app/migrate", body: args }];

    case "listAgentAutomations":
      return [{ method: "GET", path: `/api/automations${toQueryString(args ?? {})}` }];

    case "getAgentAutomation":
      return [{ method: "GET", path: `/api/automations/${enc(args.automationId)}` }];

    case "preflightAgentAutomation":
      return [{ method: "POST", path: `/api/automations/${enc(args.automationId)}/preflight`, body: {} }];

    case "runAgentAutomationNow": {
      const { automationId, ...body } = args;
      return [{ method: "POST", path: `/api/automations/${enc(automationId)}/run-now`, body }];
    }

    case "listAgentAutomationRuns":
      return [{ method: "GET", path: `/api/automations/${enc(args.automationId)}/runs${toQueryString({ limit: args.limit, offset: args.offset })}` }];

    case "tableList": {
      const userId = ctx.userId?.trim();
      if (!userId) throw new Error("无法获取当前用户 ID。");
      const parsedLimit = Number(args?.limit ?? 50);
      const limit = Number.isFinite(parsedLimit)
        ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 200)
        : 50;
      return [
        {
          method: "POST",
          path: `/api/v1/db/query/${enc(userId)}?limit=${limit}`,
          body: { type: "table", ...(args?.spaceId ? { spaceId: args.spaceId } : {}) },
        },
      ];
    }

    case "tableGetSchema":
      return [
        {
          method: "POST",
          path: "/api/table/query-rows",
          body: { envelope: "table-read-v1", tableRef: args.tableId, schemaOnly: true },
        },
      ];

    case "tableUpsertRows":
      return [{ method: "POST", path: "/api/table/upsert-rows", body: args }];

    case "listMemories":
      return [{ method: "POST", path: "/api/memory/list", body: args ?? {} }];

    case "exportMemories":
      return [{ method: "POST", path: "/api/memory/export", body: args ?? {} }];

    case "importMemories":
      return [{ method: "POST", path: "/api/memory/import", body: args }];
  }
}
