import i18n from "app/i18n/fastI18n";
import { initReactI18next } from "app/i18n/react";
import { Language } from "app/i18n/types";
import { i18nBaseConfig } from "./i18n.base";

i18n.use(initReactI18next).init({
  ...i18nBaseConfig,
  lng: Language.ZH_CN,
  fallbackLng: {
    [Language.EN]: [Language.EN],
    [Language.ZH_CN]: [Language.ZH_CN, Language.EN],
    [Language.ZH_HANT]: [Language.ZH_HANT, Language.ZH_CN, Language.EN],
    [Language.JA]: [Language.JA, Language.EN],
    [Language.DE]: [Language.DE, Language.EN],
    [Language.ES]: [Language.ES, Language.EN],
    default: [Language.EN],
  },
});

export default i18n;
