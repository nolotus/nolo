export type AppHostLocale = "en" | "zh";

export const NOLO_BRAND_COLOR = "#2879CD";
export const NOLO_BRAND_COLOR_HOVER = "#1F66B2";

/**
 * Compact inline SVG mark derived from `public/favicon.svg` (Nolo brand head).
 * Safe to embed directly in both SSR 401 gate pages and Trusted App Host modals.
 */
export const NOLO_BRAND_MARK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" aria-hidden="true">' +
  '<rect width="100" height="100" rx="26" fill="#2879CD"/>' +
  '<g transform="translate(12.9 12.9) scale(0.742)" stroke="#FFFEFA" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
  '<path d="M63 32L68 13" stroke-width="5.5"/>' +
  '<path d="M17 80V46Q17 31 32 31H68Q83 31 83 46V80" stroke-width="8"/>' +
  '<rect x="30" y="52" width="11" height="15" rx="5.5" stroke-width="4"/>' +
  '<rect x="59" y="52" width="11" height="15" rx="5.5" stroke-width="4"/>' +
  "</g></svg>";

/**
 * Monochrome white variant for placement inside the solid Nolo brand primary button.
 */
export const NOLO_BRAND_MARK_MONO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" aria-hidden="true">' +
  '<g transform="translate(8 8) scale(0.84)" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" fill="none">' +
  '<path d="M63 32L68 13" stroke-width="6.5"/>' +
  '<path d="M17 80V46Q17 31 32 31H68Q83 31 83 46V80" stroke-width="8.5"/>' +
  '<rect x="30" y="52" width="11" height="15" rx="5.5" stroke-width="4.5"/>' +
  '<rect x="59" y="52" width="11" height="15" rx="5.5" stroke-width="4.5"/>' +
  "</g></svg>";

function normalizeTagToLocale(raw: string | null | undefined): AppHostLocale | null {
  if (!raw || typeof raw !== "string") return null;
  const tag = raw.trim().toLowerCase();
  if (!tag) return null;
  if (tag === "zh" || tag.startsWith("zh-") || tag.startsWith("zh_")) return "zh";
  if (tag === "en" || tag.startsWith("en-") || tag.startsWith("en_")) return "en";
  return null;
}

/**
 * Parses an HTTP `Accept-Language` header respecting quality weights (`q=`).
 * Returns `"zh"` or `"en"` when matched, or `null` if neither appears.
 */
export function parseAcceptLanguageLocale(header: string | null | undefined): AppHostLocale | null {
  if (!header || typeof header !== "string") return null;
  const entries = header
    .split(",")
    .map((part, idx) => {
      const [langPart, ...params] = part.trim().split(";");
      let q = 1;
      for (const p of params) {
        const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
        if (m) {
          const parsed = Number.parseFloat(m[1]);
          if (Number.isFinite(parsed)) q = parsed;
        }
      }
      return { locale: normalizeTagToLocale(langPart), q, idx };
    })
    .filter((item): item is { locale: AppHostLocale; q: number; idx: number } => item.locale !== null && item.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.idx - b.idx));

  return entries[0]?.locale ?? null;
}

export function resolveAppHostLocale(input?: {
  explicit?: string | null;
  stored?: string | null;
  serverLocale?: string | null;
  navigatorLanguages?: readonly string[] | null;
  navigatorLanguage?: string | null;
  acceptLanguage?: string | null;
}): AppHostLocale {
  const fromExplicit = normalizeTagToLocale(input?.explicit);
  if (fromExplicit) return fromExplicit;

  const fromStored = normalizeTagToLocale(input?.stored);
  if (fromStored) return fromStored;

  const fromServer = normalizeTagToLocale(input?.serverLocale);
  if (fromServer) return fromServer;

  if (Array.isArray(input?.navigatorLanguages)) {
    for (const lang of input.navigatorLanguages) {
      const matched = normalizeTagToLocale(lang);
      if (matched) return matched;
    }
  }

  const fromNav = normalizeTagToLocale(input?.navigatorLanguage);
  if (fromNav) return fromNav;

  const fromHeader = parseAcceptLanguageLocale(input?.acceptLanguage);
  if (fromHeader) return fromHeader;

  return "en";
}

export interface AppHostCopy {
  htmlLang: string;
  brandBadge: string;
  trustFooter: string;
  // Login modal (client-side)
  loginTitle: string;
  loginFallbackAppName: string;
  loginDescBefore: string;
  loginDescAfter: string;
  continueBrowsing: string;
  signInWithNolo: string;
  // Server 401 gate page
  gateTitleSuffix: string;
  gateHeading: string;
  gateDescWithApp: (appName: string) => string;
  gateDescFallback: string;
  // Consent modal
  consentFallbackTitle: string;
  authorLabel: (author: string) => string;
  creatorFallback: string;
  consentDefaultDesc: string;
  ownerUser: string;
  ownerShared: string;
  scopeReadWrite: string;
  scopeWrite: string;
  scopeReadOnly: string;
  existingResource: (kind: string) => string;
  autoCreateTable: (name: string) => string;
  chooseExistingResource: (kind: string) => string;
  readOnlySharedData: string;
  optionalPermission: string;
  requiredBadge: string;
  existingPickerLabel: (kind: string) => string;
  existingPickerPlaceholder: string;
  externalDataPrefix: string;
  externalDataAck: string;
  externalDataRequiredError: string;
  cancel: string;
  allowAndContinue: string;
  settingUp: string;
  permissionsUpdatedError: string;
  saveAuthError: string;
  networkAuthError: string;
  // Banners
  appUpdateTitle: string;
  deploymentChangedMsg: string;
  sessionChangedMsg: string;
  reloadApp: string;
}

