import type { DialogTurnMethod, DialogTurnRequests, DialogTurnResult } from "shared/contracts/dialogTurnAuthority";
import type {
  AuthorityBatchOperation,
  AuthorityIteratorOptions,
} from "./authorityStoreTypes";

export const CLI_AUTHORITY_BROKER_PROTOCOL_VERSION = 2;
export const MAX_BROKER_ITERATE_PAGE_LIMIT = 1000;

export const dialogTurnBrokerMethods = {
  dialogTurnGetState: "getDialogTurnState",
  dialogTurnBegin: "beginDialogTurn",
  dialogTurnHeartbeat: "heartbeatDialogTurn",
  dialogTurnEnd: "endDialogTurn",
  dialogTurnCommit: "commitDialogTurn",
  dialogTurnPatchMetadata: "patchDialogMetadata",
} as const satisfies Record<string, DialogTurnMethod>;
type TurnBrokerType = keyof typeof dialogTurnBrokerMethods;
type TurnBrokerMethod<T extends TurnBrokerType> = typeof dialogTurnBrokerMethods[T];
type TurnBrokerRequest = { [T in TurnBrokerType]: { type: T; input: DialogTurnRequests[TurnBrokerMethod<T>] } }[TurnBrokerType];
type TurnBrokerResult = { [T in TurnBrokerType]: { type: T; response: DialogTurnResult<TurnBrokerMethod<T>> } }[TurnBrokerType];

export type CliAuthorityBrokerRequest =
  | TurnBrokerRequest
  | { type: "status"; includeLocation?: true }
  | { type: "open" }
  | { type: "close" }
  | { type: "shutdown" }
  | { type: "get"; key: string }
  | { type: "batchGet"; keys: string[] }
  | { type: "conditionalDelete"; key: string; expectedRevision: number }
  | { type: "conditionalPut"; key: string; expectedRevision: number | null; value: unknown }
  | { type: "put"; key: string; value: unknown }
  | { type: "del"; key: string }
  | { type: "batchWrite"; ops: AuthorityBatchOperation[] }
  | {
      type: "iterator";
      options?: AuthorityIteratorOptions;
      cursor?: string | null;
      /** Maximum entries in this response page, not the total iterator limit. */
      limit?: number;
    };

export type CliAuthorityBrokerBatchGetItem =
  | { ok: true; value: unknown }
  | { ok: false; error: { code: string; message: string; retryable?: boolean } };

export type CliAuthorityBrokerIteratorPage = {
  entries: Array<[string, unknown]>;
  nextCursor: string | null;
  done: boolean;
};

export type CliAuthorityBrokerSuccessResponse =
  | { ok: true; result: TurnBrokerResult }
  | { ok: true; result: { type: "status"; location?: string; protocolVersion?: number } }
  | { ok: true; result: { type: "open" | "close" | "put" | "del" | "batchWrite" | "shutdown" } }
  | { ok: true; result: { type: "conditionalPut" | "conditionalDelete"; status: "updated" | "conflict" } }
  | { ok: true; result: { type: "get"; value: unknown } }
  | { ok: true; result: { type: "batchGet"; items: CliAuthorityBrokerBatchGetItem[] } }
  | { ok: true; result: { type: "iterator"; page: CliAuthorityBrokerIteratorPage } };

export type CliAuthorityBrokerErrorResponse = {
  ok: false;
  error: {
    code: string;
    message: string;
    retryable?: boolean;
  };
};

export type CliAuthorityBrokerResponse =
  | CliAuthorityBrokerSuccessResponse
  | CliAuthorityBrokerErrorResponse;
