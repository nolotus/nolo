const differenceInMinutes = (later: Date, earlier: Date): number =>
  Math.trunc((later.getTime() - earlier.getTime()) / 60_000);

export const TITLE_UPDATE_INTERVAL_MINUTES = 30;

const FORCE_UPDATE_FOR_TEST = false;

export interface TitleUpdateMeta {
  titleSource?: unknown;
  titleUpdatedAt?: unknown;
}

const parseDateValue = (value: unknown): Date | null => {
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};

export const shouldUpdateTitle = (
  createdAt?: string,
  lastUpdatedAt?: string,
  now = new Date(),
  meta?: TitleUpdateMeta
): boolean => {
  if (FORCE_UPDATE_FOR_TEST) return true;

  // 手动标题永不覆盖。
  if (meta?.titleSource === "manual") return false;

  // 已有自动/生成标题时按 titleUpdatedAt 节流（30 分钟），避免前 30 分钟内每轮重复调用标题 LLM。
  if (meta?.titleSource === "auto" || meta?.titleSource === "generated") {
    const titleUpdated = parseDateValue(meta.titleUpdatedAt);
    if (!titleUpdated) return false;
    return differenceInMinutes(now, titleUpdated) >= TITLE_UPDATE_INTERVAL_MINUTES;
  }

  const lastUpdate = lastUpdatedAt ? new Date(lastUpdatedAt) : null;
  const creation = createdAt ? new Date(createdAt) : null;

  if (
    !lastUpdate ||
    !creation ||
    Number.isNaN(lastUpdate.getTime()) ||
    Number.isNaN(creation.getTime())
  ) {
    return true;
  }

  return (
    differenceInMinutes(now, creation) <= TITLE_UPDATE_INTERVAL_MINUTES ||
    differenceInMinutes(now, lastUpdate) >= TITLE_UPDATE_INTERVAL_MINUTES
  );
};
