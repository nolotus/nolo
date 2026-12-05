// 文件路径: app/hooks/deleteDbKey.ts

import {
    isDialogKey,
    isPageKey,
    isTableMetaKey,
    isFileKey,
    isAgentKey,
    isAppKey,
    isTaskKey,
} from "database/keys";
import { deleteDialog } from "chat/dialog/dialogSlice";
import { deleteTable } from "render/table/tableStore";
import {
  deleteContentFromSpace,
} from "create/space/content/contentThunks";
import { getAllMemberSpaces } from "create/space/spaceMembershipStore";
import { read, remove, selectById } from "database/dbSlice";
import { selectIdentityUserId } from "identity/selectors";
import { resolveDeleteOwnershipGuard } from "./deleteOwnershipGuard";
import { probeRemoteRecordPresence } from "./deleteRemoteRecordPresence";
import { getRuntimeServerContext } from "database/runtimeServerContext";
import { asNonEmptyStringArray } from "core/stringArray";
import type { AppDispatch } from "app/store";
import type { RootState } from "app/store";
import {
    deleteAgentLocalCredentialRef,
    extractAgentLocalCredentialRef,
    isPublicAgentProjectionKey,
} from "../../agent-runtime/deleteAgentLocalCredential";
import { selectRuntimeSnapshot } from "app/stateViews/runtime";
import { emitUserDataUpdated } from "database/userDataEvents";
import { deleteServerSyncedCredential } from "../../ai/chat/agentCredentialSyncClient";

export type DeleteDbKeyInput =
    | string
    | {
        contentKey?: unknown;
        dbKey?: unknown;
        key?: unknown;
        serverOrigin?: unknown;
        preferredServerOrigin?: unknown;
        spaceId?: unknown;
        includeAttachments?: unknown;
    };

type ResolvedDeleteInput = {
    contentKey: string;
    preferredServerOrigin?: string;
    inputSpaceId?: string | null;
    includeAttachments?: boolean;
};

/**
 * Authoritative entity delete (tombstone + server remove).
 * Space reference detach is a separate step in deleteDbKey and must not clear
 * global Agent credentials by itself.
 */
const performDirectDelete = async (
    dispatch: AppDispatch,
    getState: () => RootState,
    contentKey: string,
    preferredServerOrigin?: string,
    includeAttachments?: boolean
): Promise<void> => {
    if (isDialogKey(contentKey)) {
        await (dispatch as any)(
            deleteDialog({ dialogKey: contentKey, includeAttachments })
        ).unwrap();
        return;
    }

    if (isTableMetaKey(contentKey)) {
        // Table commands resolve to an action with unwrap; the dispatch Promise itself
        // is not an RTK createAsyncThunk promise and has no unwrap method.
        const result = await dispatch(deleteTable({ dbKey: contentKey }));
        await result.unwrap();
        return;
    }

    if (isAgentKey(contentKey)) {
        // Peek credentialRef before DB delete — never read secrets; never use OAuth apiKeyRef.
        let credentialRef: string | null = null;
        let credentialSynced = false;
        // Prefer Redux when warm; cold cache (list/deep-link) falls back to existing DB read.
        if (!isPublicAgentProjectionKey(contentKey)) {
            try {
                let record: unknown = selectById(getState() as any, contentKey);
                if (!record) {
                    try {
                        record = await (dispatch as any)(
                            read({
                                dbKey: contentKey,
                                preferredServerOrigin,
                            })
                        ).unwrap();
                    } catch {
                        record = null;
                    }
                }
                credentialRef = extractAgentLocalCredentialRef(record);
                if (record && typeof record === "object" && "credentialSynced" in record) {
                    credentialSynced = (record as { credentialSynced?: unknown }).credentialSynced === true;
                }
            } catch {
                credentialRef = null;
            }
        }

        // Order: DB/tombstone first. Broker cleanup only after success so a DB failure
        // never leaves a live Agent without its local key.
        await (dispatch as any)(
            remove({
                dbKey: contentKey,
                preferredServerOrigin,
            })
        ).unwrap();

        if (credentialRef) {
            const cleanup = await deleteAgentLocalCredentialRef(credentialRef);
            if (!cleanup.deleted && "warning" in cleanup) {
                // Sanitized: no ref/secret. Do not resurrect DB; keep delete API success.
                console.warn(
                    "[deleteDbKey] local API credential cleanup failed after agent delete:",
                    cleanup.warning
                );
            }
        }

        // Server sync cleanup: best-effort, never blocks agent deletion.
        if (credentialRef && credentialSynced) {
            try {
                const { currentServer, currentToken } = selectRuntimeSnapshot(
                    getState() as any,
                );
                if (currentServer && currentToken) {
                    await deleteServerSyncedCredential(
                        { currentServer, authToken: currentToken },
                        credentialRef,
                    );
                }
            } catch {
                // Network cleanup failure is non-fatal; server entry may linger.
            }
        }
        return;
    }

    if (
        isAppKey(contentKey) ||
        isPageKey(contentKey) ||
        isFileKey(contentKey) ||
        isTaskKey(contentKey)
    ) {
        await (dispatch as any)(
            remove({
                dbKey: contentKey,
                preferredServerOrigin,
            })
        ).unwrap();
    }
};

