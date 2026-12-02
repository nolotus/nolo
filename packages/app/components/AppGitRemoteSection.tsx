import React, { useCallback, useEffect, useState } from "react";

type RemoteMode = "read-only" | "read-write";

interface ManagedGitRemoteConfig {
  url: string;
  branch: string;
  mode?: RemoteMode;
}

interface RemoteStatus {
  localCommit: string;
  remoteCommit: string | null;
  relation: "equal" | "remote-branch-missing" | "local-ahead" | "remote-ahead" | "diverged" | "unknown";
}

interface AppGitRemoteSectionProps {
  appId: string;
  serverBaseUrl?: string;
  token?: string;
}

const RELATION_LABEL: Record<RemoteStatus["relation"], string> = {
  equal: "已同步",
  "local-ahead": "本地领先（可 Push）",
  "remote-ahead": "远端有更新（可 Pull）",
  diverged: "历史分歧（需人工处理）",
  "remote-branch-missing": "远端分支不存在",
  unknown: "待 Fetch 确认",
};

export const AppGitRemoteSection: React.FC<AppGitRemoteSectionProps> = ({ appId, serverBaseUrl, token }) => {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [remote, setRemote] = useState<ManagedGitRemoteConfig | null>(null);
  const [status, setStatus] = useState<RemoteStatus | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [branchInput, setBranchInput] = useState("main");
  const [readOnlyInput, setReadOnlyInput] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apiBase = (serverBaseUrl || "").replace(/\/+$/, "");

  const authedFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };
      return fetch(`${apiBase}${path}`, { ...init, headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) } });
    },
    [apiBase, token],
  );

  const loadRemote = useCallback(
    async (inspect = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await authedFetch(`/api/apps/${encodeURIComponent(appId)}/remote${inspect ? "?inspect=1" : ""}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        const nextRemote: ManagedGitRemoteConfig | null = data.remote ?? null;
        setRemote(nextRemote);
        setStatus(data.status ?? null);
        if (nextRemote) {
          setUrlInput(nextRemote.url);
          setBranchInput(nextRemote.branch);
          setReadOnlyInput((nextRemote.mode ?? "read-write") === "read-only");
        }
      } catch (err: any) {
        setError(err?.message || "读取 Git Remote 失败");
      } finally {
        setLoading(false);
      }
    },
    [appId, authedFetch],
  );

  useEffect(() => {
    if (expanded) void loadRemote(false);
  }, [expanded, loadRemote]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction("save");
    setError(null);
    setMessage(null);
    try {
      const next: ManagedGitRemoteConfig = {
        url: urlInput.trim(),
        branch: branchInput.trim() || "main",
        mode: readOnlyInput ? "read-only" : "read-write",
      };
      const res = await authedFetch(`/api/apps/${encodeURIComponent(appId)}/remote`, {
        method: "PUT",
        body: JSON.stringify({ expectedRemote: remote, remote: next }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setRemote(data.remote ?? null);
      setStatus(null);
      setMessage("Git Remote 已保存");
    } catch (err: any) {
      setError(err?.message || "保存失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    if (!remote) return;
    setBusyAction("disconnect");
    setError(null);
    setMessage(null);
    try {
      const res = await authedFetch(`/api/apps/${encodeURIComponent(appId)}/remote`, {
        method: "PUT",
        body: JSON.stringify({ expectedRemote: remote, remote: null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setRemote(null);
      setStatus(null);
      setUrlInput("");
      setBranchInput("main");
      setReadOnlyInput(true);
      setMessage("已解除 Git Remote 绑定（本地源码与线上部署不受影响）");
    } catch (err: any) {
      setError(err?.message || "解除绑定失败");
    } finally {
      setBusyAction(null);
    }
  };

  const handleAction = async (action: "sync" | "push") => {
    setBusyAction(action);
    setError(null);
    setMessage(null);
    try {
      const res = await authedFetch(`/api/apps/${encodeURIComponent(appId)}/remote`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (action === "sync") {
        setMessage(
          data.updated
            ? `已 Fast-forward 至 ${String(data.commit).slice(0, 8)}（未自动部署）`
            : `已是最新（${String(data.commit).slice(0, 8)}）`,
        );
      } else {
        setMessage(`已 Push ${String(data.commit).slice(0, 8)} 至 ${data.branch}`);
      }
      await loadRemote(true);
    } catch (err: any) {
      setError(err?.message || `${action} 失败`);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      style={{
        marginTop: 16,
        border: "1px solid var(--border, #e5e7eb)",
        borderRadius: 10,
        padding: 14,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <strong style={{ fontSize: 14 }}>Git Remote（可选）</strong>
          <span style={{ marginLeft: 8, fontSize: 12, opacity: 0.7 }}>
            {remote ? `${remote.branch} · ${remote.mode === "read-only" ? "只读" : "可推送"}` : "未配置"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}
        >
          {expanded ? "收起" : "管理"}
        </button>
      </div>

      {expanded && (
        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          {error && <div style={{ color: "#dc2626", fontSize: 12 }}>{error}</div>}
          {message && <div style={{ color: "#15803d", fontSize: 12 }}>{message}</div>}

          <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <input
              type="url"
              placeholder="https://github.com/org/repo.git"
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              required
              style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid #d1d5db", fontSize: 13 }}
            />
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="text"
                placeholder="main"
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                required
                style={{ width: 140, padding: "6px 8px", borderRadius: 6, border: "1px solid #d1d5db", fontSize: 13 }}
              />
              <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                <input
                  type="checkbox"
                  checked={readOnlyInput}
                  onChange={(e) => setReadOnlyInput(e.target.checked)}
                />
                只读模式（禁止 Push）
              </label>
              <button
                type="submit"
                disabled={busyAction !== null}
                style={{ fontSize: 12, padding: "5px 12px", borderRadius: 6, cursor: "pointer" }}
              >
                {busyAction === "save" ? "保存中…" : "保存配置"}
              </button>
              {remote && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleDisconnect}
                  style={{ fontSize: 12, padding: "5px 10px", borderRadius: 6, cursor: "pointer" }}
                >
                  解除绑定
                </button>
              )}
            </div>
          </form>

          {remote && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 6, borderTop: "1px solid #e5e7eb" }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 12 }}>
                <button
                  type="button"
                  disabled={loading || busyAction !== null}
                  onClick={() => void loadRemote(true)}
                  style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}
                >
                  {loading ? "检查中…" : "检查同步状态"}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleAction("sync")}
                  style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: "pointer" }}
                >
                  {busyAction === "sync" ? "Pull 中…" : "Pull (Fast-forward)"}
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null || remote.mode === "read-only"}
                  onClick={() => void handleAction("push")}
                  title={remote.mode === "read-only" ? "当前为只读模式，无法 Push" : "显式推送本地 HEAD 至远端分支"}
                  style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, cursor: remote.mode === "read-only" ? "not-allowed" : "pointer" }}
                >
                  {busyAction === "push" ? "Push 中…" : "Push"}
                </button>
              </div>
              {status && (
                <div style={{ fontSize: 12, opacity: 0.85 }}>
                  状态：{RELATION_LABEL[status.relation]} · 本地 HEAD <code>{status.localCommit.slice(0, 8)}</code>
                  {status.remoteCommit ? (
                    <>
                      {" "}
                      · 远端 <code>{status.remoteCommit.slice(0, 8)}</code>
                    </>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
