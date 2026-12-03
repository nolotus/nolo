// Depth-bounded TypeScript 7 (tsgo) key & namespace autocomplete types.
// Capping recursion at depth 6 avoids TS2589 on large nested dictionaries.
// Uses `T extends object` so both `as const` objects and `interface` dictionaries work.

type NextDepth = [1, 2, 3, 4, 5, never];

export type MessageDictionary = {
  readonly [key: string]: string | readonly unknown[] | MessageDictionary | unknown;
};

export type MessageKey<T, D extends number = 0> = [D] extends [never]
  ? never
  : T extends object
    ? {
        [K in keyof T & string]: T[K] extends string
          ? K
          : T[K] extends readonly unknown[]
            ? K
            : T[K] extends object
              ? `${K}.${MessageKey<T[K], NextDepth[D]>}`
              : never;
      }[keyof T & string]
    : never;

export type NamespaceKey<T, D extends number = 0> = [D] extends [never]
  ? never
  : T extends object
    ? {
        [K in keyof T & string]: T[K] extends readonly unknown[]
          ? never
          : T[K] extends object
            ? K | `${K}.${NamespaceKey<T[K], NextDepth[D]>}`
            : never;
      }[keyof T & string]
    : never;

export type MessageAt<T, P extends string> = P extends `${infer Head}.${infer Tail}`
  ? Head extends keyof T
    ? MessageAt<T[Head], Tail>
    : never
  : P extends keyof T
    ? T[P]
    : never;

export type RichTagFn<TNode = unknown> = (chunks: (string | TNode)[]) => TNode | string;
export type RichValues<TNode = unknown> = Record<string, RichTagFn<TNode>>;
export type RichNodeWrapper<TNode = unknown> = (node: TNode, keyIndex: number) => TNode;