const resolveDeleteInput = (input: DeleteDbKeyInput): ResolvedDeleteInput => {
    if (typeof input === "string" && input.trim()) {
        return { contentKey: input };
    }

    if (input && typeof input === "object") {
        const candidates = [input.contentKey, input.dbKey, input.key];
        const preferredServerOrigin = asNonEmptyStringArray([
            input.preferredServerOrigin,
            input.serverOrigin,
        ])[0];
        const inputSpaceId =
            typeof input.spaceId === "string" && input.spaceId.trim().length > 0
                ? input.spaceId
                : null;
        const includeAttachments = input.includeAttachments === true;
        for (const candidate of candidates) {
            if (typeof candidate === "string" && candidate.trim()) {
                return {
                    contentKey: candidate,
                    preferredServerOrigin,
                    inputSpaceId,
                    includeAttachments,
                };
            }
        }
    }

    throw new Error("Invalid delete key");
};

const extractDeleteErrorMessage = (
    error: unknown,
    seen = new Set<object>(),
    depth = 0
): string | null => {
    if (depth > 8) {
        return null;
    }

    if (error instanceof Error && error.message.trim()) {
        return error.message;
    }

    if (typeof error === "string" && error.trim()) {
        return error;
    }

    if (!error || typeof error !== "object") {
        return null;
    }

    if (seen.has(error)) {
        return null;
    }

    seen.add(error);

    const record = error as Record<string, unknown>;
    const directKeys = ["message", "error", "detail", "title"] as const;
    for (const key of directKeys) {
        const value = record[key];
        if (typeof value === "string" && value.trim()) {
            return value;
        }
    }

    const nestedKeys = ["payload", "data", "cause"] as const;
    for (const key of nestedKeys) {
        const message = extractDeleteErrorMessage(record[key], seen, depth + 1);
        if (message) {
            return message;
        }
    }

    if (Array.isArray(record.errors)) {
        const messages = record.errors
            .map((item) => extractDeleteErrorMessage(item, seen, depth + 1))
            .filter((item): item is string => Boolean(item));
        if (messages.length > 0) {
            return messages.join("\n");
        }
    }

    try {
        const serialized = JSON.stringify(error);
        if (serialized && serialized !== "{}") {
            return serialized;
        }
    } catch {
        return null;
    }

    return null;
};

export const getDeleteErrorMessage = (
    error: unknown,
    fallback = "Delete failed"
): string => {
    return extractDeleteErrorMessage(error) ?? fallback;
};

const normalizeDeleteError = (error: unknown): Error => {
    if (error instanceof Error && error.message.trim()) {
        return error;
    }

    return new Error(getDeleteErrorMessage(error));
};

/**
 * 根据 db key 删除对应资源，并同步移除 space 中的引用
 */
