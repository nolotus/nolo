// src/app/i18n/i18n.config.ts
import { Language } from "app/i18n/types";
import { i18nBaseConfig } from "./i18n.base";
import aiLocale from "ai/ai.locale";
import chatLocale from "chat/chat.locale";
import spaceLocale from "create/space/space.locale";
import interfaceLocale from "./translations/interface.locale";
import errorLocale from "./translations/error.locale";
import seoLocale from "./translations/seo.locale";
import appBuilderLocale from "./translations/appBuilder.locale";
import pricingLocale from "./translations/pricing.locale";
import rechargeLocale from "./translations/recharge.locale";
import adminLocale from "./translations/admin.locale";
import privacyLocale from "./translations/privacy.locale";
import termsLocale from "./translations/terms.locale";
import aupLocale from "./translations/aup.locale";
import footerLocale from "./translations/footer.locale";
import localFirstLocale from "./translations/localFirst.locale";
import openAuditableLocale from "./translations/openAuditable.locale";
import homeLandingLocale from "./translations/homeLanding.locale";
import homeLandingV2Locale from "./translations/homeLandingV2.locale";
import mcpConsentLocale from "./translations/mcpConsent.locale";

const COMMON_LOCALE_MODULES = [
  interfaceLocale,
  errorLocale,
  appBuilderLocale,
  pricingLocale,
  rechargeLocale,
  adminLocale,
  privacyLocale,
  termsLocale,
  aupLocale,
  footerLocale,
  localFirstLocale,
  openAuditableLocale,
  homeLandingLocale,
  homeLandingV2Locale,
  mcpConsentLocale,
] as const;

const withFallback = (locale: any, lng: Language): Record<string, unknown> => ({
  ...(locale[Language.EN]?.translation ?? {}),
  ...(locale[lng]?.translation ?? {}),
});

const directOrEn = (locale: any, lng: Language): Record<string, unknown> =>
  locale[lng]?.translation ?? locale[Language.EN].translation;

function buildFullLanguageResources(lng: Language) {
  const common: Record<string, unknown> = {};
  for (const mod of COMMON_LOCALE_MODULES) {
    Object.assign(common, directOrEn(mod, lng));
  }
  common.seo = (seoLocale as any)[lng] ?? seoLocale[Language.EN];
  return {
    common,
    space: directOrEn(spaceLocale, lng),
    ai: directOrEn(aiLocale, lng),
    chat: directOrEn(chatLocale, lng),
  };
}

function buildPartialLanguageResources(lng: Language) {
  return {
    common: {
      ...withFallback(interfaceLocale, lng),
      ...withFallback(errorLocale, lng),
      ...appBuilderLocale[Language.EN].translation,
      ...withFallback(pricingLocale, lng),
      ...withFallback(rechargeLocale, lng),
      ...adminLocale[Language.EN].translation,
      ...privacyLocale[Language.EN].translation,
      ...termsLocale[Language.EN].translation,
      ...aupLocale[Language.EN].translation,
      ...footerLocale[Language.EN].translation,
      ...withFallback(localFirstLocale, lng),
      ...openAuditableLocale[Language.EN].translation,
      ...homeLandingLocale[Language.EN].translation,
      ...homeLandingV2Locale[Language.EN]!.translation,
      ...withFallback(mcpConsentLocale, lng),
      seo: seoLocale[Language.EN],
    },
    space: withFallback(spaceLocale, lng),
    ai: withFallback(aiLocale, lng),
    chat: withFallback(chatLocale, lng),
  };
}

export const resources = {
  [Language.EN]: buildFullLanguageResources(Language.EN),
  [Language.ZH_CN]: buildFullLanguageResources(Language.ZH_CN),
  [Language.ZH_HANT]: buildFullLanguageResources(Language.ZH_HANT),
  [Language.JA]: buildFullLanguageResources(Language.JA),
  [Language.KO]: buildFullLanguageResources(Language.KO),
  [Language.DE]: buildPartialLanguageResources(Language.DE),
  [Language.ES]: buildPartialLanguageResources(Language.ES),
};

export const i18nConfig = {
  ...i18nBaseConfig,
  resources,
};
