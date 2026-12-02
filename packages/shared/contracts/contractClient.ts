/**
 * Cross-platform typed contract client factory for Web, React Native, Desktop, and CLI.
 *
 * Design principles (AI-friendly + human-readable):
 * - Zero Proxy magic: builds a plain object with one typed async method per contract.
 * - Zero codegen & zero external dependencies: infers input/output types directly
 *   from Valibot `ApiProcedureContract` definitions.
 * - Dynamic token resolution (`getAuthToken`) so Web/RN/CLI share one client instance
 *   across token refreshes, with optional per-call `signal`/`headers`/`authToken`.
 */
import {
  callApiProcedure,
  type ApiProcedureContract,
  type ApiResult,
  type CallApiProcedureOptions,
} from "desktop-runtime/apiContract";

export type ContractMap = Record<string, ApiProcedureContract<any, any>>;

export interface CreateContractClientOptions {
  baseUrl: string | (() => string);
  authToken?: string;
  getAuthToken?: () => string | undefined | Promise<string | undefined>;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  envelope?: CallApiProcedureOptions["envelope"];
}

export interface ContractCallOverrides {
  authToken?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  envelope?: CallApiProcedureOptions["envelope"];
}

type ContractInput<C> =
  C extends ApiProcedureContract<infer TInput, any> ? TInput : never;
type ContractOutput<C> =
  C extends ApiProcedureContract<any, infer TOutput> ? TOutput : never;

export type ContractClient<TContracts extends ContractMap> = {
  [K in keyof TContracts]: undefined extends ContractInput<TContracts[K]>
    ? (
        input?: ContractInput<TContracts[K]>,
        overrides?: ContractCallOverrides,
      ) => Promise<ApiResult<ContractOutput<TContracts[K]>>>
    : (
        input: ContractInput<TContracts[K]>,
        overrides?: ContractCallOverrides,
      ) => Promise<ApiResult<ContractOutput<TContracts[K]>>>;
};

export function createContractClient<TContracts extends ContractMap>(
  contracts: TContracts,
  options: CreateContractClientOptions,
): ContractClient<TContracts> {
  const entries = Object.entries(contracts).map(([name, contract]) => {
    const call = async (input?: unknown, overrides?: ContractCallOverrides) => {
      const baseUrl =
        typeof options.baseUrl === "function" ? options.baseUrl() : options.baseUrl;
      const authToken =
        overrides?.authToken ??
        (options.getAuthToken ? await options.getAuthToken() : options.authToken);

      const mergedHeaders =
        options.headers || overrides?.headers
          ? { ...(options.headers ?? {}), ...(overrides?.headers ?? {}) }
          : undefined;

      return callApiProcedure(contract, input, {
        baseUrl,
        ...(authToken ? { authToken } : {}),
        ...(mergedHeaders ? { headers: mergedHeaders } : {}),
        ...(overrides?.signal ? { signal: overrides.signal } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        envelope: overrides?.envelope ?? options.envelope ?? "standard",
      });
    };

    return [name, call] as const;
  });

  return Object.fromEntries(entries) as ContractClient<TContracts>;
}
