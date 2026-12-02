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

/**
 * Assemble one namespace for a language whose translation files may still be
 * partially filled: start from the English base, then overlay whatever the
 * language block already provides. Untranslated keys therefore inherit English
 * instead of surfacing raw keys (de/es land here before the translation group
 * finishes; the same helper keeps the assembly decision in one place).
 */
const withFallback = (locale: any, lng: Language): Record<string, unknown> => ({
  ...(locale[Language.EN]?.translation ?? {}),
  ...(locale[lng]?.translation ?? {}),
});

export const resources = {
  [Language.EN]: {
    common: {
      ...interfaceLocale[Language.EN].translation,
      ...errorLocale[Language.EN].translation,
      ...appBuilderLocale[Language.EN].translation,
      ...pricingLocale[Language.EN].translation,
      ...rechargeLocale[Language.EN].translation,
      ...adminLocale[Language.EN].translation,
      ...privacyLocale[Language.EN].translation,
      ...termsLocale[Language.EN].translation,
      ...aupLocale[Language.EN].translation,
      ...footerLocale[Language.EN].translation,
      ...localFirstLocale[Language.EN].translation,
      ...openAuditableLocale[Language.EN].translation,
      ...homeLandingLocale[Language.EN].translation,
      ...homeLandingV2Locale[Language.EN]!.translation,
      ...mcpConsentLocale[Language.EN].translation,
      seo: seoLocale[Language.EN],
    },
    space: spaceLocale[Language.EN].translation,
    ai: aiLocale[Language.EN].translation,
    chat: chatLocale[Language.EN].translation,
  },
  [Language.ZH_CN]: {
    common: {
      ...interfaceLocale[Language.ZH_CN].translation,
      ...errorLocale[Language.ZH_CN].translation,
      ...appBuilderLocale[Language.ZH_CN].translation,
      ...pricingLocale[Language.ZH_CN].translation,
      ...rechargeLocale[Language.ZH_CN].translation,
      ...adminLocale[Language.ZH_CN].translation,
      ...privacyLocale[Language.ZH_CN].translation,
      ...termsLocale[Language.ZH_CN].translation,
      ...aupLocale[Language.ZH_CN].translation,
      ...footerLocale[Language.ZH_CN].translation,
      ...localFirstLocale[Language.ZH_CN].translation,
      ...openAuditableLocale[Language.ZH_CN].translation,
      ...homeLandingLocale[Language.ZH_CN].translation,
      ...homeLandingV2Locale[Language.ZH_CN]!.translation,
      ...mcpConsentLocale[Language.ZH_CN].translation,
      seo: seoLocale[Language.ZH_CN],
    },
    space: spaceLocale[Language.ZH_CN].translation,
    ai: aiLocale[Language.ZH_CN].translation,
    chat: chatLocale[Language.ZH_CN].translation,
  },
  [Language.ZH_HANT]: {
    common: {
      ...interfaceLocale[Language.ZH_HANT].translation,
      ...errorLocale[Language.ZH_HANT].translation,
      ...appBuilderLocale[Language.ZH_HANT].translation,
      ...pricingLocale[Language.ZH_HANT].translation,
      ...rechargeLocale[Language.ZH_HANT].translation,
      ...adminLocale[Language.ZH_HANT].translation,
      ...privacyLocale[Language.ZH_HANT].translation,
      ...termsLocale[Language.ZH_HANT].translation,
      ...aupLocale[Language.ZH_HANT].translation,
      ...footerLocale[Language.ZH_HANT].translation,
      ...localFirstLocale[Language.ZH_HANT].translation,
      ...openAuditableLocale[Language.ZH_HANT].translation,
      ...homeLandingLocale[Language.ZH_HANT].translation,
      ...homeLandingV2Locale[Language.ZH_HANT]!.translation,
      ...mcpConsentLocale[Language.ZH_HANT].translation,
      seo: seoLocale[Language.ZH_HANT],
    },
    space: spaceLocale[Language.ZH_HANT].translation,
    ai: aiLocale[Language.ZH_HANT].translation,
    chat: chatLocale[Language.ZH_HANT].translation,
  },
  [Language.JA]: {
    common: {
      ...interfaceLocale[Language.JA].translation,
      ...errorLocale[Language.JA].translation,
      ...appBuilderLocale[Language.JA].translation,
      ...pricingLocale[Language.JA].translation,
      ...rechargeLocale[Language.JA].translation,
      ...adminLocale[Language.JA].translation,
      ...privacyLocale[Language.JA].translation,
      ...termsLocale[Language.JA].translation,
      ...aupLocale[Language.JA].translation,
      ...footerLocale[Language.JA].translation,
      ...localFirstLocale[Language.JA].translation,
      ...openAuditableLocale[Language.JA].translation,
      ...homeLandingLocale[Language.JA].translation,
      ...homeLandingV2Locale[Language.JA]!.translation,
      ...mcpConsentLocale[Language.JA].translation,
      seo: seoLocale[Language.JA],
    },
    space: spaceLocale[Language.JA].translation,
    ai: aiLocale[Language.JA].translation,
    chat: chatLocale[Language.JA].translation,
  },
  [Language.KO]: {
    common: {
      ...((interfaceLocale as any)[Language.KO]?.translation ?? interfaceLocale[Language.EN].translation),
      ...((errorLocale as any)[Language.KO]?.translation ?? errorLocale[Language.EN].translation),
      ...((appBuilderLocale as any)[Language.KO]?.translation ?? appBuilderLocale[Language.EN].translation),
      ...((pricingLocale as any)[Language.KO]?.translation ?? pricingLocale[Language.EN].translation),
      ...((rechargeLocale as any)[Language.KO]?.translation ?? rechargeLocale[Language.EN].translation),
      ...((adminLocale as any)[Language.KO]?.translation ?? adminLocale[Language.EN].translation),
      ...((privacyLocale as any)[Language.KO]?.translation ?? privacyLocale[Language.EN].translation),
      ...((termsLocale as any)[Language.KO]?.translation ?? termsLocale[Language.EN].translation),
      ...((aupLocale as any)[Language.KO]?.translation ?? aupLocale[Language.EN].translation),
      ...((footerLocale as any)[Language.KO]?.translation ?? footerLocale[Language.EN].translation),
      ...((localFirstLocale as any)[Language.KO]?.translation ?? localFirstLocale[Language.EN].translation),
      ...((openAuditableLocale as any)[Language.KO]?.translation ?? openAuditableLocale[Language.EN].translation),
      ...((homeLandingLocale as any)[Language.KO]?.translation ?? homeLandingLocale[Language.EN].translation),
      ...homeLandingV2Locale[Language.KO]!.translation,
      ...((mcpConsentLocale as any)[Language.KO]?.translation ?? mcpConsentLocale[Language.EN].translation),
      seo: seoLocale[Language.KO],
    },
    space: (spaceLocale as any)[Language.KO]?.translation ?? spaceLocale[Language.EN].translation,
    ai: (aiLocale as any)[Language.KO]?.translation ?? aiLocale[Language.EN].translation,
    chat: (chatLocale as any)[Language.KO]?.translation ?? chatLocale[Language.EN].translation,
  },
  [Language.DE]: {
    common: {
      ...withFallback(interfaceLocale, Language.DE),
      ...withFallback(errorLocale, Language.DE),
      ...appBuilderLocale[Language.EN].translation,
      ...withFallback(pricingLocale, Language.DE),
      ...withFallback(rechargeLocale, Language.DE),
      ...adminLocale[Language.EN].translation,
      ...privacyLocale[Language.EN].translation,
      ...termsLocale[Language.EN].translation,
      ...aupLocale[Language.EN].translation,
      ...footerLocale[Language.EN].translation,
      ...withFallback(localFirstLocale, Language.DE),
      ...openAuditableLocale[Language.EN].translation,
      ...homeLandingLocale[Language.EN].translation,
      ...homeLandingV2Locale[Language.EN]!.translation,
      ...withFallback(mcpConsentLocale, Language.DE),
      seo: seoLocale[Language.EN],
    },
    space: withFallback(spaceLocale, Language.DE),
    ai: withFallback(aiLocale, Language.DE),
    chat: withFallback(chatLocale, Language.DE),
  },
  [Language.ES]: {
    common: {
      ...withFallback(interfaceLocale, Language.ES),
      ...withFallback(errorLocale, Language.ES),
      ...appBuilderLocale[Language.EN].translation,
      ...withFallback(pricingLocale, Language.ES),
      ...withFallback(rechargeLocale, Language.ES),
      ...adminLocale[Language.EN].translation,
      ...privacyLocale[Language.EN].translation,
      ...termsLocale[Language.EN].translation,
      ...aupLocale[Language.EN].translation,
      ...footerLocale[Language.EN].translation,
      ...withFallback(localFirstLocale, Language.ES),
      ...openAuditableLocale[Language.EN].translation,
      ...homeLandingLocale[Language.EN].translation,
      ...homeLandingV2Locale[Language.EN]!.translation,
      ...withFallback(mcpConsentLocale, Language.ES),
      seo: seoLocale[Language.EN],
    },
    space: withFallback(spaceLocale, Language.ES),
    ai: withFallback(aiLocale, Language.ES),
    chat: withFallback(chatLocale, Language.ES),
  },
};

export const i18nConfig = {
  ...i18nBaseConfig,
  resources,
};
