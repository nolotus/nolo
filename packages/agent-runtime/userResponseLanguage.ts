/** Platform-owned response-language context shared by every runtime. */

export type UserResponseLanguageInput = {
  language?: unknown;
};

export type ResolvedUserResponseLanguage = {
  locale: string;
  languageName: string;
};

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  "en-US": "English",
  "en-GB": "English",
  zh: "Simplified Chinese",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  "zh-HK": "Traditional Chinese",
  ja: "Japanese",
  "ja-JP": "Japanese",
  ko: "Korean",
  "ko-KR": "Korean",
  fr: "French",
  de: "German",
  es: "Spanish",
  pt: "Portuguese",
  ru: "Russian",
};

// Android Hermes provides getCanonicalLocales but not DisplayNames or Locale.
// A missing optional display-name API must not break prompt module evaluation.
const LANGUAGE_DISPLAY_NAMES = typeof Intl.DisplayNames === "function"
  ? new Intl.DisplayNames(["en"], { type: "language" })
  : undefined;

const asLocale = (value: unknown): string =>
  typeof value === "string"
    ? value.trim().split(".", 1)[0]?.replace(/_/g, "-") ?? ""
    : "";

const normalizeLocale = (value: string): string => {
  if (!value) return "en-US";
  let canonical: string;
  try {
    [canonical] = Intl.getCanonicalLocales(value);
  } catch {
    return "en-US";
  }
  // The canonical tag starts with language, optional script and optional region.
  // Ignore variants and extensions, just as we did when reading Intl.Locale fields.
  const [language, first, second] = canonical.split("-");
  const script = first?.length === 4 && /^[A-Za-z]+$/.test(first) ? first : undefined;
  const regionPart = script ? second : first;
  const region = regionPart && /^(?:[A-Z]{2}|[0-9]{3})$/.test(regionPart) ? regionPart : undefined;
  if (language === "zh") {
    if (script === "Hant" || region === "TW" || region === "HK" || region === "MO") {
      return "zh-TW";
    }
    return "zh-CN";
  }
  if (language === "en") return region === "GB" ? "en-GB" : "en-US";
  if (region) return `${language}-${region}`;
  return language;
};

export const resolveUserResponseLanguage = (
  input: UserResponseLanguageInput = {},
): ResolvedUserResponseLanguage => {
  const raw = asLocale(input.language) || "en-US";
  const locale = normalizeLocale(raw);
  return {
    locale,
    languageName:
      LANGUAGE_NAMES[locale] ??
      LANGUAGE_NAMES[locale.split("-")[0]] ??
      LANGUAGE_DISPLAY_NAMES?.of(locale) ??
      locale,
  };
};

export const buildUserResponseLanguageReadFailureContext = (args: {
  userId: string;
  error: unknown;
}): string => {
  // Keep the failure visible to the model without exposing storage paths,
  // backend details, or other raw error content that it could echo to users.
  void args.error;
  return [
    "--- 平台回复语言策略 ---",
    `读取用户 ${args.userId} 的回复语言设置失败（存储读取错误）。`,
    "请根据当前对话中用户明确使用或要求的语言回复；不要猜测用户的语言偏好。",
  ].join("\n");
};

export const buildUserResponseLanguageContext = (
  input: UserResponseLanguageInput = {},
): string => {
  const { locale, languageName } = resolveUserResponseLanguage(input);
  return [
    "--- 平台回复语言策略 ---",
    `用户客户端语言：${languageName}（${locale}）`,
    "默认使用用户客户端语言回复。",
    "用户在当前对话中明确要求使用其他语言时，遵循用户的明确要求。",
    "单个通用词或短语（例如 hi、ok、thanks）不改变已经建立的交流语言。",
    "Agent 的角色、skill、model 不得自行覆盖这条平台回复语言策略。",
  ].join("\n");
};
