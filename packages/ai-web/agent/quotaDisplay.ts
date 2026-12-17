import {
  parseQuotaWindowScope,
  selectQuotaWindowsForModel,
  type AgentQuota,
  type QuotaWindow,
} from "ai/agent/quotaSnapshot";
import { defaultQuotaLabelTranslator, type QuotaLabelTranslator } from "./quotaLabelTranslation";

const WINDOW_LABELS = [
  { period: "5h", key: "quota.period.fiveHours", label: "5 小时" },
  { period: "daily", key: "quota.period.daily", label: "每日" },
  { period: "7d", key: "quota.period.weekly", label: "每周" },
  { period: "weekly", key: "quota.period.weekly", label: "每周" },
  { period: "monthly", key: "quota.period.monthly", label: "每月" },
] as const;

export function pickDisplayWindows(
  quota: AgentQuota | undefined,
  now = Date.now(),
  model?: string | null,
  translate: QuotaLabelTranslator = defaultQuotaLabelTranslator,
): Array<{ label: string; window: QuotaWindow }> {
  // 与徽章/TUI/RN 共用同一个窗口选择（剔过期 + 按模型族），避免同一份快照
  // 在面板里显示另一个端已经不再显示的历史读数。
  const windows = selectQuotaWindowsForModel(quota, now, model);
  if (windows.length === 0) return [];
  const out: Array<{ label: string; window: QuotaWindow }> = [];
  const seenKeys = new Set<string>();
  for (const { period, key, label } of WINDOW_LABELS) {
    if (seenKeys.has(key)) continue;
    const window = windows.find(
      (w) =>
        parseQuotaWindowScope(w.scope).period.trim().toLowerCase() === period &&
        typeof w.utilization === "number" &&
        Number.isFinite(w.utilization),
    );
    if (window) {
      seenKeys.add(key);
      out.push({ label: translate(key, label), window });
    }
  }
  return out;
}

export function computeQuotaRemainingPercent(utilization: number | undefined): number {
  const used = typeof utilization === "number" && Number.isFinite(utilization) ? utilization : 0;
  return Math.min(100, Math.max(0, Math.round((1 - used) * 100)));
}
