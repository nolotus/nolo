import {
  getExecutionStoppedPromise,
  isAcpCliProvider,
  isAgyAcpEnabled,
  isAgyAcpSharedDaemonEnabled,
  isClaudeStreamJsonEnabled,
  isCodexAppServerEnabled,
  isGeminiAcpEnabled,
  isProviderAcpEnabled,
  materializeAcpAgentSkillsDir,
  type AcpCliProvider,
  type AcpPermissionChoice,
  type AcpPermissionHandler,
  type AcpPermissionRequest,
  type AcpToolFencePolicy,
} from "ai/agent/cliExecutor";
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { withQueueLock } from "./agentRunControl";
import { resolveConnectorStateDir } from "./connectorInstanceLock";
import type { ConnectorRunStreamEvent } from "connector/protocol";
import { isConnectorWorkspaceRequest } from "agent-runtime/connectorWorkspaceRequest";
import { isCursorOAuthAgent } from "agent-runtime/cursor/isCursorOAuthAgent";
import { isCliProviderAgentConfig } from "./client/agentRunTypes";
import { ConnectorWorkspaceError, resolveAuthorizedConnectorWorkspaceCwd } from "./connectorWorkspaceCwd";
// Orchestration entry for connector-payload-driven machine WS run
// dispatch. Pure helpers live in `./machineWsRunDispatchPurity`; the
// permission policy, prompt materialization, and connector artifact
// helpers come from the related modules. This file keeps the
// dependency-injected orchestration entry and re-exports the public
// surface for back-compat with existing callers (the source-contract
// test for the symbol `isMachineBoundLocalCustomProvider` reads
// `AdvancedSettingsTab.tsx`, not this file — the re-export is purely
// for API surface continuity).

import { toErrorMessage } from "core/errorMessage";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import {
  assertMachineRunAllowed as defaultAssertMachineRunAllowed,
  resolveMachineRunPermissionPolicy as defaultResolveMachineRunPermissionPolicy,
} from "../ai/agent/machineRunPermissions";
import {
  collectConnectorRunArtifact as defaultCollectConnectorRunArtifact,
  readConnectorGitHead as defaultReadConnectorGitHead,
  resolveConnectorRunCwd as defaultResolveConnectorRunCwd,
} from "./connectorRunArtifact";
import {
  materializeLargeConnectorPrompt as defaultMaterializeLargeConnectorPrompt,
  readRuntimePromptPageMeta as defaultReadRuntimePromptPageMeta,
} from "./machineWsPromptMaterialization";
import {
  WindowsConnectorCliFencingUnsupportedError,
  buildArtifactProgress,
  defaultRunConnectorLocalRuntimeAgent,
  extractMultimodalUserInput,
  forwardedUserAuthToken,
  hasExplicitMachinePermissions,
  isMachineBoundLocalCustomProvider,
  logConnectorRun,
  localRuntimeEnvFromPolicy,
  normalizeConnectorLocalAgentConfig,
  normalizeConnectorRunTimeoutMs,
  requestsLocalWorkspaceRuntime,
  runtimePolicyFromConnectorPayload,
  runtimeWorkspacePermissionPolicy,
  scopePermissionPolicyToRuntimeWorkspace,
  strictConnectorWorkspacePolicy,
  summarizeAgentConfigForLogs,
  withForwardedUserAuthToken,
  type ConnectorLocalRunResult,
  type ConnectorRunProgress,
  type ConnectorRuntimePolicy,
  type LocalCliExecutor,
  type MachineWsRunDispatchDeps,
  type PermissionPolicy,
} from "./machineWsRunDispatchPurity";
import {
  isDialogTurnRef,
  type DialogTurnAuthority,
  type DialogTurnRef,
} from "shared/contracts/dialogTurnAuthority";
import { resolveLocalUserId } from "./client/cliAgentConfigHelpers";
import type { HybridRecordStore } from "./client/hybridRecordStore";
import { getOrCreateSharedStore } from "./client/localRuntimeDialog";
import {
  acquireLocalDialogTurnLease,
  DialogTurnBusyError,
  resolveLocalDialogTurnAuthority,
  sanitizeDialogTurnIdentifier,
  startDialogTurnHeartbeat,
  type DialogTurnLease,
} from "./client/localDialogTurnAuthority";
import type { CliFetchImpl } from "./cliFetch";
import {
  readChatgptWebImageLocalJobMeta,
  runChatgptWebImageLocalJob as defaultRunChatgptWebImageLocalJob,
} from "./chatgptWebImageLocalJob";

// Re-export the public surface so existing callers keep working.
export {
  localRuntimeEnvFromPolicy,
  isMachineBoundLocalCustomProvider,
  type LocalCliExecutor,
} from "./machineWsRunDispatchPurity";
export type { ConnectorRunProgress, MachineWsRunDispatchDeps } from "./machineWsRunDispatchPurity";

// Intentionally re-export the connectors and other helpers so the
// source-contract test in `AdvancedSettingsTab.source.test.ts` keeps
// finding the symbol strings inside this file. They are pulled in
// from `./machineWsRunDispatchPurity` (where they now live) and
// re-exported for surface continuity.
export {
  extractMultimodalUserInput,
  hasExplicitMachinePermissions,
  requestsLocalWorkspaceRuntime,
  runtimePolicyFromConnectorPayload,
  runtimeWorkspacePermissionPolicy,
  scopePermissionPolicyToRuntimeWorkspace,
  summarizeAgentConfigForLogs,
  buildArtifactProgress,
  defaultRunConnectorLocalRuntimeAgent,
  type ConnectorLocalRunResult,
  type ConnectorRuntimePolicy,
  type PermissionPolicy,
} from "./machineWsRunDispatchPurity";

type EnvLike = Record<string, string | undefined>;

// Module-level registry of in-flight connector runs keyed by requestId.
// Each entry holds the AbortController that can cancel the local agent
// turn for that requestId. Entries are removed in the finally block of
// the run, with an identity check against the controller so a later run
// reusing the same requestId is never accidentally deregistered.
const activeRunAbortControllers = new Map<string, { controller: AbortController; sessionSignal?: AbortSignal }>();
const pendingWsPermissionGates = new Map<
  string,
  {
    sessionSignal?: AbortSignal;
    gates: Map<string, (decision: "approve" | "cancel") => void>;
  }
