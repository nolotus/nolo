import { asTrimmedString } from "core/trimmedString";
import { shareApi } from "./link";
import type { ShareSummary } from "./types";

const DEFAULT_OWNER_SHARES_PAGE_SIZE = 200;

interface OwnerSharesPage {
  data: ShareSummary[];
  nextCursor?: string;
}

export const mergeOwnerShares = (shares: ShareSummary[]): ShareSummary[] => {
  const shareByToken = new Map<string, ShareSummary>();

  shares.forEach((share) => {
    const token = asTrimmedString(share?.token);
    if (!token) return;

    const previous = shareByToken.get(token);
    if (!previous || share.createdAt >= previous.createdAt) {
      shareByToken.set(token, share);
    }
  });

  return Array.from(shareByToken.values()).sort((left, right) => right.createdAt - left.createdAt);
};

const fetchOwnerSharesPage = async ({
  server,
  userId,
  token,
  cursor,
  pageSize,
  includeCoverImage,
}: {
  server: string;
  userId: string;
  token: string;
  cursor?: string;
  pageSize: number;
  includeCoverImage: boolean;
}): Promise<OwnerSharesPage> => {
  const params = new URLSearchParams({
    limit: String(pageSize),
  });
  if (!includeCoverImage) {
    params.set("coverImage", "0");
  }
  if (cursor) {
    params.set("cursor", cursor);
  }

  const res = await fetch(shareApi.owner(server, userId, params), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`[owner shares] ${server} responded ${res.status}`);
  }

  const json = await res.json();
  return {
    data: Array.isArray(json.data) ? (json.data as ShareSummary[]) : [],
    nextCursor:
      typeof json.nextCursor === "string" && json.nextCursor.trim().length > 0
        ? json.nextCursor
        : undefined,
  };
};

const fetchAllOwnerSharesFromServer = async ({
  server,
  userId,
  token,
  pageSize,
  includeCoverImage,
}: {
  server: string;
  userId: string;
  token: string;
  pageSize: number;
  includeCoverImage: boolean;
}): Promise<ShareSummary[]> => {
  const collected: ShareSummary[] = [];
  let cursor: string | undefined;

  for (;;) {
    const page = await fetchOwnerSharesPage({
      server,
      userId,
      token,
      cursor,
      pageSize,
      includeCoverImage,
    });
    collected.push(...page.data);
    if (!page.nextCursor || page.data.length === 0) {
      return collected;
    }
    cursor = page.nextCursor;
  }
};

export const loadOwnerSharesAcrossServers = async ({
  currentServer,
  servers,
  userId,
  token,
  pageSize = DEFAULT_OWNER_SHARES_PAGE_SIZE,
  includeCoverImage = true,
}: {
  currentServer?: string;
  servers?: string[];
  userId: string;
  token: string;
  pageSize?: number;
  includeCoverImage?: boolean;
}): Promise<ShareSummary[]> => {
  const targetServer =
    asTrimmedString(currentServer) ||
    (Array.isArray(servers) ? servers.map((server) => asTrimmedString(server)).find(Boolean) ?? "" : "");

  if (!targetServer) {
    return [];
  }

  const shares = await fetchAllOwnerSharesFromServer({
    server: targetServer,
    userId,
    token,
    pageSize,
    includeCoverImage,
  });

  return mergeOwnerShares(shares);
};
