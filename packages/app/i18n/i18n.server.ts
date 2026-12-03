// app/i18n/i18n.server.ts
// Server-side i18n instance + pre-cached per-language read-only pool
// (eliminates per-request cloneInstance + init overhead in SSR/auth handlers).

import i18n, { type I18nInstance, type TFunction } from "./fastI18n";
import { Language } from "app/i18n/types";
import { matchLanguageTag } from "./requestLanguage";
import { i18nConfig } from "./i18n.config";

const i18nServer: I18nInstance = i18n.createInstance();
i18nServer.init(i18nConfig);

const serverInstancePool = new Map<Language, I18nInstance>();
const serverDefaultTPool = new Map<Language, TFunction>();

// Pre-warm all 7 supported languages once at module load (bounded, immune to
// untrusted Accept-Language cache exhaustion).
for (const lng of Object.values(Language)) {
  const inst = i18nServer.cloneInstance({ lng });
  inst.init();
  serverInstancePool.set(lng, inst);
  serverDefaultTPool.set(lng, inst.getFixedT(lng, "common"));
}

function normalizeServerLanguage(raw?: string | null): Language {
  if (!raw) return Language.EN;
  return matchLanguageTag(raw) ?? Language.EN;
}

/**
 * Returns a pre-initialized, read-only i18n instance bound to the normalized
 * supported `Language` (O(1) Map lookup, zero per-request clone/init cost).
 * Callers must not mutate the returned instance.
 */
export function getServerI18n(lng?: string | null): I18nInstance {
  const normalized = normalizeServerLanguage(lng);
  return serverInstancePool.get(normalized)!;
}

/** Returns a fast fixed translator for `lng` (defaults to `common` namespace). */
export function getServerT(lng?: string | null, ns?: string): TFunction {
  const normalized = normalizeServerLanguage(lng);
  if (!ns || ns === "common") {
    return serverDefaultTPool.get(normalized)!;
  }
  return serverInstancePool.get(normalized)!.getFixedT(normalized, ns);
}

export default i18nServer;