>();

export function resolveMachineWsPermissionGate(
  requestId: string,
  gateId: string,
  decision: "approve" | "cancel",
): boolean {
  const entry = pendingWsPermissionGates.get(requestId);
  const resolver = entry?.gates.get(gateId);
  if (!resolver) return false;
  entry!.gates.delete(gateId);
  resolver(decision);
  return true;
}

function buildToolFenceFromPermissionPolicy(
  policy: PermissionPolicy,
): AcpToolFencePolicy | undefined {
  if (
    policy.allowFilesystemRead === false &&
    policy.allowFilesystemWrite === false &&
    policy.allowShell === false
  ) {
    return { disallowAllTools: true };
  }
  const blockedToolNames: string[] = [];
  if (policy.allowFilesystemWrite === false) {
    blockedToolNames.push("writeFile", "editFile", "deleteFile");
  }
  if (policy.allowShell === false) {
    blockedToolNames.push("runCommand", "execShell", "launchProcess", "manageProcess");
  }
  if (policy.allowFilesystemRead === false) {
    blockedToolNames.push("readFile", "searchFiles", "globFiles");
  }
  return blockedToolNames.length > 0 ? { blockedToolNames } : undefined;
}

// Bounded fast path if persistence is temporarily unavailable.
const pendingLeaseReleases = new Map<string, Set<string>>();
let maxPendingLeaseReleases = 1024;
export function __setConnectorLeaseRecoveryCapacityForTest(capacity: number) {
  maxPendingLeaseReleases = capacity;
}
let pendingLeaseReleaseCount = 0;
const releaseKey = (file: string, { userId, dialogId }: DialogTurnRef) => JSON.stringify([file, userId, dialogId]);
type PendingLeaseRelease = { dialogRef: DialogTurnRef; runToken: string };

