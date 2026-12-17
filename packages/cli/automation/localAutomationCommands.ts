import { createInterface } from "node:readline/promises";
import { toErrorMessage } from "core/errorMessage";
import { NOLO_DEFAULT_AGENT_KEY, resolveCliAgentKeyInput } from "../agentAliases";
import { LocalAutomationConflictError, openLocalAutomationRepository, type LocalAutomationRecord, type LocalAutomationRepository } from "./localAutomationRepository";
import { createLocalAutomationScheduler } from "./localAutomationScheduler";
import { createLocalAutomationExecutor, withLocalAutomationShutdown } from "./localAutomationRuntime";

const addValueFlags = new Set(["--title", "--instruction", "--cron", "--once", "--agent", "--misfire", "--max-runs",
  "--preflight-cmd", "--preflight-arg", "--preflight-cwd", "--preflight-timeout-ms"]);
const addBooleanFlags = new Set(["--paused", "--stop-on-success"]);

function parseAdd(args: string[], env: NodeJS.ProcessEnv) {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const preflightArgs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (addBooleanFlags.has(flag) && !flags.has(flag)) { flags.add(flag); continue; }
    if (!addValueFlags.has(flag) || values.has(flag)) throw new Error(`Unexpected or duplicate option: ${flag}`);
    const value = args[++i];
    if (value === undefined || (flag !== "--preflight-arg" && (addValueFlags.has(value) || addBooleanFlags.has(value)))) {
      throw new Error(`Missing value for ${flag}`);
    }
    if (flag === "--preflight-arg") preflightArgs.push(value);
    else values.set(flag, value);
  }
  const get = (flag: string) => values.get(flag);
  const int = (flag: string) => {
    const raw = get(flag);
    if (raw === undefined) return undefined;
    const parsed = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(parsed)) throw new Error(`Expected an integer for ${flag}`);
    return parsed;
  };
  const expression = get("--cron"), runAt = get("--once"), command = get("--preflight-cmd");
  if ((expression === undefined) === (runAt === undefined)) throw new Error("Specify exactly one of --cron or --once");
  if (command === undefined && (preflightArgs.length || values.has("--preflight-cwd") || values.has("--preflight-timeout-ms"))) {
    throw new Error("Preflight options require --preflight-cmd");
  }
  const maxRuns = int("--max-runs");
  const stopOnSuccess = flags.has("--stop-on-success");
  return {
    title: get("--title"), instruction: get("--instruction"),
    ownerAgentKey: resolveCliAgentKeyInput(get("--agent") ?? (env.NOLO_AGENT?.trim() || NOLO_DEFAULT_AGENT_KEY)),
    trigger: expression !== undefined ? { type: "cron", expression } : { type: "once", runAt },
    misfirePolicy: get("--misfire"), status: flags.has("--paused") ? "paused" : "active",
    stopPolicy: maxRuns !== undefined || stopOnSuccess ? { maxRuns, stopOnSuccess } : undefined,
    preflight: command === undefined ? undefined : { kind: "command", command, args: preflightArgs,
      cwd: get("--preflight-cwd"), timeoutMs: int("--preflight-timeout-ms") },
  };
}

async function confirmRemoval() {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try { return await prompt.question('Type "remove" to confirm: ') === "remove"; }
  finally { prompt.close(); }
}

type CommandDeps = {
  repository?: LocalAutomationRepository;
  executeAutomation?: Parameters<typeof createLocalAutomationScheduler>[0]["executeAutomation"];
  confirmRemove?: (row: LocalAutomationRecord) => Promise<boolean>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  now?: () => number;
  scriptDir?: string;
};

export async function runLocalAutomationCommand(action: string, args: string[], env: NodeJS.ProcessEnv, deps: CommandDeps = {}) {
  const stdout = deps.stdout ?? (text => process.stdout.write(text));
  const stderr = deps.stderr ?? (text => process.stderr.write(text));
  const json = (value: unknown) => stdout(`${JSON.stringify(value)}\n`);
  try {
    const addInput = action === "add" ? parseAdd(args, env) : undefined;
    const [id, rawRevision] = args;
    const revision = Number(rawRevision);
    if (action === "list") {
      if (args.length && (args.length !== 1 || id !== "--json")) throw new Error("Usage: nolo automation local list [--json]");
    } else if (action === "tick") {
      if (args.length) throw new Error("Usage: nolo automation local tick");
    } else if (["pause", "resume", "remove", "run-now"].includes(action)) {
      if (args.length !== 2 || !rawRevision || !/^[1-9]\d*$/.test(rawRevision) || !Number.isSafeInteger(revision)) {
        throw new Error(`Usage: nolo automation local ${action} <id> <rev>`);
      }
    } else if (action !== "add") throw new Error("Unknown local automation command");

    const repository = deps.repository ?? await openLocalAutomationRepository(env);
    if (action === "list") {
      const rows = await repository.list();
      if (id === "--json") json(rows);
      else {
        for (const row of rows) stdout(`${row.id}  rev=${row.revision}  ${row.status}/${row.runStatus}  ${JSON.stringify(row.title)}\n`);
        if (!rows.length) stdout("No local automations.\n");
      }
    } else if (addInput) json(await repository.create(addInput));
    else if (action === "pause" || action === "resume") json(await repository.setStatus(id!, revision, action === "pause" ? "paused" : "active"));
    else if (action === "remove") {
      const row = await repository.get(id!);
      if (!row || row.revision !== revision) throw new LocalAutomationConflictError();
      if (row.runStatus === "running") throw new Error("automation_running");
      stderr(`Remove local automation ${JSON.stringify({ id: row.id, revision: row.revision, title: row.title, ownerUserId: row.ownerUserId })}\n`);
      if (!(await (deps.confirmRemove ?? confirmRemoval)(row))) throw new Error("Removal not confirmed.");
      await repository.remove(row.id, revision);
      json({ id: row.id });
    } else {
      return await withLocalAutomationShutdown(async signal => {
        const executeAutomation = deps.executeAutomation ?? createLocalAutomationExecutor({ env, scriptDir: deps.scriptDir ?? process.cwd(), output: { write: stderr, writeErr: stderr } });
        const scheduler = createLocalAutomationScheduler({ repository, executeAutomation, env, now: deps.now, signal });
        try {
          if (action === "tick") json({ processed: await scheduler.sweepOnce() });
          else json(await scheduler.runNow(id!, revision));
          return signal.aborted ? 1 : 0;
        } finally { await scheduler.stop(); }
      });
    }
    return 0;
  } catch (error) {
    stderr(`${toErrorMessage(error)}\n`);
    return 1;
  }
}
