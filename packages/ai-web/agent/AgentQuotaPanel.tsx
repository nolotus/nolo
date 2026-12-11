// AgentQuotaPanel — Agent 详情页的订阅额度面板（5h / 周窗口）。
// 数据来自 POST /api/agents/quota/refresh（服务端主动探测并落库），失败静默回退到
// agent.quota 快照。
//
// 「哪些 agent 有额度」的唯一事实来源是服务端探测（subscriptionQuotaProbe：kimi/glm/
// mistral 订阅 + claude/codex/antigravity/devin/cursor OAuth，以及上游响应头带来的被动
// 快照）。这里刻意不维护前端白名单——历史上它含 xai（后端不支持）却漏了
// devin/codex/kimi/glm/mistral，两份名单一旦分叉就静默出错。
// 于是：拿得到窗口就渲染，拿不到就整块不渲染。
import { useEffect, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import * as stylex from "@stylexjs/stylex";
import { Gauge as LuGauge } from "lucide-react";
import { parseQuotaWindowScope, selectQuotaWindowsForModel, type AgentQuota, type QuotaWindow } from "ai/agent/quotaSnapshot";
import { agentPageStyles as styles } from "./agentPageStyles";
// 口径来源标签：面板显示的是「我们探测到的上游接口」，不是官方用量页面的镜像。
// 两者刷新时机/统计窗口/是否含子功能额度都可能不同，直接对比会误判成"显示错误"。
// 纯映射逻辑放在 quotaProvenance.ts（可单测，见 quotaProvenance.test.ts）。
import { describeQuotaProvenance, formatProbeAge } from "./quotaProvenance";
import { QUOTA_RESET_TICK_MS, formatResetLine } from "./quotaResetLabels";

type Props = {
  agentKey: string;
  serverOrigin: string;
  authToken: string;
  initialQuota?: AgentQuota;
  /** 用于按模型族挑窗口（antigravity 的 gemini 族与 3p 族是两套额度）。 */
  model?: string | null;
  /** Dialog cards consume existing snapshots only; no per-card provider probes. */
  snapshotOnly?: boolean;
};

const WINDOW_LABELS = [
  { period: "5h", key: "quota.period.fiveHours", label: "5 小时" },
  { period: "daily", key: "quota.period.daily", label: "每日" },
  { period: "7d", key: "quota.period.weekly", label: "每周" },
  { period: "weekly", key: "quota.period.weekly", label: "每周" },
  { period: "monthly", key: "quota.period.monthly", label: "每月" },
];

// 口径来源标签的再导出（import 已在文件顶部）。
export { describeQuotaProvenance, formatProbeAge };

export function pickDisplayWindows(
  quota: AgentQuota | undefined,
  now = Date.now(),
  model?: string | null,
  translate: (key: string, fallback: string) => string = (_key, fallback) => fallback,
): Array<{ label: string; window: QuotaWindow }> {
  // 与徽章/TUI/RN 共用同一个窗口选择（剔过期 + 按模型族），避免同一份快照
  // 在面板里显示另一个端已经不再显示的历史读数。
  const windows = selectQuotaWindowsForModel(quota, now, model);
  if (windows.length === 0) return [];
  const out: Array<{ label: string; window: QuotaWindow }> = [];
  for (const { period, key, label } of WINDOW_LABELS) {
    const window = windows.find(
      (w) => parseQuotaWindowScope(w.scope).period.trim().toLowerCase() === period && typeof w.utilization === "number",
    );
    if (window) out.push({ label: translate(key, label), window });
  }
  return out;
}

export function AgentQuotaPanel({
  agentKey,
  serverOrigin,
  authToken,
  initialQuota,
  model,
  snapshotOnly = false,
}: Props) {
  const { t } = useTranslation("ai");
  const [quota, setQuota] = useState<AgentQuota | undefined>(initialQuota);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!snapshotOnly) return;
    setQuota(initialQuota);
    setNow(Date.now());
  }, [agentKey, initialQuota, snapshotOnly]);

  useEffect(() => {
    if (snapshotOnly) return;
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${serverOrigin}/api/agents/quota/refresh`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ agentKeys: [agentKey] }),
          signal: ctrl.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { quotas?: Record<string, AgentQuota> };
        const next = data?.quotas?.[agentKey];
        if (next) {
          setQuota(next);
          // 探测到的快照是"此刻"的，倒计时的基准也一起对齐。
          setNow(Date.now());
        }
      } catch {
        // 额度是展示增强：失败静默，保留已有快照。
      }
    })();
    return () => ctrl.abort();
  }, [agentKey, serverOrigin, authToken, snapshotOnly]);

  const rows = pickDisplayWindows(quota, now, model, t);
  // 只有「尚未到期」的复位时刻才需要走表：已过期的 resetAt 不该让定时器一直空转
  // 重渲染（review MEDIUM，2026-10-09）。
  const hasActiveResetClock = rows.some(
    (row) =>
      typeof row.window.resetAt === "number" &&
      Number.isFinite(row.window.resetAt) &&
      row.window.resetAt > now,
  );

  useEffect(() => {
    if (!hasActiveResetClock) return;
    const id = setInterval(() => setNow(Date.now()), QUOTA_RESET_TICK_MS);
    return () => clearInterval(id);
  }, [hasActiveResetClock]);

  // 服务端不支持探测 / 探测不到窗口：整块不渲染，不留"额度暂不可用"的噪音提示。
  if (rows.length === 0) return null;

  return (
    <section {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.abilityProofHeading)}>
        <LuGauge size={15} aria-hidden="true" />
        <span>{t("quota.title", "订阅额度")}</span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {rows.map(({ label, window }) => {
          const used = Number.isFinite(window.utilization)
            ? (window.utilization as number)
            : 0;
          const remaining = Math.min(100, Math.max(0, Math.round((1 - used) * 100)));
          const color =
            remaining <= 10
              ? "var(--error, #e5484d)"
              : remaining <= 30
                ? "var(--warning, #f5a524)"
                : "var(--primary, #3b82f6)";
          const reset = formatResetLine(window.resetAt, now, t);
          const remainingLabel = t("quota.remaining", "剩余 {{percent}}%", { percent: remaining });
          return (
            <div key={window.scope} aria-label={t("quota.windowAriaLabel", "{{label}}额度{{remaining}}", { label, remaining: remainingLabel })}>
              <div
                style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}
              >
                <span>{label}</span>
                <strong>{remainingLabel}</strong>
              </div>
              <div
                style={{
                  height: 6,
                  borderRadius: 3,
                  background: "var(--backgroundTertiary, rgba(128,128,128,.2))",
                  marginTop: 4,
                }}
              >
                <div
                  style={{
                    width: `${remaining}%`,
                    height: "100%",
                    borderRadius: 3,
                    background: color,
                  }}
                />
              </div>
              {reset ? (
                <div
                  style={{ fontSize: 11, color: "var(--textTertiary)", marginTop: 2 }}
                >
                  {reset}
                </div>
              ) : null}
              {/* 口径来源 + 探测时刻：面板读的是我们主动探测的上游接口，
                  不是 chatgpt.com/settings/usage 等官方页面的镜像（刷新时机、
                  统计窗口、是否含子功能额度都可能不同）。 */}
              <div
                style={{ fontSize: 11, color: "var(--textTertiary)", marginTop: 2 }}
                title={t(
                  "quota.snapshotTooltip",
                  "时间表示整份快照的探测时刻，不是各窗口的独立观测时刻。数据来自平台对上游额度接口的主动探测，与官方用量页面的口径和刷新时机可能不同。",
                )}
              >
                {describeQuotaProvenance(window.source, t)} ·{" "}
                {/* 窗口自身没有观测时刻，所有窗口共用快照的 observedAt：
                    明确标为「快照」，完整口径见 title，别让混合龄窗口读成各自刚刚探测（LOW-4）。 */}
                {t("quota.snapshotAge", "快照 · {{age}}", { age: formatProbeAge(quota?.observedAt, now, t) })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default AgentQuotaPanel;
