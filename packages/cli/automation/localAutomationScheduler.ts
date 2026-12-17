import { execFile } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { AgentAutomationPreflightCheck } from "app/types";
import { localSubprocessEnvironment } from "../localSubprocessEnvironment";
import { toErrorMessage } from "core/errorMessage";
import { advanceLocalAutomationSchedule, evaluateDueLocalAutomation, type LocalScheduleAdvance } from "./localAutomationSchedule";
import { LocalAutomationConflictError, type LocalAutomationRecord, type LocalAutomationRepository } from "./localAutomationRepository";

const outputLimit = 8 * 1024;
type OutputExcerpt = { stdout: string; stderr: string };
type PreflightResult =
  | { status: "passed"; exitCode: 0; outputExcerpt: OutputExcerpt }
  | { status: "skipped"; exitCode: number; outputExcerpt: OutputExcerpt }
  | { status: "error"; error: string };

function boundedCapture(stream: NodeJS.ReadableStream | null) {
  // execFile otherwise buffers output and kills a noisy child at maxBuffer.
  // Replace its data listener with a draining, bounded capture: noise must not
  // change the process exit status or consume unbounded memory.
  stream?.removeAllListeners("data");
  const decoder = new StringDecoder("utf8");
  let remaining = outputLimit;
  let text = "";
  stream?.on("data", (chunk: Buffer) => {
    if (remaining === 0) return;
    const slice = chunk.subarray(0, remaining);
    remaining -= slice.length;
    text += decoder.write(slice);
  });
  // Drop an incomplete UTF-8 suffix rather than exceeding the byte limit.
  return () => {
    const bytes = Buffer.from(text);
    return bytes.length <= outputLimit ? text : new StringDecoder("utf8").write(bytes.subarray(0, outputLimit));
  };
}