function readPendingReleases(file: string): PendingLeaseRelease[] {
  let raw: string;
  try { raw = readFileSync(file, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error("Invalid Connector pending lease release file");
  return value.filter((entry): entry is PendingLeaseRelease => isRecord(entry) &&
    isDialogTurnRef(entry.dialogRef) && typeof entry.runToken === "string" && entry.runToken.length > 0);
}

async function updatePendingReleases(file: string, update: (entries: PendingLeaseRelease[]) => PendingLeaseRelease[]) {
  try {
    await withQueueLock(file, () => {
      const entries = readPendingReleases(file);
      const next = update(entries);
      if (entries === next || (!entries.length && !next.length)) return;
      const temp = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temp, JSON.stringify(next), { encoding: "utf8", mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    });
  } catch (error) {
    logConnectorRun("agent.run.recovery.file_error", { error: toErrorMessage(error) });
  }
}

async function endConnectorTurn(authority: DialogTurnAuthority, dialogRef: DialogTurnRef, runToken: string, reason: string) {
  const { status } = await authority.endDialogTurn({ dialogRef, runToken, reason });
  // On mismatch the old token is gone; the replacement lease must be left alone.
  if (status !== "ended" && status !== "already_idle" && status !== "token_mismatch") {
    throw new Error(`Connector turn release rejected (${status})`);
  }
}

async function recoverPendingLeaseReleases(authority: DialogTurnAuthority, dialogRef: DialogTurnRef, file: string) {
  const key = releaseKey(file, dialogRef);
  const cached = pendingLeaseReleases.get(key);
  const tokens = new Set(cached);
  try {
    for (const entry of readPendingReleases(file)) {
      if (releaseKey(file, entry.dialogRef) === key) tokens.add(entry.runToken);
    }
  } catch (error) {
    logConnectorRun("agent.run.recovery.file_error", { error: toErrorMessage(error) });
  }
  const cleared = new Set<string>();
  for (const token of tokens) {
    try {
      await endConnectorTurn(authority, dialogRef, token, "pending_release_recovery");
      cleared.add(token);
      if (cached?.delete(token)) pendingLeaseReleaseCount--;
    } catch {
      // Keep the exact token for the next attempt.
    }
  }
  if (cached && !cached.size && pendingLeaseReleases.get(key) === cached) pendingLeaseReleases.delete(key);
  if (cleared.size) await updatePendingReleases(file, entries => entries.filter(entry =>
    releaseKey(file, entry.dialogRef) !== key || !cleared.has(entry.runToken)));
}

export async function handleConnectorRunMessage(
  message: string,
  send: (message: string) => void,
  executeCli: LocalCliExecutor,
  runtimeEnv: EnvLike,
  fetchImpl?: CliFetchImpl,
  deps: MachineWsRunDispatchDeps = {},
  sessionSignal?: AbortSignal,
) {
  if (sessionSignal?.aborted) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return;
  }
  if (!isRecord(parsed) || typeof parsed.requestId !== "string") return;
  const requestId = parsed.requestId;
  // Cancel frame: abort the in-flight run for this requestId (if any).
  // We do not send the result here — the aborted run's own catch block
  // emits the agent.run.result with cancelled: true. Unknown requestId
  // (run already finished or never started) is silently ignored.
  if (parsed.type === "agent.run.cancel") {
    const run = activeRunAbortControllers.get(requestId);
    if (run && run.sessionSignal === sessionSignal) {
      run.controller.abort(new Error("agent.run.cancel received from server"));
    }
    return;
  }
  if (parsed.type === "agent.run.permission_response") {
    const gateId = asOptionalTrimmedString(parsed.gateId);
    const decision = parsed.decision === "approve" ? "approve" : "cancel";
    const entry = pendingWsPermissionGates.get(requestId);
    if (gateId && entry && entry.sessionSignal === sessionSignal) {
      const resolver = entry.gates.get(gateId);
      if (resolver) {
        entry.gates.delete(gateId);
        resolver(decision);
      }
    }
    return;
  }
  const strictFrame = parsed.type === "agent.run.strict-workspace";
  if (parsed.type !== "agent.run" && !strictFrame) return;
  const payload = asRecordOrEmpty(parsed.payload);
  const agentConfig: Record<string, unknown> = asRecordOrEmpty(payload.agentConfig);
  const runAbortController = new AbortController();
  // Register before any await so a concurrent agent.run.cancel frame can
  // find this controller. Remove in the finally below (with identity check).
  const activeRun: NonNullable<ReturnType<typeof activeRunAbortControllers.get>> = { controller: runAbortController, sessionSignal };
  activeRunAbortControllers.set(requestId, activeRun);
  const abortRunOnDisconnect = () => runAbortController.abort(sessionSignal?.reason);
  sessionSignal?.addEventListener("abort", abortRunOnDisconnect, { once: true });
  const sendProgress = (progress: ConnectorRunProgress) => {
    send(JSON.stringify({
      type: "agent.run.progress",
      requestId,
      progress,
    }));
  };
  const resolveConnectorRunCwd = deps.resolveConnectorRunCwd ?? defaultResolveConnectorRunCwd;
  const resolveMachineRunPermissionPolicy =
    deps.resolveMachineRunPermissionPolicy ?? defaultResolveMachineRunPermissionPolicy;
  const assertMachineRunAllowed = deps.assertMachineRunAllowed ?? defaultAssertMachineRunAllowed;
  const readConnectorGitHead = deps.readConnectorGitHead ?? defaultReadConnectorGitHead;
  const collectConnectorRunArtifact =
    deps.collectConnectorRunArtifact ?? defaultCollectConnectorRunArtifact;
  const materializeLargeConnectorPrompt =
    deps.materializeLargeConnectorPrompt ?? defaultMaterializeLargeConnectorPrompt;
  const readRuntimePromptPageMeta =
    deps.readRuntimePromptPageMeta ?? defaultReadRuntimePromptPageMeta;
  const runConnectorLocalRuntimeAgent =
    deps.runConnectorLocalRuntimeAgent ?? defaultRunConnectorLocalRuntimeAgent;
  const runChatgptWebImageLocalJob =
    deps.runChatgptWebImageLocalJob ?? defaultRunChatgptWebImageLocalJob;
  let pendingReleaseFile: string | undefined;
  let executionStopped: Promise<void> | undefined;
  let connectorTurnAuthority: DialogTurnAuthority | undefined;
  let connectorTurnLease: DialogTurnLease | undefined;
  let connectorTurnHeartbeat: { stop: () => void } | undefined;
  let terminalMessage: string | undefined;
  let cleanupPermissionGates: (() => void) | undefined;
  const stageTerminalResult = (body: Record<string, unknown>) => {
    terminalMessage = JSON.stringify({ type: "agent.run.result", requestId, ...body });
  };
  const releaseConnectorTurnLeaseWithRecovery = async (authority: DialogTurnAuthority, { dialogRef, runToken }: DialogTurnLease) => {
    const reason = runAbortController.signal.aborted ? "connector_aborted" : "connector_finally";
    for (let attempt = 1; ; attempt++) {
      try {
        await endConnectorTurn(authority, dialogRef, runToken, reason);
        return;
      } catch (error) {
        if (attempt === 3) {
          if (pendingReleaseFile) {
            const file = pendingReleaseFile;
            const key = releaseKey(file, dialogRef);
            const tokens = pendingLeaseReleases.get(key) ?? new Set<string>();
            if (!tokens.has(runToken) && pendingLeaseReleaseCount < maxPendingLeaseReleases) {
              tokens.add(runToken);
              pendingLeaseReleases.set(key, tokens);
              pendingLeaseReleaseCount++;
            }
            await updatePendingReleases(file, entries => entries.some(entry =>
              releaseKey(file, entry.dialogRef) === key && entry.runToken === runToken)
              ? entries : [...entries, { dialogRef, runToken }]);
          }
          throw error;
        }
        await new Promise<void>(resolve => setTimeout(resolve, 15 * attempt));
      }
    }
  };
  try {
    const strictRequest = payload.workspaceRequest;
    if ((strictFrame || strictRequest !== undefined) && !isConnectorWorkspaceRequest(strictRequest)) {
      throw new ConnectorWorkspaceError("workspace_path_unauthorized", "Invalid strict workspace request.");
    }
    const workspaceRequest = isConnectorWorkspaceRequest(strictRequest) ? strictRequest : undefined;
    // Local job: ChatGPT web image via Oracle — never falls through to CLI/runtime.
    const chatgptWebImageJob = readChatgptWebImageLocalJobMeta(payload);
    if (chatgptWebImageJob) {
      if (workspaceRequest) throw new ConnectorWorkspaceError("workspace_execution_unsupported", "Local jobs cannot honor strict workspaces.");
      logConnectorRun("agent.run.local-job.start", {
        requestId,
        localJob: "chatgptWebImageGenerate",
        agentKey: readField(payload, "agentKey"),
        promptBytes: Buffer.byteLength(chatgptWebImageJob.prompt || "", "utf8"),
      });
      const userAuthToken =
        chatgptWebImageJob.userAuthToken ||
        forwardedUserAuthToken(parsed) ||
        "";
      const jobResult = await runChatgptWebImageLocalJob({
        prompt: chatgptWebImageJob.prompt,
        userAuthToken,
        serverBase: chatgptWebImageJob.serverBase,
      });
      const galleryRawData = jobResult.rawData;
      stageTerminalResult({
        result: {
          content: JSON.stringify(galleryRawData),
          model: "chatgpt-web",
          artifacts: {
            localJob: "chatgptWebImageGenerate",
            ...(jobResult.outPath ? { outPath: jobResult.outPath } : {}),
            ...(jobResult.fileId ? { fileId: jobResult.fileId } : {}),
            imageCount: galleryRawData.imageCount,
          },
        },
      });
      return;
    }

    const machinePermissionPolicy = resolveMachineRunPermissionPolicy(agentConfig);
    const runtimePolicy = runtimePolicyFromConnectorPayload(parsed);
    const extractedInput = extractMultimodalUserInput(payload.userInput);
    const userInput = extractedInput.text;
    const connectorImageUrls = extractedInput.imageUrls;
    const connectorResourceInputs = extractedInput.resourceInputs;
    const timeout = normalizeConnectorRunTimeoutMs(payload.timeoutMs);
    // NOLO_CONNECTOR_WORKDIR is the connector's host-configured boundary. If
    // absent, use the existing per-agent machine policy roots; never process.cwd
    // or the legacy NOLO_AGENT_WORKDIR fallback as a strict grant.
    const hostRoot = runtimeEnv.NOLO_CONNECTOR_WORKDIR;
    const cwd = workspaceRequest
      ? resolveAuthorizedConnectorWorkspaceCwd(workspaceRequest.path, hostRoot ? [hostRoot] : machinePermissionPolicy.writableRoots)
      : resolveConnectorRunCwd({ env: runtimeEnv, policy: machinePermissionPolicy });
    const strictPermission = workspaceRequest
      ? strictConnectorWorkspacePolicy(machinePermissionPolicy, runtimePolicy, cwd)
      : undefined;
    const effectiveRuntimeEnv = withForwardedUserAuthToken(runtimeEnv, parsed);
    const metaRecord = asRecordOrEmpty(readField(payload, "meta"));
    const targetDialogId =
      asOptionalTrimmedString(readField(payload, "continueDialogId")) ??
      asOptionalTrimmedString(readField(payload, "dialogId")) ??
      asOptionalTrimmedString(readField(metaRecord, "continueDialogId")) ??
      asOptionalTrimmedString(readField(metaRecord, "dialogId"));
    const targetUserId = resolveLocalUserId(effectiveRuntimeEnv);
    const dialogRef = { userId: targetUserId, dialogId: targetDialogId };
    const requiresLocalLease = isDialogTurnRef(dialogRef);
    const blockLocalCli = (deps.platform ?? process.platform) === "win32" && requiresLocalLease;
    if (blockLocalCli && isCliProviderAgentConfig(normalizeConnectorLocalAgentConfig(agentConfig))) {
      throw new WindowsConnectorCliFencingUnsupportedError();
    }
    // Use the same predicates as the local transports: CLI subprocesses and
    // Cursor's inline workspace calls do not pass through adapter.executeTool.
    if (strictPermission && (
      isCliProviderAgentConfig(agentConfig) ||
      isCursorOAuthAgent({ apiKeyRef: asOptionalTrimmedString(agentConfig.apiKeyRef) })
    )) {
      throw new ConnectorWorkspaceError("workspace_execution_unsupported", "Provider cannot enforce strict workspace permissions.");
    }
    let connectorSharedStore: HybridRecordStore | undefined = deps.sharedStore;
    const acquireConnectorTurnIfNeeded = async (keepTurnActive = false): Promise<boolean> => {
      if (!requiresLocalLease) {
        return true;
      }
      let authority = deps.dialogTurnAuthority;
      if (!authority && deps.getDialogTurnAuthority) {
        authority = await deps.getDialogTurnAuthority({ env: effectiveRuntimeEnv });
      }
      if (!authority) {
        connectorSharedStore ??= await getOrCreateSharedStore({
          env: effectiveRuntimeEnv,
          cwd,
          fetchImpl,
        });
        authority = resolveLocalDialogTurnAuthority(connectorSharedStore);
      }
      connectorTurnAuthority = authority;
      const runId = sanitizeDialogTurnIdentifier(
        asOptionalTrimmedString(readField(payload, "runId")) ?? `conn-${requestId}`,
        "conn",
      );
      pendingReleaseFile = resolve(deps.pendingLeaseReleaseFilePath ?? join(
        resolveConnectorStateDir({ noloHome: effectiveRuntimeEnv.NOLO_HOME }), "connector-pending-lease-releases.json"));
      await recoverPendingLeaseReleases(authority, dialogRef, pendingReleaseFile);
      runAbortController.signal.throwIfAborted();
      const acquired = await acquireLocalDialogTurnLease({
        authority, dialogRef, runId, holder: `connector:${requestId}:${randomUUID()}`,
        holderKind: "connector", commandId: `commit-${runId}`,
      });
      if (!acquired.ok) {
        if (acquired.status === "busy") {
          stageTerminalResult({
            error: `Dialog is busy (activeRunId=${acquired.activeTurn.runId})`,
            errorCode: "dialog_busy",
            activeRunId: acquired.activeTurn.runId,
            activeTurn: acquired.activeTurn,
            dialogBusy: {
              dialogRef,
              dialogRevision: acquired.dialogRevision,
              activeRunId: acquired.activeTurn.runId,
              activeTurn: acquired.activeTurn,
            },
          });
          return false;
        }
        throw new Error(`Dialog turn rejected (${acquired.status})`);
      }
      connectorTurnLease = acquired.lease;
      if (keepTurnActive) connectorTurnLease.keepTurnActive = true;
      connectorTurnHeartbeat = startDialogTurnHeartbeat({
        authority,
        dialogRef,
        runToken: acquired.lease.runToken,
        intervalMs: deps.dialogTurnHeartbeatIntervalMs,
        onLeaseLost: () => runAbortController.abort(new Error("Local Connector dialog turn lease lost")),
      });
      if (keepTurnActive && connectorSharedStore &&
          resolveLocalDialogTurnAuthority(connectorSharedStore) === authority) {
        const dialogKey = `dialog-${targetUserId}-${targetDialogId}`;
        // A hybrid read can persist the remote header. Only do it on a local
        // miss under this store's own lease, after busy/namespace checks.
        if (!await connectorSharedStore.read(dialogKey, { remote: false })) {
          await connectorSharedStore.read(dialogKey);
          const state = await authority.getDialogTurnState({ dialogRef });
          if (!("ok" in state && state.ok) ||
              state.activeTurn?.runId !== acquired.activeTurn.runId ||
              state.activeTurn.holder !== acquired.activeTurn.holder ||
              state.activeTurn.startedAt !== acquired.activeTurn.startedAt) {
            throw new Error("Dialog turn lease lost during Connector header hydration");
          }
          connectorTurnLease.baseRevision = state.dialogRevision;
        }
      }
      return true;
    };
    let runContent = "";
    let runModel: string | undefined = (() => {
      const value = readField(agentConfig, "model");
      return typeof value === "string" ? value : undefined;
    })();
    let runTrace: unknown[] = [];
    let artifactCwd = cwd;
    let baseSha: string | null = null;
    const normalizedApiSource = asOptionalTrimmedString(agentConfig.apiSource)?.toLowerCase();
    const isLegacyCliAgentWithoutApiSource =
      normalizedApiSource !== "platform" &&
      normalizedApiSource !== "custom" &&
      !asOptionalTrimmedString(agentConfig.customProviderUrl) &&
      !asOptionalTrimmedString(agentConfig.provider) &&
      isCliProviderAgentConfig(agentConfig);
    if (normalizedApiSource === "cli" || isLegacyCliAgentWithoutApiSource) {
      if (!deps.buildConnectorCliPrompt) {
        throw new Error("buildConnectorCliPrompt is required for CLI connector runs.");
      }
      const runtimePermissionPolicy = !hasExplicitMachinePermissions(agentConfig)
        ? runtimeWorkspacePermissionPolicy(runtimePolicy, runtimeEnv, cwd)
        : null;
      const effectivePermissionPolicy = scopePermissionPolicyToRuntimeWorkspace(
        runtimePermissionPolicy ?? machinePermissionPolicy,
        runtimePolicy,
        cwd,
      );
      assertMachineRunAllowed(userInput, effectivePermissionPolicy);
      if (!(await acquireConnectorTurnIfNeeded())) {
        return;
      }
      runAbortController.signal.throwIfAborted();
      if (payload.stream === true && connectorTurnLease) {
        send(JSON.stringify({ type: "agent.run.accepted", requestId, dialogId: connectorTurnLease.dialogRef.dialogId }));
      }
      baseSha = await readConnectorGitHead(artifactCwd);
      runAbortController.signal.throwIfAborted();
      const providerRaw = readField(agentConfig, "cliProvider");
      const fallbackProvider = readField(agentConfig, "provider");
      const provider =
        asOptionalTrimmedString(providerRaw) ??
        asOptionalTrimmedString(fallbackProvider) ??
        "copilot";
      const finalProvider = provider.trim() || "copilot";
      const payloadAgentKey = readField(payload, "agentKey");
      const payloadRuntimeContext = readField(payload, "runtimeContext");
      const builtPrompt = deps.buildConnectorCliPrompt(agentConfig, userInput, {
        agentKey: typeof payloadAgentKey === "string" ? payloadAgentKey : "",
        runtimeContext: payloadRuntimeContext,
      }, effectivePermissionPolicy);
      const materializedPrompt = materializeLargeConnectorPrompt({
        prompt: builtPrompt,
        cwd,
        env: runtimeEnv,
        requestId,
        runtimePromptPage: readRuntimePromptPageMeta(parsed),
      });
      const runtimePromptPage = readRuntimePromptPageMeta(parsed);
      const startAt = Date.now();
      const progressBase = {
        provider: finalProvider,
        requestId,
        promptBytes: materializedPrompt.promptBytes,
        promptHash: materializedPrompt.promptHash,
        ...(materializedPrompt.promptRef ? { promptRef: materializedPrompt.promptRef } : {}),
        ...(runtimePromptPage?.dbKey ? { promptPageKey: runtimePromptPage.dbKey } : {}),
        ...(runtimePromptPage?.promptHash ? { promptPageHash: runtimePromptPage.promptHash } : {}),
        workspaceRoot: artifactCwd,
        workspaceKind: "current",
      };
      logConnectorRun("agent.run.cli.start", {
        requestId,
        agentKey: payloadAgentKey,
        provider: finalProvider,
        cwd,
        artifactCwd,
        timeout,
        promptBytes: materializedPrompt.promptBytes,
        promptHash: materializedPrompt.promptHash,
        promptRef: materializedPrompt.promptRef,
        promptPageKey: runtimePromptPage?.dbKey,
      });
      sendProgress({
        ...progressBase,
        message: "cli-started",
        updatedAt: startAt,
      });
      const heartbeat = setInterval(() => {
        sendProgress({
          ...progressBase,
          message: "cli-running",
          updatedAt: Date.now(),
        });
      }, 15_000);
      const effectiveRuntimeEnv = withForwardedUserAuthToken(runtimeEnv, parsed);
      const reasoningEffortRaw = readField(agentConfig, "reasoning_effort");
      const reasoningEffortFallback = readField(agentConfig, "reasoningEffort");
      const reasoningEffort =
        (typeof reasoningEffortRaw === "string" && reasoningEffortRaw) ||
        (typeof reasoningEffortFallback === "string" && reasoningEffortFallback) ||
        undefined;
      const modelValue = readField(agentConfig, "model");
      const cliEnv = {
        NOLO_SERVER:
          effectiveRuntimeEnv.NOLO_SERVER ||
          effectiveRuntimeEnv.NOLO_SERVER_URL ||
          effectiveRuntimeEnv.BASE_URL,
        NOLO_SERVER_URL:
          effectiveRuntimeEnv.NOLO_SERVER_URL ||
          effectiveRuntimeEnv.NOLO_SERVER ||
          effectiveRuntimeEnv.BASE_URL,
        BASE_URL:
          effectiveRuntimeEnv.BASE_URL ||
          effectiveRuntimeEnv.NOLO_SERVER ||
          effectiveRuntimeEnv.NOLO_SERVER_URL,
        AUTH_TOKEN:
          effectiveRuntimeEnv.AUTH_TOKEN ||
          effectiveRuntimeEnv.AUTH ||
          effectiveRuntimeEnv.NOLO_MACHINE_API_KEY,
        NOLO_MACHINE_API_KEY:
          effectiveRuntimeEnv.NOLO_MACHINE_API_KEY ||
          effectiveRuntimeEnv.AUTH_TOKEN ||
          effectiveRuntimeEnv.AUTH,
      };
      const emitCliDelta = (event: ConnectorRunStreamEvent) => {
        // Only send high-frequency token deltas when the server actually attached a foreground stream.
        if (payload.stream === true && !runAbortController.signal.aborted) {
          send(JSON.stringify({ type: "agent.run.delta", requestId, event }));
        }
      };
      const connectorDialogId =
        asOptionalTrimmedString(payload.continueDialogId) ??
        asOptionalTrimmedString(payload.dialogId);
      const userMcpToken =
        forwardedUserAuthToken(parsed) ||
        effectiveRuntimeEnv.AUTH_TOKEN ||
        effectiveRuntimeEnv.AUTH;
      const connectorAgentKeyStr = asOptionalTrimmedString(payloadAgentKey) || finalProvider;
      const connectorSkillsDir = materializeAcpAgentSkillsDir({
        agentKey: connectorAgentKeyStr,
        agentConfig,
        workspaceRoot: cwd,
        env: effectiveRuntimeEnv,
      });
      const toolFence = buildToolFenceFromPermissionPolicy(effectivePermissionPolicy);
      const interactiveApprovalEnabled =
        payload.stream === true &&
        (readField(payload, "interactiveApproval") === true ||
          readField(agentConfig, "interactiveApproval") === true);
      let onPermissionRequest: AcpPermissionHandler | undefined;
      if (interactiveApprovalEnabled) {
        const runPermissionGates = new Map<string, (decision: "approve" | "cancel") => void>();
        const entry = { sessionSignal, gates: runPermissionGates };
        pendingWsPermissionGates.set(requestId, entry);
        const cancelPendingGates = () => {
          for (const [gid, resolver] of runPermissionGates.entries()) {
            runPermissionGates.delete(gid);
            resolver("cancel");
          }
          if (pendingWsPermissionGates.get(requestId) === entry) {
            pendingWsPermissionGates.delete(requestId);
          }
        };
        runAbortController.signal.addEventListener("abort", cancelPendingGates, { once: true });
        cleanupPermissionGates = () => {
          runAbortController.signal.removeEventListener("abort", cancelPendingGates);
          cancelPendingGates();
        };
        onPermissionRequest = async (permReq: AcpPermissionRequest): Promise<AcpPermissionChoice> => {
          if (runAbortController.signal.aborted) return "cancel";
          const gateId = `ws-perm-${randomUUID()}`;
          const decision = await new Promise<"approve" | "cancel">((resolve) => {
            runPermissionGates.set(gateId, resolve);
            try {
              send(JSON.stringify({
                type: "agent.run.permission_request",
                requestId,
                gate: {
                  id: gateId,
                  title: permReq.title || `允许执行工具 ${permReq.toolName}`,
                  body: permReq.command || permReq.path || permReq.toolName,
                  toolName: permReq.toolName,
                },
              }));
            } catch {
              runPermissionGates.delete(gateId);
              resolve("cancel");
            }
          });
          return decision === "approve" ? "allow_once" : "cancel";
        };
      }
      const baseCliOptions = {
        signal: runAbortController.signal,
        model: typeof modelValue === "string" ? modelValue : undefined,
        timeout,
        cwd,
        yolo: interactiveApprovalEnabled ? false : true,
        ...(interactiveApprovalEnabled ? { interactiveApproval: true } : {}),
        ...(onPermissionRequest ? { onPermissionRequest } : {}),
        ...(toolFence ? { toolFence } : {}),
        ...(connectorSkillsDir ? { addDirs: [connectorSkillsDir] } : {}),
        ...(reasoningEffort ? { reasoningEffort: reasoningEffort as "low" | "medium" | "high" | "xhigh" | "max" | "ultra" } : {}),
        env: cliEnv,
        ...(cliEnv.NOLO_SERVER_URL && userMcpToken
          ? { autoNoloMcp: { serverUrl: cliEnv.NOLO_SERVER_URL, authToken: userMcpToken } }
          : {}),
        ...(connectorImageUrls.length > 0
          ? { imageInputs: connectorImageUrls.map((url) => ({ source: url })) }
          : {}),
        ...(connectorResourceInputs.length > 0
          ? { resourceInputs: connectorResourceInputs }
          : {}),
      };

      const isConnectorAcpCapable =
        isAcpCliProvider(finalProvider) &&
        (finalProvider === "agy"
          ? isAgyAcpEnabled(effectiveRuntimeEnv)
          : finalProvider === "gemini"
            ? isGeminiAcpEnabled(effectiveRuntimeEnv)
            : isProviderAcpEnabled(finalProvider, effectiveRuntimeEnv));
      const acpProvider: AcpCliProvider | undefined =
        isAcpCliProvider(finalProvider) ? finalProvider : undefined;

      const useConnectorAgyAcp =
        isConnectorAcpCapable &&
        Boolean(deps.executeAgyAcp) &&
        Boolean(connectorDialogId);
      const useConnectorAgyOneShot =
        !useConnectorAgyAcp &&
        isConnectorAcpCapable &&
        Boolean(deps.executeAgyAcpOneShot) &&
        isAgyAcpSharedDaemonEnabled(effectiveRuntimeEnv, acpProvider);
      const isConnectorClaudeCapable =
        finalProvider === "claude" && isClaudeStreamJsonEnabled(effectiveRuntimeEnv);
      const useConnectorClaudeStreamJson =
        isConnectorClaudeCapable &&
        Boolean(deps.executeClaudeStreamJson) &&
        Boolean(connectorDialogId);
      const useConnectorClaudeOneShot =
        !useConnectorClaudeStreamJson &&
        isConnectorClaudeCapable &&
        Boolean(deps.executeClaudeStreamJsonOneShot);
      const isConnectorCodexCapable =
        finalProvider === "codex" && isCodexAppServerEnabled(effectiveRuntimeEnv);
      const useConnectorCodexAppServer =
        isConnectorCodexCapable &&
        Boolean(deps.executeCodexAppServer) &&
        Boolean(connectorDialogId);
      const useConnectorCodexOneShot =
        !useConnectorCodexAppServer &&
        isConnectorCodexCapable &&
        Boolean(deps.executeCodexAppServerOneShot);
      const useConnectorAgyStreaming =
        !useConnectorAgyAcp &&
        !useConnectorAgyOneShot &&
        !useConnectorClaudeStreamJson &&
        !useConnectorClaudeOneShot &&
        !useConnectorCodexAppServer &&
        !useConnectorCodexOneShot &&
        (isAcpCliProvider(finalProvider) || finalProvider === "claude" || finalProvider === "codex") &&
        Boolean(deps.executeCliStreaming);

      let cliToolCallCount = 0;
      const onAgyToolEvent = (toolEvent: { type: string; toolCallId?: string; toolName?: string; summary?: string }) => {
        if (
          (toolEvent.type === "tool-call" ||
            toolEvent.type === "tool-result" ||
            toolEvent.type === "tool-error") &&
          toolEvent.toolCallId &&
          toolEvent.toolName
        ) {
          if (toolEvent.type === "tool-call") cliToolCallCount += 1;
          emitCliDelta({
            type: toolEvent.type,
            toolCallId: toolEvent.toolCallId,
            toolName: toolEvent.toolName,
          });
          sendProgress({
            ...progressBase,
            eventType: toolEvent.type,
            toolCallCount: cliToolCallCount,
            lastToolNames: [toolEvent.toolName],
            message: toolEvent.summary,
            updatedAt: Date.now(),
          });
        }
      };

      const connectorBidirectionalInput =
        asOptionalTrimmedString(userInput) ?? materializedPrompt.prompt;
      const connectorSystemPrompt = asOptionalTrimmedString(readField(agentConfig, "prompt"));
      const connectorBidirectionalCallbacks = {
        systemPrompt: connectorSystemPrompt,
        onChunk: (content: string) => emitCliDelta({ type: "text", content }),
        onThoughtChunk: (content: string) => emitCliDelta({ type: "reasoning", content }),
        onToolEvent: onAgyToolEvent,
      };

      const result = await (
        useConnectorAgyAcp && deps.executeAgyAcp && connectorDialogId
          ? deps.executeAgyAcp(
              `connector-acp:${connectorDialogId}:${connectorAgentKeyStr}:${cwd}`,
              connectorBidirectionalInput,
              {
                ...baseCliOptions,
                ...(acpProvider ? { acpProvider } : {}),
                ...connectorBidirectionalCallbacks,
              },
            )
          : useConnectorAgyOneShot && deps.executeAgyAcpOneShot
            ? deps.executeAgyAcpOneShot(
                connectorBidirectionalInput,
                {
                  ...baseCliOptions,
                  ...(acpProvider ? { acpProvider } : {}),
                  ...connectorBidirectionalCallbacks,
                },
              )
          : useConnectorClaudeStreamJson && deps.executeClaudeStreamJson && connectorDialogId
            ? deps.executeClaudeStreamJson(
                `connector-claude:${connectorDialogId}:${connectorAgentKeyStr}:${cwd}`,
                connectorBidirectionalInput,
                {
                  ...baseCliOptions,
                  ...connectorBidirectionalCallbacks,
                },
              )
          : useConnectorClaudeOneShot && deps.executeClaudeStreamJsonOneShot
            ? deps.executeClaudeStreamJsonOneShot(
                connectorBidirectionalInput,
                {
                  ...baseCliOptions,
                  ...connectorBidirectionalCallbacks,
                },
              )
          : useConnectorCodexAppServer && deps.executeCodexAppServer && connectorDialogId
            ? deps.executeCodexAppServer(
                `connector-codex:${connectorDialogId}:${connectorAgentKeyStr}:${cwd}`,
                connectorBidirectionalInput,
                {
                  ...baseCliOptions,
                  ...connectorBidirectionalCallbacks,
                },
              )
          : useConnectorCodexOneShot && deps.executeCodexAppServerOneShot
            ? deps.executeCodexAppServerOneShot(
                connectorBidirectionalInput,
                {
                  ...baseCliOptions,
                  ...connectorBidirectionalCallbacks,
                },
              )
          : useConnectorAgyStreaming && deps.executeCliStreaming
            ? deps.executeCliStreaming(finalProvider, materializedPrompt.prompt, {
                ...baseCliOptions,
                onChunk: (content) => emitCliDelta({ type: "text", content }),
              })
            : executeCli(finalProvider, materializedPrompt.prompt, baseCliOptions)
      ).finally(() => clearInterval(heartbeat));
      executionStopped = getExecutionStoppedPromise(result);
      logConnectorRun("agent.run.cli.result", {
        requestId,
        provider: finalProvider,
        elapsed: result.elapsed,
        outputBytes: byteLengthLocal(result.raw ?? result.text ?? ""),
      });
      runContent = result.text;
      const explicitModel = readField(agentConfig, "model");
      runModel = asOptionalTrimmedString(explicitModel) ?? finalProvider;
      runTrace = [
        {
          role: "assistant",
          content: result.text,
          ...("reasoningText" in result && typeof result.reasoningText === "string" && result.reasoningText
            ? { reasoning_content: result.reasoningText }
            : {}),
        },
      ];
      const artifacts = await collectConnectorRunArtifact({
        cwd: artifactCwd,
        baseSha,
        exitStatus: "completed",
      });
      const artifactProgress = buildArtifactProgress({
        artifacts,
        runtimePolicy,
        workspaceRoot: artifactCwd,
        workspaceKind: "current",
      });
      if (artifactProgress) sendProgress(artifactProgress);
      stageTerminalResult({
        result: {
          content: runContent,
          model: runModel,
          trace: runTrace,
          artifacts,
        },
      });
      return;
    }
    if (!strictPermission && !requestsLocalWorkspaceRuntime(runtimePolicy) && !isMachineBoundLocalCustomProvider(agentConfig)) {
      throw new Error("Connector can only execute non-CLI agents when runtimeToolPolicySnapshot requests a local workspace runtime.");
    }
    logConnectorRun("agent.run.local-runtime.start", {
      requestId,
      agentKey: readField(payload, "agentKey"),
      cwd,
      timeout,
      machineBoundLocalCustomProvider: isMachineBoundLocalCustomProvider(agentConfig),
      runtimePolicy: Boolean(runtimePolicy),
      ...summarizeAgentConfigForLogs(agentConfig),
    });
    if (strictPermission || payload.stream === true) {
      assertMachineRunAllowed(userInput, strictPermission ?? machinePermissionPolicy);
    }
    if (!(await acquireConnectorTurnIfNeeded(true))) {
      return;
    }
    runAbortController.signal.throwIfAborted();
    // A missing/invalid local dialog ref can still take the legacy result path,
    // but cannot certify admission without an actual lease.
    const streamLease = payload.stream === true ? connectorTurnLease : undefined;
    if (streamLease) {
      send(JSON.stringify({ type: "agent.run.accepted", requestId, dialogId: streamLease.dialogRef.dialogId }));
    }
    if (!strictPermission || strictPermission.allowFilesystemRead) {
      baseSha = await readConnectorGitHead(cwd, strictPermission ? { workspaceOnly: true } : undefined);
    }
    runAbortController.signal.throwIfAborted();
    const result = await runConnectorLocalRuntimeAgent({
      parsed,
      blockLocalCli,
      runtimeEnv: effectiveRuntimeEnv,
      cwd,
      fetchImpl,
      ...(strictPermission ? { strictPermission } : {}),
      ...(connectorTurnLease ? { dialogTurnLease: connectorTurnLease } : {}),
      ...(connectorSharedStore ? { sharedStore: connectorSharedStore } : {}),
      onProgress: sendProgress,
      ...(streamLease ? { onStreamEvent: (event: ConnectorRunStreamEvent) => {
        if (!runAbortController.signal.aborted) {
          send(JSON.stringify({ type: "agent.run.delta", requestId, event }));
        }
      } } : {}),
      abortSignal: runAbortController.signal,
    });
    executionStopped = getExecutionStoppedPromise(result);
    runContent = result.content;
    runModel = result.model;
    runTrace = result.trace ?? [];
    artifactCwd = strictPermission ? cwd : result.runtimeWorkspaceRoot ?? cwd;
    const artifacts = (!strictPermission || strictPermission.allowFilesystemRead) ? await collectConnectorRunArtifact({
      cwd: artifactCwd,
      baseSha,
      exitStatus: "completed",
      ...(strictPermission ? { workspaceOnly: true } : {}),
    }) : undefined;
    const artifactProgress = artifacts && buildArtifactProgress({
      artifacts,
      runtimePolicy,
      workspaceRoot: artifactCwd,
      workspaceKind: "current",
    });
    if (artifactProgress) sendProgress(artifactProgress);
    stageTerminalResult({
      result: {
        content: runContent,
        model: runModel,
        trace: runTrace,
        artifacts,
        // Preserve host facts across the JSON transport. In particular do not
        // turn missing stopReason into success for legacy local runtimes.
        stopReason: result.stopReason,
        pending: result.pending,
        hasPendingInteraction: result.hasPendingInteraction,
        handoff: result.handoff,
        error: result.error,
        errorMessage: result.errorMessage,
        runtimeProviderFailure: result.runtimeProviderFailure,
        emptyAssistantFallbackReason: result.emptyAssistantFallbackReason,
        usage: result.usage,
      },
    });
  } catch (error) {
    const errorStopped = getExecutionStoppedPromise(error);
    if (errorStopped) executionStopped = executionStopped
      ? Promise.all([executionStopped, errorStopped]).then(() => {}) : errorStopped;
    logConnectorRun("agent.run.error", {
      requestId,
      agentKey: readField(payload, "agentKey"),
      ...summarizeAgentConfigForLogs(agentConfig),
      errorName: error instanceof Error ? error.name : null,
      error: toErrorMessage(error),
    });
    // If this run ended because our own controller was aborted (via
    // agent.run.cancel), flag the result so the server distinguishes a
    // user cancellation from a genuine runtime error.
    const cancelled = runAbortController.signal.aborted;
    stageTerminalResult({
      error: toErrorMessage(error),
      ...(error instanceof ConnectorWorkspaceError ? { errorCode: error.code } : {}),
      ...(error instanceof WindowsConnectorCliFencingUnsupportedError ? { ok: false, errorCode: error.code } : {}),
      ...(error instanceof DialogTurnBusyError
        ? {
            errorCode: error.errorCode,
            activeRunId: error.activeTurn.runId,
            activeTurn: error.activeTurn,
            dialogBusy: {
              dialogRef: error.dialogRef,
              dialogRevision: error.dialogRevision,
              activeRunId: error.activeTurn.runId,
              activeTurn: error.activeTurn,
            },
          }
        : {}),
      ...(cancelled ? { cancelled: true } : {}),
    });
  } finally {
    try {
      connectorTurnHeartbeat?.stop();
      const authority = connectorTurnAuthority;
      const lease = connectorTurnLease;
      if (lease && authority) {
        const release = () => releaseConnectorTurnLeaseWithRecovery(authority, lease);
        const reportReleaseError = (error: unknown) =>
          logConnectorRun("agent.run.settlement.error", { requestId, error: toErrorMessage(error) });
        if (executionStopped) {
          // This handler may outlive neither the WS nor its request; the fence does.
          void executionStopped.then(release).catch(reportReleaseError);
        } else {
          try { await release(); }
          catch (error) {
            reportReleaseError(error);
            stageTerminalResult({
              ok: false,
              error: "Failed to release the local Connector dialog turn lease after 3 attempts",
              errorCode: "connector_local_turn_release_failed",
            });
          }
        }
      }
      if (terminalMessage !== undefined) send(terminalMessage);
    } finally {
      cleanupPermissionGates?.();
      sessionSignal?.removeEventListener("abort", abortRunOnDisconnect);
      // A later run may already have reused this requestId.
      if (activeRunAbortControllers.get(requestId) === activeRun) {
        activeRunAbortControllers.delete(requestId);
      }
    }
  }
}

// Local helper kept in this file for now: byteLength (used by the
// CLI-result log). Record detection uses core/isRecord.

function byteLengthLocal(value: string) {
  return Buffer.byteLength(value, "utf8");
}

function readField(record: unknown, key: string): unknown {
  if (!isRecord(record)) return undefined;
  return record[key];
}
