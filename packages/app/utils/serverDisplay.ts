// ── 服务器地址 → 展示用域名（Web / RN 共用）────────────────────────────────
// 用途：移动端抽屉底部要让用户「一眼核对手机和 TUI 是否连在同一台服务器」，
// 所以只展示纯域名（不含协议、端口、路径）。
//
// 为什么不用 `new URL()`：RN（Hermes）里 URL 实现不完整，且第三方 polyfill
// 行为不一；展示用解析不需要 RFC 全套能力，用正则即可两端一致。
//
// 语义：解析不出来 == 没有可用域名（不是错误），调用方自行回退。

const PROTOCOL_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const VALID_HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const VALID_IPV6 = /^[0-9a-f:.]+$/i;

/**
 * 从服务器地址里取出展示用域名。
 *
 * - `https://nolo.chat` → `nolo.chat`
 * - `https://us.nolo.chat:443/` → `us.nolo.chat`（端口、路径丢弃）
 * - `nolo.chat`（无协议）→ `nolo.chat`
 * - `""` / `null` / `"not a url"` / `"http://"` → `""`
 */
export function extractServerHostname(rawUrl?: string | null): string {
  if (typeof rawUrl !== "string") return "";
  let value = rawUrl.trim();
  if (!value) return "";

  value = value.replace(PROTOCOL_PREFIX, "");
  if (value.startsWith("//")) value = value.slice(2);

  // 去掉路径 / 查询 / 片段，只留 authority
  const authority = value.split(/[/?#]/)[0] ?? "";
  if (!authority) return "";

  // 去掉 userinfo（user:pass@host）
  const atIndex = authority.lastIndexOf("@");
  let hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (!hostPort) return "";

  // 去掉端口；IPv6 字面量保留方括号内的内容
  let bracketed = false;
  if (hostPort.startsWith("[")) {
    const end = hostPort.indexOf("]");
    if (end < 0) return "";
    hostPort = hostPort.slice(1, end);
    bracketed = true;
  } else {
    const colon = hostPort.indexOf(":");
    if (colon >= 0) hostPort = hostPort.slice(0, colon);
  }

  const host = hostPort.replace(/\.+$/, "").toLowerCase();
  if (!host) return "";
  if (bracketed) return VALID_IPV6.test(host) ? host : "";
  return VALID_HOSTNAME.test(host) ? host : "";
}

export type AccountSubtitleInput = {
  email?: string | null;
  serverUrl?: string | null;
  /** 邮箱与域名都没有时的兜底文案。 */
  fallback?: string;
};

/**
 * 账户区副标题：`邮箱 · 服务器域名`。
 * 缺失哪一半就退化成另一半，两者都缺时用 `fallback`（默认「已登录」）。
 */
export function buildAccountSubtitle(input: AccountSubtitleInput): string {
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const host = extractServerHostname(input.serverUrl);
  if (email && host) return `${email} · ${host}`;
  if (email) return email;
  if (host) return host;
  return input.fallback ?? "已登录";
}
