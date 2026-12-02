import { mkdir, writeFile } from "node:fs/promises";
import { resources } from "../../packages/app/i18n/i18n.config.ts";

export function projectGuestLocale({ common }) {
  return {
    common: {
      homeLandingV2: common.homeLandingV2,
      home: common.home,
      login: common.login,
      switchLanguage: common.switchLanguage ?? "Switch language",
      language: common.language ?? "Language",
      common: { actions: common.common.actions },
      topbar: {
        pricing: common.topbar.pricing,
        switchToLight: common.topbar.switchToLight,
        switchToDark: common.topbar.switchToDark,
      },
      downloadClient: common.downloadClient,
      collapseSidebar: common.collapseSidebar,
      expandSidebar: common.expandSidebar,
      // MainLayout also renders these outside HomeLanding, including deferred/error UI.
      footer: { legal: common.footer.legal, rights: common.footer.rights, tagline: common.footer.tagline, product: common.footer.product },
      terms: { title: common.terms.title },
      privacy: { title: common.privacy.title },
      aup: { title: common.aup.title },
      downloadClientPromptTitle: common.downloadClientPromptTitle,
      downloadClientPromptSub: common.downloadClientPromptSub,
      downloadNowShort: common.downloadNowShort,
      close: common.close,
      pageContentError: {
        title: common.pageContentError.title,
        description: common.pageContentError.description,
        refresh: common.pageContentError.refresh,
      },
      seo: { home: { title: common.seo.home.title, description: common.seo.home.description } },
    },
  };
}

export async function writeClientLocaleFiles(outputDir = "public/locales") {
  await mkdir(outputDir, { recursive: true });
  await Promise.all(Object.entries(resources).flatMap(([language, namespaces]) => {
    const path = `${outputDir}/${encodeURIComponent(language)}`;
    return [
      writeFile(`${path}.json`, JSON.stringify(namespaces)),
      writeFile(`${path}.guest.json`, JSON.stringify(projectGuestLocale(namespaces))),
    ];
  }));
}