const EN_COPY: AppHostCopy = {
  htmlLang: "en",
  brandBadge: "Nolo App",
  trustFooter: "Secured by Nolo · Your personal data stays in your own account",
  loginTitle: "Sign in to continue",
  loginFallbackAppName: "this app",
  loginDescBefore: "Sign in to your Nolo account to save your own data in ",
  loginDescAfter: ". You'll return right back here.",
  continueBrowsing: "Continue browsing",
  signInWithNolo: "Sign in with Nolo",
  gateTitleSuffix: "Sign in · Nolo",
  gateHeading: "Sign in required",
  gateDescWithApp: (appName) => `Sign in to your Nolo account to open ${appName}.`,
  gateDescFallback: "Sign in to your Nolo account to open this app.",
  consentFallbackTitle: "Allow Data Access",
  authorLabel: (author) => `Author: ${author}`,
  creatorFallback: "Nolo Creator",
  consentDefaultDesc: "Review what this app wants to access. Your personal data always stays in your own Nolo account.",
  ownerUser: "Belongs to you",
  ownerShared: "Shared by app author",
  scopeReadWrite: "Read & Modify",
  scopeWrite: "Modify",
  scopeReadOnly: "Read-only",
  existingResource: (kind) => `Using your existing ${kind}`,
  autoCreateTable: (name) => `Will create your personal table "${name}" (owned by you)`,
  chooseExistingResource: (kind) => `Choose an existing ${kind} to connect`,
  readOnlySharedData: "Read-only shared data",
  optionalPermission: "Include optional permission",
  requiredBadge: "Required",
  existingPickerLabel: (kind) => `Or enter an existing ${kind} ID (optional):`,
  existingPickerPlaceholder: "Leave blank to auto-create",
  externalDataPrefix: "External data handling: ",
  externalDataAck: "I understand that data delivered to this app may be processed as described above.",
  externalDataRequiredError: "Please confirm the external data handling notice to continue.",
  cancel: "Cancel",
  allowAndContinue: "Allow & Continue",
  settingUp: "Setting up...",
  permissionsUpdatedError:
    "App permissions were updated while you were reviewing. Please check the latest details and confirm again.",
  saveAuthError: "Could not save your authorization. Please try again.",
  networkAuthError: "Network error while saving authorization. Please try again.",
  appUpdateTitle: "App Update",
  deploymentChangedMsg: "A newer version of this app was published. Reload to switch safely.",
  sessionChangedMsg: "Your Nolo sign-in status changed. Reload to continue safely with the current account.",
  reloadApp: "Reload App",
};

const ZH_COPY: AppHostCopy = {
  htmlLang: "zh-CN",
  brandBadge: "Nolo 应用",
  trustFooter: "由 Nolo 提供安全登录 · 个人数据始终归你所有",
  loginTitle: "登录以继续",
  loginFallbackAppName: "此应用",
  loginDescBefore: "登录你的 Nolo 账号，即可在「",
  loginDescAfter: "」中保存你的个人数据，登录后会自动回到当前页面。",
  continueBrowsing: "先逛逛",
  signInWithNolo: "使用 Nolo 账号登录",
  gateTitleSuffix: "登录 · Nolo",
  gateHeading: "需要登录",
  gateDescWithApp: (appName) => `登录你的 Nolo 账号以打开「${appName}」。`,
  gateDescFallback: "登录你的 Nolo 账号以打开此应用。",
  consentFallbackTitle: "数据访问授权",
  authorLabel: (author) => `作者：${author}`,
  creatorFallback: "Nolo 创作者",
  consentDefaultDesc: "请确认该应用请求访问的数据范围。你的个人数据始终保存在你自己的 Nolo 账号中。",
  ownerUser: "归属于你",
  ownerShared: "应用作者共享",
  scopeReadWrite: "读取与修改",
  scopeWrite: "仅修改",
  scopeReadOnly: "只读",
  existingResource: (kind) => `使用你已有的 ${kind}`,
  autoCreateTable: (name) => `将为你创建个人数据表「${name}」（归你所有）`,
  chooseExistingResource: (kind) => `选择已有 ${kind} 进行连接`,
  readOnlySharedData: "只读共享数据",
  optionalPermission: "勾选此可选权限",
  requiredBadge: "必需",
  existingPickerLabel: (kind) => `或填写已有 ${kind} ID（可选）：`,
  existingPickerPlaceholder: "留空将自动创建",
  externalDataPrefix: "外部数据处理说明：",
  externalDataAck: "我已了解并知悉该应用将按上述说明处理数据。",
  externalDataRequiredError: "请先勾选确认外部数据处理说明后再继续。",
  cancel: "取消",
  allowAndContinue: "同意并继续",
  settingUp: "正在配置...",
  permissionsUpdatedError: "在你确认期间应用权限已更新，请核对最新内容后重新确认。",
  saveAuthError: "保存授权失败，请重试。",
  networkAuthError: "保存授权时出现网络错误，请重试。",
  appUpdateTitle: "应用更新",
  deploymentChangedMsg: "应用已发布新版本，请重新加载以安全切换。",
  sessionChangedMsg: "你的 Nolo 登录状态已变更，请重新加载以安全切换当前账号。",
  reloadApp: "重新加载",
};

export function getAppHostCopy(locale: AppHostLocale): AppHostCopy {
  return locale === "zh" ? ZH_COPY : EN_COPY;
}
