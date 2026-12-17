import * as v from "valibot";
import {
  assertNoPrototypePollutionKeys,
  cliApiRequest,
  encodeAppPathSegment as enc,
  formatFields,
  hasFlag,
  hasHelpArg,
  nonEmptyTrimmedString as trimmedNonEmpty,
  outputResult,
  printCliError,
  resolveCliContext,
} from "../appCommandShared";
import { parseCliInput } from "../cliParseArgs";

const nonBlank = v.pipe(v.string(), v.minLength(1), v.regex(/\S/));
const positiveInt = v.pipe(v.number(), v.integer(), v.minValue(1));
const nonNegativeInt = v.pipe(v.number(), v.integer(), v.minValue(0));

const extractAutomation = (data: Record<string, unknown>): Record<string, unknown> =>
  data.automation && typeof data.automation === "object" && !Array.isArray(data.automation)
    ? (data.automation as Record<string, unknown>)
    : data;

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
        "  nolo automation list [--status active|paused|cancelled|completed] [--trigger cron|once|email] [--agent <key>] [--target server|machine|local] [--enabled true|false] [--limit <n>] [--offset <n>] [--json]",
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
          agentKey: v.optional(trimmedNonEmpty),
          executionTarget: v.optional(v.picklist(["server", "machine", "local"])),
          enabled: v.optional(v.picklist(["true", "false"])),
          limit: v.optional(positiveInt),
          offset: v.optional(nonNegativeInt),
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
        if (typeof data.nextOffset === "number") {
          process.stdout.write(`Next page: --offset ${data.nextOffset}\n`);
        }
      });
      return 0;
    }

    if (action === "create") {
      const input = parseCliInput(
        args,
        v.object({
          body: v.optional(v.record(v.string(), v.unknown())),
          name: v.optional(trimmedNonEmpty),
          instruction: v.optional(nonBlank),
          trigger: v.optional(v.record(v.string(), v.unknown())),
          agentKey: v.optional(trimmedNonEmpty),
          executionTarget: v.optional(v.record(v.string(), v.unknown())),
          idempotencyKey: v.optional(trimmedNonEmpty),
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
      assertNoPrototypePollutionKeys(input.body, "--body");
      assertNoPrototypePollutionKeys(input.trigger, "--trigger");
      assertNoPrototypePollutionKeys(input.executionTarget, "--target-json");
      const { body: base, paused, ...fields } = input;
      const payload = { ...(base ?? {}), ...fields, ...(paused ? { enabled: false } : {}) };
      if (Object.keys(payload).length === 0) {
        throw new Error("Provide --body or --name/--instruction/--trigger to create an automation");
      }
      const data = await cliApiRequest({ serverUrl, authToken, path: "/api/automations", method: "POST", body: payload });
      outputResult(data, jsonFlag, () => {
        const auto = extractAutomation(data);
        process.stdout.write(
          `${formatFields([
            ["automationId", auto.automationId ?? data.automationId],
            ["status", auto.status ?? data.status],
            ["revision", auto.revision ?? data.revision],
          ])}\n`,
        );
      });
      return 0;
    }

    if (action === "update") {
      const { id, expectedRevision, patch } = parseCliInput(
        args,
        v.object({ id: trimmedNonEmpty, expectedRevision: trimmedNonEmpty, patch: v.record(v.string(), v.unknown()) }),
        {
          id: { flag: "--id", type: "string" },
          expectedRevision: { flag: "--revision", type: "string" },
          patch: { flag: "--patch", type: "json" },
        },
      );
      assertNoPrototypePollutionKeys(patch, "--patch");
      const data = await cliApiRequest({
        serverUrl,
        authToken,
        path: `/api/automations/${enc(id)}`,
        method: "PATCH",
        body: { ...patch, expectedRevision },
      });
      outputResult(data, jsonFlag, () => {
        const auto = extractAutomation(data);
        process.stdout.write(
          `Updated automation ${String(auto.automationId ?? id)} (revision=${String(auto.revision ?? data.revision ?? "-")})\n`,
        );
      });
      return 0;
    }

    if (action === "run-now") {
      const { id, allowPaused, idempotencyKey } = parseCliInput(
        args,
        v.object({ id: trimmedNonEmpty, allowPaused: v.optional(v.boolean()), idempotencyKey: v.optional(trimmedNonEmpty) }),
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
        const replaySuffix = data.idempotentReplay === true ? " (idempotent replay)" : "";
        process.stdout.write(
          `Triggered automation ${id} -> runId=${String(data.runId ?? "-")}, dialogId=${String(data.dialogId ?? "-")}${replaySuffix}\n`,
        );
      });
      return 0;
    }

    if (action === "runs") {
      const { id, limit, offset } = parseCliInput(
        args,
        v.object({ id: trimmedNonEmpty, limit: v.optional(positiveInt), offset: v.optional(nonNegativeInt) }),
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
        if (typeof data.nextOffset === "number") {
          process.stdout.write(`Next page: --offset ${data.nextOffset}\n`);
        }
      });
      return 0;
    }

    const { id } = parseCliInput(args, v.object({ id: trimmedNonEmpty }), { id: { flag: "--id", type: "string" } });
    const data =
      action === "get"
        ? await cliApiRequest({ serverUrl, authToken, path: `/api/automations/${enc(id)}`, method: "GET" })
        : await cliApiRequest({ serverUrl, authToken, path: `/api/automations/${enc(id)}/preflight`, method: "POST", body: {} });
    outputResult(data, jsonFlag, () => {
      if (action === "get") {
        const auto = extractAutomation(data);
        process.stdout.write(
          `${formatFields([
            ["automationId", auto.automationId ?? id],
            ["name", auto.name],
            ["status", auto.status],
            ["revision", auto.revision ?? data.revision],
          ])}\n`,
        );
      } else {
        const status = typeof data.status === "string" ? data.status : undefined;
        const ready =
          typeof data.ready === "boolean"
            ? data.ready
            : status !== undefined
              ? status === "ready"
              : Boolean(data.ok);
        const reasons = Array.isArray(data.reasons)
          ? data.reasons
          : Array.isArray(data.issues)
            ? data.issues
            : [];
        process.stdout.write(
          `${formatFields([
            ["automationId", id],
            ...(status !== undefined ? [["status", status] as [string, unknown]] : []),
            ["ready", ready],
            ["reasons", JSON.stringify(reasons)],
          ])}\n`,
        );
      }
    });
    return 0;
  } catch (err) {
    printCliError(err);
    return 1;
  }
}
