import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import React, { useCallback, useEffect, useState } from "react";
import {
  Globe as LuGlobe,
  Trash2 as LuTrash2,
  Plus as LuPlus,
  Loader as LuLoader,
  ExternalLink as LuExternalLink,
  Copy as LuCopy,
  Check as LuCheck,
  Cloud as LuCloud,
  ChevronDown as LuChevronDown,
  ChevronUp as LuChevronUp,
  RefreshCw as LuRefreshCw,
} from "lucide-react";
import { useTranslation } from "app/i18n/react";
import type { CustomDomain, DomainDnsVerification } from "app/types/appSummary";
import type {
  CloudflareDnsConfigResult,
  CloudflareDomainConnection,
} from "app/hooks/useMyApps";
import "./DomainBindingPanel.css";

interface DomainBindingPanelProps {
  appId: string;
  onBind: (
    appId: string,
    hostname: string
  ) => Promise<{
    ok: boolean;
    url?: string;
    error?: string;
    code?: string;
    mode?: string;
    pendingDns?: boolean;
    dnsVerification?: DomainDnsVerification;
    aRecords?: string[];
    cnameTargets?: string[];
  }>;
  onUnbind: (appId: string, hostname: string) => Promise<{ ok: boolean; error?: string }>;
  onList: (appId: string) => Promise<CustomDomain[]>;
  cloudflareConnections?: CloudflareDomainConnection[];
  onConfigureCloudflareDns?: (
    appId: string,
    hostname: string,
    resourceId?: string
  ) => Promise<CloudflareDnsConfigResult>;
}

function formatDnsVerificationLabel(mode?: DomainDnsVerification): string | null {
  switch (mode) {
    case "verified_a":
      return "A";
    case "verified_cname":
      return "CNAME";
    case "verified_proxy":
      return "Proxy";
    case "lookup_error":
      return "DNS retry";
    default:
      return null;
  }
}

const DnsRecordsDrawer: React.FC<{
  hostname: string;
  aRecords: string[];
  cnameTargets?: string[];
}> = ({ hostname, aRecords, cnameTargets }) => {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<string | null>(null);

  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(text);
      setTimeout(() => setCopied(null), 1500);
    });
  };

  const primaryCname = cnameTargets?.[0];
  const rows: Array<{ type: "A" | "CNAME"; host: string; value: string }> = [
    ...aRecords.map((ip) => ({ type: "A" as const, host: hostname, value: ip })),
    ...(primaryCname ? [{ type: "CNAME" as const, host: hostname, value: primaryCname }] : []),
  ];

  if (rows.length === 0) return null;

  return (
    <div className="DomainPanel__dns-drawer">
      <div className="DomainPanel__dns-drawer-title">{t("domain_a_title")}</div>
      <div className="DomainPanel__dns-rows">
        {rows.map((row) => (
          <div key={`${row.type}-${row.value}`} className="DomainPanel__dns-row">
            <span className="DomainPanel__dns-badge">{row.type}</span>
            <div className="DomainPanel__dns-fields">
              <div className="DomainPanel__dns-field">
                <span className="DomainPanel__dns-label">{t("domain_a_host")}</span>
                <code className="DomainPanel__dns-code">{row.host}</code>
              </div>
              <div className="DomainPanel__dns-field">
                <span className="DomainPanel__dns-label">{t("domain_a_target")}</span>
                <code className="DomainPanel__dns-code">{row.value}</code>
              </div>
            </div>
            <button
              type="button"
              className={`DomainPanel__copy-btn ${copied === row.value ? "DomainPanel__copy-btn--copied" : ""}`}
              onClick={() => copy(row.value)}
              title="Copy"
              aria-label={copied === row.value ? "Copied" : "Copy"}
            >
              {copied === row.value ? (
                <LuCheck size={13} aria-hidden="true" />
              ) : (
                <LuCopy size={13} aria-hidden="true" />
              )}
            </button>
          </div>
        ))}
      </div>
      <p className="DomainPanel__dns-note">{t("domain_a_note")}</p>
    </div>
  );
};

