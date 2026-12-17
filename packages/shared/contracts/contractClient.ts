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
  createInProcessFetch,
  type ApiFetchFn,
  type ApiProcedureContract,
  type ApiRequestDispatcher,
  type ApiResult,
  type CallApiProcedureOptions,
} from "./apiContract";

const DEFAULT_IN_PROCESS_BASE_URL = "http://nolo.internal";
const MAX_TIMEOUT_MS = 2_147_483_647;
const FORBIDDEN_CONTRACT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeTimeoutMs(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.min(value, MAX_TIMEOUT_MS)
    : undefined;
}

export type ContractMap = Record<string, ApiProcedureContract<any, any>>;

interface CreateContractClientBaseOptions {
  authToken?: string;
  getAuthToken?: () => string | undefined | Promise<string | undefined>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  envelope?: CallApiProcedureOptions["envelope"];
}

export type CreateContractClientOptions =
  | (CreateContractClientBaseOptions & {
      /** Base origin for HTTP calls (pass `""` for browser same-origin relative URLs). */
      baseUrl: string | (() => string);
      dispatch?: never;
      fetchImpl?: ApiFetchFn;
    })
  | (CreateContractClientBaseOptions & {
      /** In-process request dispatcher (e.g. `createRouteTableDispatcher`) to avoid loopback HTTP during SSR or tests. */
      dispatch: ApiRequestDispatcher;
      /** Optional synthetic origin for in-process `Request` URLs (defaults to `http://nolo.internal`). */
      baseUrl?: string | (() => string);
      fetchImpl?: never;
    });

export interface ContractCallOverrides {
  authToken?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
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
  if (options.baseUrl === undefined && !options.dispatch) {
    throw new Error("createContractClient requires either `baseUrl` or `dispatch`");
  }
  const resolvedFetchImpl =
    options.fetchImpl ??
    (options.dispatch ? createInProcessFetch(options.dispatch) : undefined);

  const entries = Object.entries(contracts).map(([name, contract]) => {
    if (FORBIDDEN_CONTRACT_KEYS.has(name)) {
      throw new Error(`createContractClient: forbidden contract key "${name}"`);
    }
    const call = async (input?: unknown, overrides?: ContractCallOverrides) => {
      const baseUrl =
        typeof options.baseUrl === "function"
          ? options.baseUrl()
          : (options.baseUrl ?? DEFAULT_IN_PROCESS_BASE_URL);
      const authToken =
        overrides?.authToken ??
        (options.getAuthToken ? await options.getAuthToken() : options.authToken);

      const mergedHeaders =
        options.headers || overrides?.headers
          ? { ...(options.headers ?? {}), ...(overrides?.headers ?? {}) }
          : undefined;

      const timeoutMs =
        normalizeTimeoutMs(overrides?.timeoutMs) ?? normalizeTimeoutMs(options.timeoutMs);

      return callApiProcedure(contract, input, {
        baseUrl,
        ...(authToken ? { authToken } : {}),
        ...(mergedHeaders ? { headers: mergedHeaders } : {}),
        ...(overrides?.signal ? { signal: overrides.signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(resolvedFetchImpl ? { fetchImpl: resolvedFetchImpl } : {}),
        envelope: overrides?.envelope ?? options.envelope ?? "standard",
      });
    };

    return [name, call] as const;
  });

  return Object.fromEntries(entries) as ContractClient<TContracts>;
}
