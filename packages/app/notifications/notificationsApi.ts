import {
  NOTIFICATION_LIMIT,
  type NotificationRecord,
  type NotificationsBatchAction,
  type NotificationsBatchMutationInput,
} from "./model";

export interface NotificationsBatchMutationResult {
  ok: boolean;
  action: NotificationsBatchAction;
  updatedCount: number;
  updatedIds: string[];
}

export async function fetchRemoteNotificationsApi({
  serverOrigin,
  token,
  limit = NOTIFICATION_LIMIT,
  includeArchived = false,
}: {
  serverOrigin: string;
  token?: string;
  limit?: number;
  includeArchived?: boolean;
}): Promise<NotificationRecord[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (includeArchived) {
    params.set("includeArchived", "1");
  }
  const response = await fetch(`${serverOrigin}/api/notifications?${params.toString()}`, {
    headers: {
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      return [];
    }
    throw new Error(`Failed to load notifications from ${serverOrigin}`);
  }
  const json = (await response.json()) as { data?: NotificationRecord[] };
  return Array.isArray(json.data)
    ? json.data.map((record) => ({ ...record, serverOrigin }))
    : [];
}

export async function mutateNotificationsBatchApi({
  serverOrigin,
  token,
  input,
}: {
  serverOrigin: string;
  token?: string;
  input: NotificationsBatchMutationInput;
}): Promise<NotificationsBatchMutationResult> {
  const response = await fetch(`${serverOrigin}/api/notifications/batch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error(`Failed to mutate notifications (${response.status})`);
  }
  return (await response.json()) as NotificationsBatchMutationResult;
}
