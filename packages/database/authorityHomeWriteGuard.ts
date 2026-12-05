import { createUserPreferenceKey, SEPARATOR } from "database/keys";

/**
 * authorityHome 记录的存储 key。
 *
 * 用 brand 而不是裸 `string`：入参是 `unknown`，若声明成 `key is string`，
 * 取反分支会把 `string` 从入参类型里减掉，调用方用 `string` 变量做提前
 * return 判断后，该变量在此后被收窄成 `never`（delete.ts id.startsWith）。
 */
export type AuthorityHomeKey = string & {
  readonly __authorityHomeKeyBrand: "authority-home";
};

/** Match the storage namespace, never client-supplied type or preference fields. */
export function isAuthorityHomeKey(key: unknown): key is AuthorityHomeKey {
  if (typeof key !== "string") return false;
  const prefix = createUserPreferenceKey.single("", "");
  const namespace = prefix.slice(0, -SEPARATOR.length);
  const suffix = createUserPreferenceKey.authorityHome("").slice(namespace.length);
  if (!key.startsWith(namespace) || !key.endsWith(suffix)) return false;
  const userId = key.slice(namespace.length, -suffix.length);
  return userId.length > 0 && key === createUserPreferenceKey.authorityHome(userId);
}

export const AUTHORITY_HOME_CONTROLLED = {
  error: "Forbidden",
  code: "AUTHORITY_HOME_CONTROLLED",
  message: "authorityHome can only be changed through the controlled authority move flow",
} as const;