export const DomainBindingPanel: React.FC<DomainBindingPanelProps> = ({
  appId,
  onBind,
  onUnbind,
  onList,
  cloudflareConnections,
  onConfigureCloudflareDns,
}) => {
  useRouteStylesheet("app-detail.css");
  const { t } = useTranslation();
  const [domains, setDomains] = useState<CustomDomain[]>([]);
  const [loading, setLoading] = useState(false);
  const [hostname, setHostname] = useState("");
  const [binding, setBinding] = useState(false);
  const [unbinding, setUnbinding] = useState<string | null>(null);
  const [configuringCfHost, setConfiguringCfHost] = useState<string | null>(null);
  const [expandedDnsHost, setExpandedDnsHost] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState("");
  const [lastResult, setLastResult] = useState<{
    hostname: string;
    pendingDns?: boolean;
    aRecords?: string[];
    cnameTargets?: string[];
  } | null>(null);

  const hasCloudflarePlugin =
    Boolean(onConfigureCloudflareDns) && (cloudflareConnections?.length ?? 0) > 0;

  const refresh = useCallback(async () => {
    setLoading(true);
    setDomains(await onList(appId));
    setLoading(false);
  }, [appId, onList]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleBind = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr("");
    setNotice("");
    setLastResult(null);
    const trimmed = hostname.trim();
    if (!trimmed) {
      setErr(t("domain_err_empty"));
      return;
    }
    setBinding(true);
    const result = await onBind(appId, trimmed);
    setBinding(false);
    if (!result.ok) {
      if (result.code === "HOSTNAME_ALREADY_BOUND") {
        setErr(t("domain_err_already_bound"));
      } else {
        setErr(result.error ?? t("domain_err_empty"));
      }
      return;
    }
    const pending = result.pendingDns ?? false;
    setLastResult({
      hostname: trimmed,
      pendingDns: pending,
      aRecords: result.aRecords ?? [],
      cnameTargets: result.cnameTargets ?? [],
    });
    setNotice(
      pending
        ? t("domain_success_pending_a", { hostname: trimmed })
        : t("domain_success_active_a", { hostname: trimmed })
    );
    if (pending) {
      setExpandedDnsHost(trimmed);
    }
    setHostname("");
    void refresh();
  };

  const handleUnbind = async (targetHostname: string) => {
    setErr("");
    setNotice("");
    setUnbinding(targetHostname);
    const result = await onUnbind(appId, targetHostname);
    setUnbinding(null);
    if (!result.ok) {
      setErr(result.error ?? "");
      return;
    }
    await refresh();
    if (lastResult?.hostname === targetHostname) setLastResult(null);
    if (expandedDnsHost === targetHostname) setExpandedDnsHost(null);
  };

  const handleConfigureCloudflareDns = async (targetHostname: string) => {
    if (!onConfigureCloudflareDns) return;
    setErr("");
    setNotice("");
    setConfiguringCfHost(targetHostname);
    const result = await onConfigureCloudflareDns(appId, targetHostname);
    setConfiguringCfHost(null);
    if (!result.ok) {
      setErr(result.error ?? t("domain_cf_auto_err"));
      return;
    }
    setNotice(
      t("domain_cf_auto_success", {
        hostname: targetHostname,
        zone: result.zoneName ?? targetHostname,
      })
    );
    if (!result.pendingDns) {
      setExpandedDnsHost((prev) => (prev === targetHostname ? null : prev));
      if (lastResult?.hostname === targetHostname) {
        setLastResult({ ...lastResult, pendingDns: false });
      }
    }
    void refresh();
  };

  const showFallbackCard =
    Boolean(lastResult?.aRecords?.length) &&
    !domains.some((d) => d.hostname === lastResult?.hostname);

  return (
    <div className="DomainPanel">
      <div className="DomainPanel__header">
        <div className="DomainPanel__title">
          <LuGlobe size={15} aria-hidden="true" />
          <span>{t("domain_panel_title")}</span>
        </div>
        <div className="DomainPanel__header-right">
          {hasCloudflarePlugin ? (
            <span className="DomainPanel__cf-pill">
              <span className="DomainPanel__dot DomainPanel__dot--active" aria-hidden="true" />
              {t("domain_cf_connected")}
            </span>
          ) : null}
          {domains.length > 0 ? (
            <button
              type="button"
              className="DomainPanel__icon-btn"
              disabled={loading}
              onClick={() => void refresh()}
              title={t("domain_refresh_tip")}
              aria-label={t("domain_refresh_tip")}
            >
              <LuRefreshCw size={13} className={loading ? "spin" : ""} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <form className="DomainPanel__form" onSubmit={handleBind}>
        <div className="DomainPanel__input-wrap">
          <span className="DomainPanel__input-prefix" aria-hidden="true">
            https://
          </span>
          <input
            className="DomainPanel__input"
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            placeholder={t("domain_input_placeholder")}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <button type="submit" className="DomainPanel__bind-btn" disabled={binding}>
          {binding ? (
            <LuLoader size={14} className="spin" aria-hidden="true" />
          ) : (
            <LuPlus size={14} aria-hidden="true" />
          )}
          <span>{binding ? t("domain_binding") : t("domain_bind_btn")}</span>
        </button>
      </form>

      {err ? <div className="DomainPanel__banner DomainPanel__banner--err">{err}</div> : null}
      {notice ? <div className="DomainPanel__banner DomainPanel__banner--ok">{notice}</div> : null}

      {domains.length > 0 ? (
        <div className="DomainPanel__list">
          {domains.map((domain) => {
            const verifyBadge = formatDnsVerificationLabel(domain.dnsVerification);
            const isConfiguringCf = configuringCfHost === domain.hostname;
            const isExpanded = expandedDnsHost === domain.hostname;
            const dnsRecords =
              domain.aRecords?.length
                ? domain.aRecords
                : lastResult?.hostname === domain.hostname
                  ? lastResult.aRecords ?? []
                  : [];
            const dnsCnames =
              domain.cnameTargets?.length
                ? domain.cnameTargets
                : lastResult?.hostname === domain.hostname
                  ? lastResult.cnameTargets
                  : undefined;
            const hasManualRecords = dnsRecords.length > 0;

            return (
              <div key={domain.hostname} className="DomainPanel__card">
                <div className="DomainPanel__card-top">
                  <div className="DomainPanel__host-group">
                    <span
                      className={`DomainPanel__dot ${
                        domain.pendingDns ? "DomainPanel__dot--pending" : "DomainPanel__dot--active"
                      }`}
                      aria-hidden="true"
                    />
                    <span className="DomainPanel__hostname" title={domain.hostname}>
                      {domain.hostname}
                    </span>
                  </div>
                  <div className="DomainPanel__card-actions">
                    <a
                      href={`https://${domain.hostname}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="DomainPanel__icon-btn"
                      aria-label={domain.hostname}
                      title={domain.hostname}
                    >
                      <LuExternalLink size={13} aria-hidden="true" />
                    </a>
                    <button
                      type="button"
                      className="DomainPanel__icon-btn DomainPanel__icon-btn--danger"
                      disabled={unbinding === domain.hostname}
                      onClick={() => void handleUnbind(domain.hostname)}
                      title={t("domain_unbind_tip")}
                      aria-label={t("domain_unbind_tip")}
                    >
                      {unbinding === domain.hostname ? (
                        <LuLoader size={13} className="spin" aria-hidden="true" />
                      ) : (
                        <LuTrash2 size={13} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="DomainPanel__card-meta">
                  <div className="DomainPanel__badges">
                    <span
                      className={`DomainPanel__status ${
                        domain.pendingDns ? "DomainPanel__status--pending" : ""
                      }`}
                    >
                      {domain.pendingDns ? t("domain_status_pending") : t("domain_status_active")}
                    </span>
                    {verifyBadge ? (
                      <span className="DomainPanel__axis-badge">{verifyBadge}</span>
                    ) : null}
                    {domain.httpsReachability === "reachable" ? (
                      <span className="DomainPanel__axis-badge DomainPanel__axis-badge--https">
                        HTTPS
                      </span>
                    ) : null}
                  </div>

                  {domain.pendingDns ? (
                    <div className="DomainPanel__pending-actions">
                      {hasCloudflarePlugin ? (
                        <button
                          type="button"
                          className="DomainPanel__cf-btn"
                          disabled={isConfiguringCf}
                          onClick={() => void handleConfigureCloudflareDns(domain.hostname)}
                        >
                          {isConfiguringCf ? (
                            <LuLoader size={12} className="spin" aria-hidden="true" />
                          ) : (
                            <LuCloud size={12} aria-hidden="true" />
                          )}
                          <span>
                            {isConfiguringCf ? t("domain_cf_auto_running") : t("domain_cf_auto_btn")}
                          </span>
                        </button>
                      ) : null}
                      {hasManualRecords ? (
                        <button
                          type="button"
                          className="DomainPanel__ghost-btn"
                          onClick={() =>
                            setExpandedDnsHost(isExpanded ? null : domain.hostname)
                          }
                        >
                          <span>
                            {isExpanded
                              ? t("domain_dns_toggle_hide")
                              : t("domain_dns_toggle_show")}
                          </span>
                          {isExpanded ? (
                            <LuChevronUp size={13} aria-hidden="true" />
                          ) : (
                            <LuChevronDown size={13} aria-hidden="true" />
                          )}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {domain.pendingDns && isExpanded && hasManualRecords ? (
                  <DnsRecordsDrawer
                    hostname={domain.hostname}
                    aRecords={dnsRecords}
                    cnameTargets={dnsCnames}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {showFallbackCard && lastResult ? (
        <div className="DomainPanel__card">
          <DnsRecordsDrawer
            hostname={lastResult.hostname}
            aRecords={lastResult.aRecords ?? []}
            cnameTargets={lastResult.cnameTargets}
          />
        </div>
      ) : null}

      <div className="DomainPanel__footer">
        <p className="DomainPanel__hint">{t("domain_hint_platform_a")}</p>
        {!hasCloudflarePlugin ? (
          <div className="DomainPanel__cf-callout">
            <LuCloud size={14} className="DomainPanel__cf-callout-icon" aria-hidden="true" />
            <span>
              {t("domain_cf_self_buy_tip")}{" "}
              <a
                href="https://www.cloudflare.com/products/registrar/"
                target="_blank"
                rel="noopener noreferrer"
                className="DomainPanel__hint-link"
              >
                Cloudflare Registrar
              </a>
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
};

export default DomainBindingPanel;