export async function runLocalAutomationPreflight(preflight: AgentAutomationPreflightCheck, signal: AbortSignal): Promise<PreflightResult> {
  if (signal.aborted) return { status: "error", error: "preflight_aborted" };
  try {
    return await new Promise<PreflightResult>(resolve => {
      const child = execFile(preflight.command, preflight.args ?? [], {
        cwd: preflight.cwd, shell: false, encoding: "buffer", signal, env: localSubprocessEnvironment(),
        timeout: preflight.timeoutMs ?? 15_000, killSignal: "SIGKILL",
      });
      const stdout = boundedCapture(child.stdout);
      const stderr = boundedCapture(child.stderr);
      child.stdin?.end();
      let spawnError: string | undefined;
      child.on("error", (error: NodeJS.ErrnoException) => { spawnError = error.code ?? "spawn_failed"; });
      child.once("close", (code, killedBy) => {
        if (signal.aborted) resolve({ status: "error", error: "preflight_aborted" });
        else if (spawnError) resolve({ status: "error", error: `preflight_start_failed: ${spawnError}` });
        else if (code === null || child.killed) resolve({ status: "error", error: child.killed ? "preflight_timeout" : `preflight_terminated: ${killedBy}` });
        else {
          const outputExcerpt = { stdout: stdout(), stderr: stderr() };
          resolve(code === 0 ? { status: "passed", exitCode: 0, outputExcerpt } : { status: "skipped", exitCode: code, outputExcerpt });
        }
      });
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code ?? "spawn_failed";
    return { status: "error", error: `preflight_start_failed: ${code}` };
  }
}

type ExecutionResult = { ok: true; dialogId?: string } | { ok: false; dialogId?: string; error: string };
type SchedulerDeps = {
  repository: Pick<LocalAutomationRepository, "get" | "list" | "updateAfterSweep">;
  executeAutomation: (record: LocalAutomationRecord, signal: AbortSignal) => Promise<ExecutionResult>;
  runPreflight?: typeof runLocalAutomationPreflight;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onError?: (error: unknown) => void;
};

function resolveLocalAutomationIntervalMs(raw?: string) {
  const value = raw?.trim() ? Number(raw) : NaN;
  return Number.isFinite(value) ? Math.max(1_000, Math.min(3_600_000, Math.floor(value))) : 30_000;
}

function schedulePatch(record: LocalAutomationRecord, schedule: LocalScheduleAdvance) {
  return {
    status: schedule.nextWakeAt !== null && record.status === "paused" ? "paused" as const : schedule.nextStatus,
    trigger: record.trigger.type === "cron" && schedule.nextWakeAt !== null
      ? { ...record.trigger, nextWakeAt: schedule.nextWakeAt } : record.trigger,
  };
}

export function createLocalAutomationScheduler(deps: SchedulerDeps) {
  const { repository, now = Date.now, runPreflight = runLocalAutomationPreflight } = deps;
  const controller = new AbortController();
  const { signal } = controller;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight: Promise<unknown> | undefined;

  function abort() {
    clearInterval(timer);
    timer = undefined;
    deps.signal?.removeEventListener("abort", abort);
    controller.abort();
  }
  if (deps.signal?.aborted) abort();
  else deps.signal?.addEventListener("abort", abort, { once: true });

  async function run(record: LocalAutomationRecord, nowMs: number) {
    // Scheduler instances, daemon and ad-hoc CLI processes can overlap. Claim
    // before any subprocess or model work, not just before the final write.
    const claim = await repository.updateAfterSweep(record.id, record.revision, { runStatus: "running" });
    const update = (patch: Parameters<LocalAutomationRepository["updateAfterSweep"]>[2]) =>
      repository.updateAfterSweep(record.id, claim.revision, patch);
    if (signal.aborted) return update({ runStatus: record.runStatus });
    let probe;
    const lastPreflightAt = Math.max(nowMs, now());
    if (record.preflight) {
      try { probe = await runPreflight(record.preflight, signal); }
      catch (error) { probe = { status: "error" as const, error: toErrorMessage(error) }; }
    }
    if (signal.aborted) return update({ runStatus: record.runStatus });
    const probePatch = probe && { lastPreflightAt, lastPreflightStatus: probe.status };
    const advance = () => schedulePatch(record, advanceLocalAutomationSchedule(record.trigger, nowMs, now()));
    if (probe && probe.status !== "passed") {
      return update({ ...advance(), ...probePatch, runStatus: record.runStatus,
        ...(probe.status === "error" ? { lastRunError: probe.error } : {}) });
    }
    const lastRunAt = Math.max(nowMs, now());
    let result: ExecutionResult;
    try { result = await deps.executeAutomation(record, signal); }
    catch (error) { result = { ok: false, error: toErrorMessage(error) }; }
    const runCount = record.runCount + 1;
    const completed = (record.stopPolicy?.maxRuns !== undefined && runCount >= record.stopPolicy.maxRuns) ||
      (result.ok && record.stopPolicy?.stopOnSuccess === true);
    return update({ ...advance(), ...probePatch, ...(completed ? { status: "completed" } : {}),
      runStatus: result.ok ? "done" : "failed", runCount, lastRunAt,
      lastRunDialogId: result.dialogId, lastRunError: result.ok ? undefined : result.error });
  }

  // There is at most one in-process sweep or manual run. Defer work until
  // inFlight is set, including when an injected repository throws synchronously.
  function track<T>(task: () => Promise<T>) {
    const work = Promise.resolve().then(task).finally(() => { inFlight = undefined; });
    inFlight = work;
    return work;
  }

  function sweepOnce(nowMs = now()) {
    if (signal.aborted || inFlight) return Promise.resolve(0);
    return track(async () => {
      let processed = 0;
      const failures: unknown[] = [];
      for (const record of await repository.list()) {
        if (signal.aborted) break;
        if (record.status !== "active" || record.runStatus === "running") continue;
        try {
          const due = evaluateDueLocalAutomation({ record, nowMs });
          if (due.action === "wait") continue;
          if (due.action === "skip") await repository.updateAfterSweep(record.id, record.revision, schedulePatch(record, due));
          else await run(record, nowMs);
          processed++;
        } catch (error) {
          if (!(error instanceof LocalAutomationConflictError)) failures.push(error);
        }
      }
      if (failures.length) throw new Error(failures.map(toErrorMessage).join("; "));
      return processed;
    });
  }

  return {
    sweepOnce,
    async runNow(id: string, expectedRevision: number) {
      if (signal.aborted) throw new Error("scheduler_stopped");
      if (inFlight) throw new Error("scheduler_busy");
      return track(async () => {
        const row = await repository.get(id);
        if (!row || row.revision !== expectedRevision) throw new LocalAutomationConflictError();
        if (row.runStatus === "running") throw new Error("automation_running");
        if (row.status !== "active" && row.status !== "paused") throw new Error("automation_terminal");
        if (signal.aborted) throw new Error("scheduler_stopped");
        return run(row, now());
      });
    },
    start() {
      if (signal.aborted || timer !== undefined) return;
      const tick = () => { void sweepOnce().catch(error => deps.onError?.(error)); };
      timer = setInterval(tick, resolveLocalAutomationIntervalMs(deps.env?.NOLO_LOCAL_AUTOMATION_INTERVAL_MS));
      timer.unref?.();
      tick();
    },
    async stop() {
      abort();
      // start() observes its own failures; direct callers get their rejection.
      await inFlight?.catch(() => {});
    },
  };
}
