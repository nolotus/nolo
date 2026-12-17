import { resolveCredentialEnvironment } from "core/credentialEnvironment";
import {
  createProviderCredentialIdentity,
  type ProviderApiKeySource,
  type ProviderCredentialIdentity,
} from "./providerCredential";
import {
  resolveProviderCredentialIdentity,
  type ProviderCredentialRegistryReadStore,
} from "./providerCredentialRegistryResolver";

export type RuntimeCredentialEnv = Record<string, string | undefined>;

export function resolveProviderAccountAlias(
  provider: string,
  env: RuntimeCredentialEnv = process.env,
): string | undefined {
  const normalized = provider.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  if (!normalized) return undefined;
  return (
    env[`NOLO_${normalized}_ACCOUNT_ALIAS`]?.trim() ||
    env[`${normalized}_ACCOUNT_ALIAS`]?.trim() ||
    undefined
  );
}

const credentialEnvironment = (env: RuntimeCredentialEnv) => {
  // 与其它凭据路径共用同一套环境判定（core/credentialEnvironment）；缺省仍是 undefined。
  return resolveCredentialEnvironment(env);
};

export async function resolveRuntimeProviderCredential({
  provider,
  apiKey,
  apiKeySource,
  env = process.env,
  registryStore,
  at,
}: {
  provider: string;
  apiKey?: string | null;
  apiKeySource: ProviderApiKeySource;
  env?: RuntimeCredentialEnv;
  registryStore?: ProviderCredentialRegistryReadStore;
  at?: string;
}): Promise<ProviderCredentialIdentity | undefined> {
  const identity = createProviderCredentialIdentity({
    provider,
    apiKey,
    apiKeySource,
    providerAccountAlias: resolveProviderAccountAlias(provider, env),
    environment: credentialEnvironment(env),
  });
  return resolveProviderCredentialIdentity({
    store: registryStore,
    provider,
    identity,
    at,
  });
}