export const deleteDbKey =
    (input: DeleteDbKeyInput, spaceId?: string | null, options?: { requireOwnership?: boolean }) =>
        async (dispatch: AppDispatch, getState: () => RootState): Promise<boolean> => {
            try {
                const {
                    contentKey,
                    preferredServerOrigin,
                    inputSpaceId,
                    includeAttachments,
                } = resolveDeleteInput(input);
                // 执行端归属复核（opt-in，侧栏行删除路径启用）：UI 门控不是权限边界，
                // 这里再用实际实体 owner 复核一次——空间管理员不得经此删除他人实体。
                if (options?.requireOwnership) {
                    const state = getState();
                    let ownedRecord: any = selectById(state as any, contentKey);
                    if (!ownedRecord) {
                        try {
                            ownedRecord = await (dispatch as any)(
                                read({ dbKey: contentKey, preferredServerOrigin })
                            ).unwrap();
                        } catch {
                            // 读不到记录即归属未知，严格路径不放行删除；允许稍后重试。
                            ownedRecord = null;
                        }
                    }
                    const actorUserId = selectIdentityUserId(state as any);
                    let verdict = resolveDeleteOwnershipGuard({
                        ownerId:
                            ownedRecord?.userId ?? ownedRecord?.ownerId,
                        actorUserId,
                        recordLoaded: Boolean(ownedRecord),
                    });
                    if (verdict === "unknown" && actorUserId) {
                        // 记录读不到 / 没有 owner 字段：本地 read 的失败无法区分「实体已经
                        // 不存在（只剩残留投影）」和「网络失败，实体可能还在」。后者不能放行
                        // ——remove 会先写本地 tombstone 再后台同步远端删除，服务端 403 回滚
                        // 不了这些本地副作用。所以回到服务端要一个明确答复。
                        const { remoteServers, currentToken } = getRuntimeServerContext(
                            state as any,
                            preferredServerOrigin
                        );
                        const presence = await probeRemoteRecordPresence({
                            dbKey: contentKey,
                            servers: remoteServers,
                            token: currentToken,
                        });
                        if (presence.status === "present") {
                            // 服务端还有正文：用它记录的 owner 重新复核。
                            const remoteRecord: any = presence.record;
                            verdict = resolveDeleteOwnershipGuard({
                                ownerId:
                                    remoteRecord?.userId ?? remoteRecord?.ownerId,
                                actorUserId,
                                recordLoaded: true,
                            });
                        } else if (presence.status === "absent") {
                            // 所有探测服务器都明确说「没有这条记录」：不存在可被越权的远端
                            // 实体，本地残留投影可以清理。
                            verdict = "allow";
                        }
                    }
                    if (verdict === "deny") {
                        throw new Error("无权删除他人内容");
                    }
                    if (verdict !== "allow") {
                        throw new Error("无法验证内容所有权，未删除（可稍后重试）");
                    }
                }
                let cachedRecordForSpace: { spaceId?: unknown } | undefined;
                try {
                    const currentState = getState() as any;
                    if (currentState && (currentState.db || currentState.entities)) {
                        cachedRecordForSpace = selectById(currentState, contentKey) as
                            | { spaceId?: unknown }
                            | undefined;
                    }
                } catch {
                    cachedRecordForSpace = undefined;
                }
                const cachedSpaceId =
                    typeof cachedRecordForSpace?.spaceId === "string" &&
                    cachedRecordForSpace.spaceId.trim().length > 0
                        ? cachedRecordForSpace.spaceId.trim()
                        : null;
                const effectiveSpaceId =
                    typeof spaceId === "string" && spaceId.trim().length > 0
                        ? spaceId
                        : inputSpaceId ?? cachedSpaceId;
                // 1. 始终先执行实体的直接删除（写 tombstone + 尝试服务器删除）
                // 无论 space 操作结果如何，实体都必须被标记为已删除，
                // 否则 deleteContentFromSpace 成功但跳过实体删除时，
                // 远端活记录会在下一次 merge 时回流。
                // Agent local credentialRef is cleared only on this authoritative path
                // (after successful remove) — not when merely detaching a Space reference.
                await performDirectDelete(
                    dispatch,
                    getState,
                    contentKey,
                    preferredServerOrigin,
                    includeAttachments
                );

                // 2. 如果有 spaceId，先完成本地 space 引用清理，再返回给 UI。
                // 这仍然是 local-first 语义：
                // - 实体 tombstone 已先写入
                // - space.contents 的本地 patch 也要在导航前落稳
                // 但不要求等待远端强一致。
                // Space unlink alone must never delete per-Agent broker secrets.
                const spaceIds = isAppKey(contentKey)
                    ? new Set([
                        effectiveSpaceId,
                        ...getAllMemberSpaces().map((space) => space.spaceId),
                    ])
                    : new Set([effectiveSpaceId]);
                await Promise.all(
                    [...spaceIds]
                        .filter((spaceId): spaceId is string => Boolean(spaceId))
                        .map((spaceId) =>
                            (dispatch as any)(
                                (deleteContentFromSpace as any)({
                                    contentKey,
                                    spaceId,
                                    skipEntityDelete: true,
                                    ...(preferredServerOrigin
                                        ? { sourceServerOrigin: preferredServerOrigin }
                                        : {}),
                                }),
                            ).unwrap().catch((err: unknown) => {
                                console.warn("[deleteDbKey] space cleanup failed (entity already tombstoned):", err);
                            }),
                        ),
                );

                emitUserDataUpdated({ deletedDbKey: contentKey });

                // 3. 返回值：让上层可以 await
                return true;
            } catch (error) {
                throw normalizeDeleteError(error);
            }
        };
