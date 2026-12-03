import interfaceLocale from "../../app/i18n/translations/interface.locale";
import { Language } from "../../app/i18n/types";

/** Copy shown on the branded macOS DMG background (Finder drag-to-install window). */
export interface MacosDmgInstallerCopy {
  windowTitle: string;
  subtitle: string;
  appLabel: string;
  applicationsLabel: string;
}

export type MacosDmgLocaleCode = Language;

const DEFAULT_LOCALE: MacosDmgLocaleCode = Language.EN;

const LOCALE_ALIASES: Record<string, MacosDmgLocaleCode> = {
  en: Language.EN,
  "en-us": Language.EN,
  "en-gb": Language.EN,
  "zh-cn": Language.ZH_CN,
  "zh-hans": Language.ZH_CN,
  "zh-hant": Language.ZH_HANT,
  "zh-tw": Language.ZH_HANT,
  "zh-hk": Language.ZH_HANT,
  ja: Language.JA,
  "ja-jp": Language.JA,
};

export function normalizeMacosDmgLocale(input?: string | null): MacosDmgLocaleCode {
  const raw = input?.trim();
  if (!raw) {
    return DEFAULT_LOCALE;
  }
  const direct = Object.values(Language).find((code) => code === raw);
  if (direct) {
    return direct;
  }
  const alias = LOCALE_ALIASES[raw.toLowerCase()];
  return alias ?? DEFAULT_LOCALE;
}

export function resolveMacosDmgInstallerLocale(): MacosDmgLocaleCode {
  const fromEnv = process.env.NOLO_DESKTOP_DMG_LOCALE;
  if (fromEnv?.trim()) {
    return normalizeMacosDmgLocale(fromEnv);
  }
  if (process.platform === "darwin") {
    const pref = Bun.spawnSync(["defaults", "read", "-g", "AppleLanguages"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (pref.exitCode === 0) {
      const first = pref.stdout
        .toString("utf8")
        .split(/\r?\n/)
        .map((line) => line.replace(/[(),]/g, "").trim())
        .find(Boolean);
      if (first) {
        return normalizeMacosDmgLocale(first);
      }
    }
  }
  return DEFAULT_LOCALE;
}

// `interfaceLocale` 并不覆盖 `Language` 的全部取值（例如 ko 目前没有整块翻译），
// 而 DMG 的 locale 解析仍按完整 `Language` 枚举走（系统是韩文时不该改变整条安装
// 流程的判定）。所以把「该语言没有翻译块」显式建模成 Partial：缺块回落英文，而不是
// 让类型系统被迫相信表里一定有这个键（这正是 `interfaceLocale[locale]` 报 TS7053 的原因）。
const localeTable: Partial<
  Record<Language, (typeof interfaceLocale)[keyof typeof interfaceLocale]>
> = interfaceLocale;

function readInstallerBlock(locale: MacosDmgLocaleCode): MacosDmgInstallerCopy {
  const translation = localeTable[locale]?.translation as
    | {
        clientDownloads?: {
          macosDmgInstaller?: Partial<MacosDmgInstallerCopy>;
        };
      }
    | undefined;
  const block = translation?.clientDownloads?.macosDmgInstaller;
  const fallback = interfaceLocale[Language.EN].translation as {
    clientDownloads: { macosDmgInstaller: MacosDmgInstallerCopy };
  };
  const en = fallback.clientDownloads.macosDmgInstaller;
  return {
    windowTitle: block?.windowTitle?.trim() || en.windowTitle,
    subtitle: block?.subtitle?.trim() || en.subtitle,
    appLabel: block?.appLabel?.trim() || en.appLabel,
    applicationsLabel: block?.applicationsLabel?.trim() || en.applicationsLabel,
  };
}

export function getMacosDmgInstallerCopy(locale: MacosDmgLocaleCode): MacosDmgInstallerCopy {
  return readInstallerBlock(locale);
}

export function getMacosDmgInstallerCopyForBuild(): MacosDmgInstallerCopy {
  return getMacosDmgInstallerCopy(resolveMacosDmgInstallerLocale());
}