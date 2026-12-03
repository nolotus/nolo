/**
 * Shared Valibot API procedure contracts for User Secrets (`/api/user-secrets*`).
 *
 * Lives in `shared/contracts/` (public role) so Web, Desktop, CLI, and Server
 * share exact route paths, auth modes, key validation, and runtime schemas.
 */
import * as v from "valibot";
import { defineApiContract } from "desktop-runtime/apiContract";

export const USER_SECRETS_API_PATHS = Object.freeze({
  list: "/api/user-secrets",
  get: "/api/user-secrets/get",
  set: "/api/user-secrets/set",
  remove: "/api/user-secrets/delete",
} as const);

export const UserSecretKeySchema = v.pipe(
  v.string(),
  v.regex(/^[A-Z0-9_]{1,64}$/, "key must match /^[A-Z0-9_]{1,64}$/"),
);

export const UserSecretGetInputSchema = v.object({
  presetId: v.pipe(v.string(), v.minLength(1)),
});

export const UserSecretSetInputSchema = v.object({
  key: UserSecretKeySchema,
  value: v.pipe(v.string(), v.minLength(1)),
});

export const UserSecretDeleteInputSchema = v.object({
  key: v.pipe(v.string(), v.minLength(1)),
});

export const userSecretsListContract = defineApiContract({
  method: "GET",
  path: USER_SECRETS_API_PATHS.list,
  auth: "required",
  input: v.optional(v.record(v.string(), v.unknown())),
  output: v.object({
    success: v.literal(true),
    secrets: v.record(v.string(), v.string()),
  }),
});

export const userSecretsGetContract = defineApiContract({
  method: "GET",
  path: USER_SECRETS_API_PATHS.get,
  auth: "required",
  input: UserSecretGetInputSchema,
  output: v.object({
    success: v.literal(true),
    presetId: v.string(),
    value: v.string(),
  }),
});

export const userSecretsSetContract = defineApiContract({
  method: "POST",
  path: USER_SECRETS_API_PATHS.set,
  auth: "required",
  input: UserSecretSetInputSchema,
  output: v.object({
    success: v.literal(true),
    key: v.string(),
    masked: v.string(),
  }),
});

export const userSecretsDeleteContract = defineApiContract({
  method: "POST",
  path: USER_SECRETS_API_PATHS.remove,
  auth: "required",
  input: UserSecretDeleteInputSchema,
  output: v.object({
    success: v.literal(true),
    deleted: v.string(),
  }),
});

export const USER_SECRETS_API_CONTRACTS = Object.freeze([
  userSecretsListContract,
  userSecretsGetContract,
  userSecretsSetContract,
  userSecretsDeleteContract,
] as const);

export type UserSecretSetInput = v.InferOutput<typeof UserSecretSetInputSchema>;
export type UserSecretDeleteInput = v.InferOutput<typeof UserSecretDeleteInputSchema>;
