import * as v from "valibot";
import {
  cliApiRequest,
  formatFields,
  hasFlag,
  hasHelpArg,
  outputResult,
  printCliError,
  resolveCliContext,
} from "../appCommandShared";
import { parseCliInput } from "../cliParseArgs";

const enc = (s: string) => encodeURIComponent(s.trim());
const nonEmpty = v.pipe(v.string(), v.minLength(1));

type CloudAutomationAction = "list" | "get" | "create" | "update" | "preflight" | "run-now" | "runs";

export async function runCloudAutomationCommand(
  action: CloudAutomationAction,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  if (hasHelpArg(args)) {
    process.stdout.write(
      [
        "nolo automation — Cloud automations (use `nolo automation local ...` for local scheduler)",
        "  nolo automation list [--status active|paused|cancelled|completed] [--trigger cron|once|email] [--agent <key>] [--target server|machine|local] [--limit <n>] [--offset <n>] [--json]",
        "  nolo automation get --id <automationId> [--json]",
        "  nolo automation create --name <name> --instruction <text> --trigger <json> [--agent <key>] [--target-json <json>] [--paused] [--idempotency-key <key>] [--json]",
        "  nolo automation update --id <automationId> --revision <sha256> --patch <json> [--json]",
        "  nolo automation preflight --id <automationId> [--json]",
        "  nolo automation run-now --id <automationId> [--allow-paused] [--idempotency-key <key>] [--json]",
        "  nolo automation runs --id <automationId> [--limit <n>] [--offset <n>] [--json]",
        "",
      ].join("\n"),
    );
    return 0;
  }
  try {
    const { serverUrl, authToken } = resolveCliContext(args, env);
    const jsonFlag = hasFlag(args, "--json");

    if (action === "list") {
      const q = parseCliInput(
        args,
        v.object({
          status: v.optional(v.picklist(["active", "paused", "cancelled", "completed"])),
          triggerKind: v.optional(v.picklist(["cron", "once", "email"])),
          agentKey: v.optional(nonEmpty),
          executionTarget: v.optional(v.picklist(["server", "machine", "local"])),
          enabled: v.optional(v.picklist(["true", "false"])),
          limit: v.optional(v.number()),
          offset: v.optional(v.number()),
        }),
        {
          status: { flag: "--status", type: "string" },
          triggerKind: { flag: "--trigger", type: "string" },
          agentKey: { flag: "--agent", type: "string" },
          executionTarget: { flag: "--target", type: "string" },
          enabled: { flag: "--enabled", type: "string" },
          limit: { flag: "--limit", type: "number" },
          offset: { flag: "--offset", type: "number" },
        },
      );
      const query = Object.fromEntries(Object.entries(q).filter(([, val]) => val !== undefined).map(([k, val]) => [k, String(val)]));
      const data = await cliApiRequest({ serverUrl, authToken, path: "/api/automations", method: "GET", query });
      outputResult(data, jsonFlag, () => {
        const items = Array.isArray(data.automations) ? (data.automations as any[]) : [];
        if (items.length === 0) {
          process.stdout.write("No cloud automations found.\n");
          return;
        }
        for (const a of items) {
          process.stdout.write(`- ${a.automationId}  [${a.status ?? (a.enabled ? "active" : "paused")}]  ${a.name ?? a.title ?? "-"}\n`);
        }
      });
      return 0;
    }

    if (action === "create") {
      const input = parseCliInput(
        args,
        v.object({
          body: v.optional(v.record(v.string(), v.unknown())),
          name: v.optional(nonEmpty),
          instruction: v.optional(nonEmpty),
          trigger: v.optional(v.record(v.string(), v.unknown())),
          agentKey: v.optional(nonEmpty),
          executionTarget: v.optional(v.record(v.string(), v.unknown())),
          idempotencyKey: v.optional(nonEmpty),
          paused: v.optional(v.boolean()),
        }),
        {
          body: { flag: "--body", type: "json" },
          name: { flag: "--name", type: "string" },
          instruction: { flag: "--instruction", type: "string" },
          trigger: { flag: "--trigger", type: "json" },
          agentKey: { flag: "--agent", type: "string" },
          executionTarget: { flag: "--target-json", type: "json" },
          idempotencyKey: { flag: "--idempotency-key", type: "string" },
          paused: { flag: "--paused", type: "boolean" },
        },
      );
      const { body: base, paused, ...fields } = input;
      const payload = { ...(base ?? {}), ...fields, ...(paused ? { enabled: false } : {}) };
      const data = await cliApiRequest({ serverUrl, authToken, path: "/api/automations", method: "POST", body: payload });
      outputResult(data, jsonFlag, () => {
        process.stdout.write(`${formatFields([["automationId", data.automationId], ["status", data.status], ["revision", data.revision]])}\n`);
      });
      return 0;
    }

    if (action === "update") {
      const { id, expectedRevision, patch } = parseCliInput(
        args,
        v.object({ id: nonEmpty, expectedRevision: nonEmpty, patch: v.record(v.string(), v.unknown()) }),
        {
          id: { flag: "--id", type: "string" },
          expectedRevision: { flag: "--revision", type: "string" },
          patch: { flag: "--patch", type: "json" },
        },
      );
      const data = await cliApiRequest({
        serverUrl,
        authToken,
        path: `/api/automations/${enc(id)}`,
        method: "PATCH",
        body: { ...patch, expectedRevision },
      });
      outputResult(data, jsonFlag, () => {
        process.stdout.write(`Updated automation ${id} (revision=${String(data.revision ?? "-")})\n`);
      });
      return 0;
    }

    if (action === "run-now") {
      const { id, allowPaused, idempotencyKey } = parseCliInput(
        args,
        v.object({ id: nonEmpty, allowPaused: v.optional(v.boolean()), idempotencyKey: v.optional(nonEmpty) }),
        {
          id: { flag: "--id", type: "string" },
          allowPaused: { flag: "--allow-paused", type: "boolean" },
          idempotencyKey: { flag: "--idempotency-key", type: "string" },
        },
      );
      const data = await cliApiRequest({
        serverUrl,
        authToken,
        path: `/api/automations/${enc(id)}/run-now`,
        method: "POST",
        body: { ...(allowPaused ? { allowPaused: true } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) },
      });
      outputResult(data, jsonFlag, () => {
        process.stdout.write(`Triggered automation ${id} -> runId=${String(data.runId ?? "-")}, dialogId=${String(data.dialogId ?? "-")}\n`);
      });
      return 0;
    }

    if (action === "runs") {
      const { id, limit, offset } = parseCliInput(
        args,
        v.object({ id: nonEmpty, limit: v.optional(v.number()), offset: v.optional(v.number()) }),
        { id: { flag: "--id", type: "string" }, limit: { flag: "--limit", type: "number" }, offset: { flag: "--offset", type: "number" } },
      );
      const query: Record<string, string> = {};
      if (limit !== undefined) query.limit = String(limit);
      if (offset !== undefined) query.offset = String(offset);
      const data = await cliApiRequest({ serverUrl, authToken, path: `/api/automations/${enc(id)}/runs`, method: "GET", query });
      outputResult(data, jsonFlag, () => {
        const runs = Array.isArray(data.runs) ? (data.runs as any[]) : [];
        process.stdout.write(`Automation ${id} runs (${runs.length}):\n`);
        for (const r of runs) process.stdout.write(`  - runId=${r.runId ?? "-"}  dialogId=${r.dialogId ?? "-"}  status=${r.status ?? "-"}\n`);
      });
      return 0;
    }

    const { id } = parseCliInput(args, v.object({ id: nonEmpty }), { id: { flag: "--id", type: "string" } });
    const data =
      action === "get"
        ? await cliApiRequest({ serverUrl, authToken, path: `/api/automations/${enc(id)}`, method: "GET" })
        : await cliApiRequest({ serverUrl, authToken, path: `/api/automations/${enc(id)}/preflight`, method: "POST", body: {} });
    outputResult(data, jsonFlag, () => {
      if (action === "get") {
        const auto = (data.automation as Record<string, unknown>) ?? data;
        process.stdout.write(`${formatFields([["automationId", id], ["name", auto.name], ["status", auto.status], ["revision", data.revision]])}\n`);
      } else {
        process.stdout.write(`${formatFields([["automationId", id], ["ready", data.ready ?? data.ok], ["issues", JSON.stringify(data.issues ?? [])]])}\n`);
      }
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}
