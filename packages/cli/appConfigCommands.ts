import * as v from "valibot";
import {
  buildCliClientVersionHeaders,
  CliApiError,
  cliApiRequest,
  encodeAppPathSegment as enc,
  extractApiErrorInfo,
  formatFields,
  hasFlag,
  hasHelpArg,
  nonEmptyTrimmedString as nonEmpty,
  outputResult,
  printCliError,
  resolveCliContext,
  type AppCommandDeps,
} from "./appCommandShared";
import { parseCliInput } from "./cliParseArgs";

export async function runAppMetadataCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo app metadata --app <appId> [--name <name>] [--space <spaceId|null>] [--json]\n");
    return 0;
  }
  try {
    const { appId, ...body } = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        name: v.optional(nonEmpty),
        spaceId: v.optional(v.nullable(nonEmpty)),
      }),
      {
        appId: { flag: "--app", type: "string" },
        name: { flag: "--name", type: "string" },
        spaceId: { flag: "--space", type: "nullableString" },
      },
    );
    if (body.name === undefined && body.spaceId === undefined) throw new Error("Provide --name and/or --space");
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/metadata`, method: "PATCH", body });
    outputResult(data, hasFlag(args, "--json"), () => {
      const app = (data.app as Record<string, unknown>) ?? data;
      process.stdout.write(`${formatFields([["appId", appId], ["name", app.name ?? body.name], ["spaceId", app.spaceId ?? body.spaceId]])}\n`);
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppVisibilityCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      "Usage: nolo app visibility --app <appId> [--access device|private|space|link|public] [--listed-in none|space|explore] [--status draft|running|broken|archived] [--source-access private|public] [--json]\n",
    );
    return 0;
  }
  try {
    const { appId, access, listedIn, appStatus, sourceAccess } = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        access: v.optional(v.picklist(["device", "private", "space", "link", "public"])),
        listedIn: v.optional(v.picklist(["none", "space", "explore"])),
        appStatus: v.optional(v.picklist(["draft", "running", "broken", "archived"])),
        sourceAccess: v.optional(v.picklist(["private", "public"])),
      }),
      {
        appId: { flag: "--app", type: "string" },
        access: { flag: "--access", type: "string" },
        listedIn: { flag: "--listed-in", type: "string" },
        appStatus: { flag: "--status", type: "string" },
        sourceAccess: { flag: "--source-access", type: "string" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    // Set only when the legacy /api/app/share fallback actually ran. Gates
    // the publish-check fallback below so a managed PATCH success followed
    // by an unrelated publish-check 404 never fabricates a legacy report.
    let usedLegacyFallback = false;
    if (access !== undefined || listedIn !== undefined || appStatus !== undefined || sourceAccess !== undefined) {
      try {
        await cliApiRequest({
          serverUrl,
          authToken,
          path: `/api/apps/${enc(appId)}/visibility`,
          method: "PATCH",
          body: {
            ...(access !== undefined ? { access } : {}),
            ...(listedIn !== undefined ? { listedIn } : {}),
            ...(appStatus !== undefined ? { appStatus } : {}),
            ...(sourceAccess !== undefined ? { sourceAccess } : {}),
          },
        });
      } catch (err) {
        // Legacy worker apps have no managed record, so the visibility PATCH
        // 404s for them. Fall back to the legacy share endpoint, which maps
        // the requested access onto the legacy visibility enum.
        if (!(err instanceof CliApiError) || err.status !== 404) throw err;
        if (appStatus !== undefined) {
          throw new Error("Legacy apps do not support --status; drop the flag or migrate the app to Managed Git.");
        }
        if (listedIn !== undefined) {
          throw new Error("Legacy apps do not support --listed-in; drop the flag or migrate the app to Managed Git.");
        }
        if (sourceAccess !== undefined) {
          throw new Error("Legacy apps do not support --source-access; drop the flag or migrate the app to Managed Git.");
        }
        if (access === undefined) {
          // No --access given: must not guess a visibility. (Defensive; the
          // checks above already reject listedIn/status-only invocations.)
          throw new Error("Legacy apps require --access to change visibility; drop the other flags or migrate the app to Managed Git.");
        }
        const legacyVisibility =
          access === "public" ? "public" : access === "link" || access === "space" ? "unlisted" : "private";
        await cliApiRequest({
          serverUrl,
          authToken,
          path: "/api/app/share",
          body: { appId, visibility: legacyVisibility },
        });
        usedLegacyFallback = true;
      }
    }
    let data: Record<string, unknown>;
    if (access === undefined && listedIn === undefined && appStatus === undefined && sourceAccess === undefined) {
      // Read-only query: the visibility GET covers both managed and legacy
      // apps (legacy returns { legacy: true, ... } server-side). On a 404
      // (genuinely unknown app), fall through to publish-check so the
      // original managed error still surfaces.
      try {
        data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/visibility`, method: "GET" });
      } catch (err) {
        if (!(err instanceof CliApiError) || err.status !== 404) throw err;
        data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/publish-check`, method: "GET" });
      }
    } else {
      try {
        data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/publish-check`, method: "GET" });
      } catch (err) {
        if (!usedLegacyFallback || !(err instanceof CliApiError) || err.status !== 404) throw err;
        const legacy = await cliApiRequest({ serverUrl, authToken, path: "/api/app/get", body: { appId } });
        const vis = (legacy.visibility as string | undefined) ?? "private";
        data = {
          appId,
          ready: true,
          visibility: {
            access: vis === "public" ? "public" : vis === "unlisted" ? "link" : "private",
            listedIn: "none",
            status: "running",
            sourceAccess: "private",
          },
          summary: "Legacy app visibility updated via /api/app/share; publish-check is managed-only.",
          legacy: true,
        };
      }
    }
    outputResult(data, hasFlag(args, "--json"), () => {
      // The read-only visibility GET returns a flat shape
      // ({ access, listedIn, status, legacy? }), while publish-check nests
      // visibility under data.visibility. Support both so the default
      // (non--json) text output never degrades to "-".
      const vis = (data.visibility as Record<string, unknown>) ?? data;
      process.stdout.write(
        `${formatFields([
          ["appId", appId],
          ["access", vis.access],
          ["listedIn", vis.listedIn],
          ["status", vis.appStatus ?? vis.status],
          ["sourceAccess", vis.sourceAccess],
          ["ready", data.ready],
          ["summary", data.summary],
        ])}\n`,
      );
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppShareLinksCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      "Usage: nolo app share-links --app <appId> --action list|create|revoke [--label <text>] [--passcode <4-32 chars>] [--expires-in-hours <hours>] [--pass-id <passId>] [--json]\n",
    );
    return 0;
  }
  try {
    const { appId, action, label, passcode, expiresInHours, passId } = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        action: v.picklist(["list", "create", "revoke"]),
        label: v.optional(nonEmpty),
        passcode: v.optional(v.pipe(v.string(), v.trim(), v.minLength(4), v.maxLength(32))),
        expiresInHours: v.optional(v.pipe(v.number(), v.minValue(1), v.maxValue(8760))),
        passId: v.optional(nonEmpty),
      }),
      {
        appId: { flag: "--app", type: "string" },
        action: { flag: "--action", type: "string" },
        label: { flag: "--label", type: "string" },
        passcode: { flag: "--passcode", type: "string" },
        expiresInHours: { flag: "--expires-in-hours", type: "number" },
        passId: { flag: "--pass-id", type: "string" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    let data: Record<string, unknown>;
    try {
      if (action === "list") {
        data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/share-links`, method: "GET" });
      } else if (action === "create") {
        data = await cliApiRequest({
          serverUrl,
          authToken,
          path: `/api/apps/${enc(appId)}/share-links`,
          method: "POST",
          body: {
            ...(label !== undefined ? { label } : {}),
            ...(passcode !== undefined ? { passcode } : {}),
            ...(expiresInHours !== undefined ? { expiresInHours } : {}),
          },
        });
      } else {
        if (!passId) throw new Error("--pass-id is required when --action revoke");
        data = await cliApiRequest({
          serverUrl,
          authToken,
          path: `/api/apps/${enc(appId)}/share-links/${enc(passId)}`,
          method: "DELETE",
        });
      }
    } catch (err) {
      // Legacy worker apps have no managed record, so share-link CRUD 404s
      // for them. Never rewrite a missing share-link/pass 404 on a managed app
      // into a false "legacy worker app" message.
      if (
        !(err instanceof CliApiError) ||
        err.status !== 404 ||
        /share[\s_-]*(?:link|pass)/i.test(err.message)
      ) {
        throw err;
      }
      throw new Error(
        `App ${appId} is a legacy worker app without share-link support. ` +
          "Set its visibility with `nolo app visibility --app <id> --access public|link|private` " +
          "(link maps to legacy unlisted) instead of share-links.",
      );
    }
    outputResult(data, hasFlag(args, "--json"), () => {
      if (action === "create") {
        const pass = data.pass as Record<string, unknown> | undefined;
        process.stdout.write(
          `${formatFields([
            ["appId", appId],
            ...(pass?.passId ? ([["passId", pass.passId]] as Array<[string, unknown]>) : []),
            ["shareUrl", data.shareUrl],
          ])}\n`,
        );
      } else {
        process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      }
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppAssetPushCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      "Usage: nolo app assets push --app <appId> --file <localPath> [--path <routePath>] [--json]\n",
    );
    return 0;
  }
  try {
    const { appId, filePath, routePath } = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        filePath: nonEmpty,
        routePath: v.optional(nonEmpty),
      }),
      {
        appId: { flag: "--app", type: "string" },
        filePath: { flag: "--file", type: "string" },
        routePath: { flag: "--path", type: "string" },
      },
    );
    const { readFile } = await import("node:fs/promises");
    const { basename } = await import("node:path");
    const bytes = await readFile(filePath);
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const form = new FormData();
    const detectedType = Bun.file(filePath).type;
    form.set("file", new File([bytes], basename(filePath), detectedType ? { type: detectedType } : undefined));
    if (routePath) form.set("path", routePath);
    let res: Response;
    try {
      res = await fetch(`${serverUrl.replace(/\/+$/, "")}/api/apps/${enc(appId)}/assets`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authToken}`,
          ...buildCliClientVersionHeaders(),
        },
        body: form,
      });
    } catch (error) {
      throw new CliApiError((error as Error).message, "NETWORK_ERROR", 0);
    }
    const rawPayload: unknown = await res.json().catch(() => ({}));
    const data =
      rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
        ? (rawPayload as Record<string, unknown>)
        : {};
    if (!res.ok || !data.ok) {
      const { code, message } = extractApiErrorInfo(rawPayload, res.status, `Upload failed (${res.status})`);
      throw new CliApiError(message, code, res.status);
    }
    outputResult(data, hasFlag(args, "--json"), () => {
      process.stdout.write(
        `${formatFields([
          ["appId", appId],
          ["path", data.path],
          ["fileId", data.fileId],
          ["size", data.size],
          ["mimeType", data.mimeType],
        ])}\n`,
      );
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppBindingsCommand(
  action: "list" | "bind" | "unbind",
  args: string[],
  deps: AppCommandDeps,
): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      action === "list"
        ? "Usage: nolo app bindings list --app <appId> [--scope active|head] [--json]\n"
        : action === "bind"
          ? "Usage: nolo app bindings bind --app <appId> --alias <alias> --kind <kind> --target <targetId> [--ops <json-array>] [--scope active|head] [--allow-app-users-read] [--json]\n"
          : "Usage: nolo app bindings unbind --app <appId> --alias <alias> [--json]\n",
    );
    return 0;
  }
  try {
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const jsonFlag = hasFlag(args, "--json");
    if (action === "list") {
      const { appId, revision } = parseCliInput(
        args,
        v.object({ appId: nonEmpty, revision: v.optional(v.picklist(["active", "head"])) }),
        { appId: { flag: "--app", type: "string" }, revision: { flag: "--scope", type: "string" } },
      );
      const data = await cliApiRequest({
        serverUrl,
        authToken,
        path: `/api/apps/${enc(appId)}/bindings`,
        method: "GET",
        ...(revision ? { query: { revision } } : {}),
      });
      outputResult(data, jsonFlag, () => {
        const bindings = Array.isArray(data.bindings) ? (data.bindings as any[]) : [];
        process.stdout.write(`App ${appId} (manifest=${String(data.manifestStatus ?? "unknown")}, bindings=${bindings.length})\n`);
        for (const b of bindings) {
          const target = b.targetRef ? `${b.targetRef.kind}:${b.targetRef.id}` : "unbound";
          process.stdout.write(`  - ${b.alias} [${b.kind}] -> ${target} (${b.status})\n`);
        }
      });
      return 0;
    }

    if (action === "unbind") {
      const { appId, alias } = parseCliInput(args, v.object({ appId: nonEmpty, alias: nonEmpty }), {
        appId: { flag: "--app", type: "string" },
        alias: { flag: "--alias", type: "string" },
      });
      const data = await cliApiRequest({ serverUrl, authToken, path: `/api/apps/${enc(appId)}/bindings/${enc(alias)}`, method: "DELETE" });
      outputResult(data, jsonFlag, () => process.stdout.write(`Unbound ${alias} from app ${appId}\n`));
      return 0;
    }

    const input = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        alias: nonEmpty,
        targetKind: nonEmpty,
        targetId: nonEmpty,
        tableId: v.optional(nonEmpty),
        spaceId: v.optional(nonEmpty),
        authorityServer: v.optional(nonEmpty),
        grantedOperations: v.optional(v.array(nonEmpty)),
        revisionScope: v.optional(v.picklist(["active", "head"])),
        allowAppUsersRead: v.optional(v.boolean()),
      }),
      {
        appId: { flag: "--app", type: "string" },
        alias: { flag: "--alias", type: "string" },
        targetKind: { flag: "--kind", type: "string" },
        targetId: { flag: "--target", type: "string" },
        tableId: { flag: "--table-id", type: "string" },
        spaceId: { flag: "--space-id", type: "string" },
        authorityServer: { flag: "--authority-server", type: "string" },
        grantedOperations: { flag: "--ops", type: "json" },
        revisionScope: { flag: "--scope", type: "string" },
        allowAppUsersRead: { flag: "--allow-app-users-read", type: "boolean" },
      },
    );
    const targetRef: Record<string, unknown> = { kind: input.targetKind, id: input.targetId };
    if (input.tableId) targetRef.tableId = input.tableId;
    if (input.spaceId) targetRef.spaceId = input.spaceId;
    if (input.authorityServer) targetRef.authorityServer = input.authorityServer;
    const body: Record<string, unknown> = {
      targetRef,
      ...(input.grantedOperations ? { grantedOperations: input.grantedOperations } : {}),
      ...(input.revisionScope ? { revisionScope: input.revisionScope } : {}),
      ...(input.allowAppUsersRead ? { allowAppUsersRead: true } : {}),
    };
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: `/api/apps/${enc(input.appId)}/bindings/${enc(input.alias)}`,
      method: "PUT",
      body,
    });
    outputResult(data, jsonFlag, () => {
      process.stdout.write(`Bound ${input.targetKind}:${input.targetId} -> ${input.alias} on app ${input.appId}\n`);
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppDeployListCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo app deploy list --app <appId> [--limit <n>] [--json]\n");
    return 0;
  }
  try {
    const { appId, limit } = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50))),
      }),
      {
        appId: { flag: "--app", type: "string" },
        limit: { flag: "--limit", type: "number" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/app/deploy/list",
      method: "POST",
      body: { appId, ...(limit !== undefined ? { limit } : {}) },
    });
    outputResult(data, hasFlag(args, "--json"), () => {
      const items = Array.isArray(data.deployments) ? (data.deployments as any[]) : [];
      process.stdout.write(`App ${appId} (active=${String(data.activeDeploymentId ?? "-")}, deployments=${items.length})\n`);
      for (const item of items) {
        const tag = item.isActive ? " [LIVE]" : "";
        process.stdout.write(`  - ${item.deploymentId} [${item.target ?? "production"}] ${item.state}${tag}${item.previewUrl ? ` -> ${item.previewUrl}` : ""}\n`);
      }
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}

export async function runAppDeployPromoteCommand(args: string[], deps: AppCommandDeps): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write("Usage: nolo app deploy promote --app <appId> --deployment <deploymentId> [--json]\n");
    return 0;
  }
  try {
    const { appId, deploymentId } = parseCliInput(
      args,
      v.object({
        appId: nonEmpty,
        deploymentId: nonEmpty,
      }),
      {
        appId: { flag: "--app", type: "string" },
        deploymentId: { flag: "--deployment", type: "string" },
      },
    );
    const { serverUrl, authToken } = resolveCliContext(args, deps.env);
    const data = await cliApiRequest({
      serverUrl,
      authToken,
      path: "/api/app/deploy/promote",
      method: "POST",
      body: { appId, deploymentId },
    });
    outputResult(data, hasFlag(args, "--json"), () => {
      const active = (data.active as Record<string, unknown> | undefined) ?? {};
      process.stdout.write(
        `${formatFields([
          ["appId", appId],
          ["deploymentId", deploymentId],
          ["url", active.url ?? data.url],
          ["previousDeploymentId", data.previousDeploymentId],
        ])}\n`,
      );
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}
