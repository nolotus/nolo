// Zero-dependency React 19 / SSR bindings for @nolo/i18n.
// Provides both clean App API (I18nProvider, useT) and i18next-compatible
// bindings (I18nextProvider, useTranslation, withTranslation, initReactI18next).

import React, {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import defaultI18n, {
  type I18nInstance,
  type TFunction,
  type TOptions,
} from "./core";
import type { MessageDictionary, MessageKey, RichValues } from "./types";

let registeredI18n: I18nInstance = defaultI18n;

function isValidI18nInstance(instance: unknown): instance is I18nInstance {
  return (
    Boolean(instance) &&
    typeof instance === "object" &&
    typeof (instance as I18nInstance).on === "function" &&
    typeof (instance as I18nInstance).off === "function" &&
    typeof (instance as I18nInstance).getFixedT === "function"
  );
}

export function setI18n(instance: I18nInstance): void {
  if (!isValidI18nInstance(instance)) return;
  registeredI18n = instance;
}

export function getI18n(): I18nInstance {
  return registeredI18n;
}

export const initReactI18next = {
  type: "3rdParty" as const,
  init(instance: I18nInstance) {
    setI18n(instance);
  },
};

export interface I18nContextValue {
  i18n: I18nInstance;
  defaultNS?: string | readonly string[];
}

export const I18nContext = createContext<I18nContextValue | null>(null);

export interface I18nextProviderProps {
  i18n: I18nInstance;
  defaultNS?: string | readonly string[];
  children?: ReactNode;
}

export function I18nextProvider({ i18n, defaultNS, children }: I18nextProviderProps) {
  const safeI18n = isValidI18nInstance(i18n) ? i18n : registeredI18n;
  const value = useMemo<I18nContextValue>(
    () => ({ i18n: safeI18n, defaultNS }),
    [safeI18n, defaultNS],
  );
  return React.createElement(I18nContext.Provider, { value }, children);
}

/** Clean alias for Nolo Apps using `@nolo/i18n/react`. */
export const I18nProvider = I18nextProvider;

function wrapReactRichNode(node: ReactNode, keyIndex: number): ReactNode {
  if (isValidElement(node) && node.key == null) {
    return cloneElement(node, { key: `r${keyIndex}` });
  }
  return node;
}

const wrappedRichFunctions = new WeakSet<Function>();
const revisions = new WeakMap<I18nInstance, { rev: number }>();

function ensureRevisionTracker(i18n: I18nInstance) {
  let state = revisions.get(i18n);
  if (!state) {
    state = { rev: 0 };
    revisions.set(i18n, state);
    const bump = () => {
      state!.rev += 1;
    };
    i18n.on("languageChanged", bump);
    i18n.on("added", bump);
    i18n.on("removed", bump);
    i18n.on("initialized", bump);
  }
  return state;
}

export type UseTranslationResponse = [TFunction, I18nInstance, boolean] & {
  t: TFunction;
  i18n: I18nInstance;
  ready: boolean;
};

export function useTranslation(
  ns?: string | readonly string[],
  options?: { keyPrefix?: string; i18n?: I18nInstance; useSuspense?: boolean },
): UseTranslationResponse {
  const ctx = useContext(I18nContext);
  const candidate = options?.i18n ?? ctx?.i18n ?? registeredI18n;
  const i18n = isValidI18nInstance(candidate) ? candidate : registeredI18n;
  const effectiveNs = ns ?? ctx?.defaultNS;
  const nsKey = Array.isArray(effectiveNs) ? effectiveNs.join(",") : (effectiveNs ?? "");
  const keyPrefix = options?.keyPrefix;

  const state = ensureRevisionTracker(i18n);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      i18n.on("languageChanged", onStoreChange);
      i18n.on("added", onStoreChange);
      i18n.on("removed", onStoreChange);
      i18n.on("initialized", onStoreChange);
      return () => {
        i18n.off("languageChanged", onStoreChange);
        i18n.off("added", onStoreChange);
        i18n.off("removed", onStoreChange);
        i18n.off("initialized", onStoreChange);
      };
    },
    [i18n],
  );
  const getSnapshot = useCallback(() => state.rev, [state]);
  const rev = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const t = useMemo(() => {
    const baseT = i18n.getFixedT(null, effectiveNs ?? null, keyPrefix);
    const coreRich = baseT.rich;
    // Delegate to core's single-pass raw-template rich renderer with React auto-keying.
    if (coreRich && !wrappedRichFunctions.has(coreRich)) {
      const wrappedRich = <TNode = ReactNode>(
        key: string,
        tags: RichValues<TNode>,
        opts?: TOptions,
        wrapNode?: (node: TNode, keyIndex: number) => TNode,
      ) =>
        coreRich(
          key,
          tags,
          opts,
          wrapNode ?? (wrapReactRichNode as unknown as (node: TNode, keyIndex: number) => TNode),
        );
      wrappedRichFunctions.add(wrappedRich);
      baseT.rich = wrappedRich;
    }
    return baseT;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i18n, nsKey, keyPrefix, rev]);

  return useMemo(() => {
    const ready = i18n.isInitialized;
    const res = [t, i18n, ready] as UseTranslationResponse;
    res.t = t;
    res.i18n = i18n;
    res.ready = ready;
    return res;
  }, [t, i18n, rev]);
}

/**
 * Clean typed hook for Nolo Apps:
 * `const t = useT<typeof enMessages>();`
 * Supports `t("hero.title")`, `t("key", "default", opts)`, and
 * `t.rich("legal", { terms: (c) => <a ...>{c}</a> })`.
 */
export function useT<TMessages extends MessageDictionary = MessageDictionary>(
  ns?: string,
) {
  const { t } = useTranslation(ns);
  return t as {
    (key: MessageKey<TMessages> | (string & {}), options?: TOptions | string): string;
    (
      key: MessageKey<TMessages> | (string & {}),
      defaultValue: string,
      options?: TOptions,
    ): string;
    rich(
      key: MessageKey<TMessages> | (string & {}),
      tags: RichValues<ReactNode>,
      options?: TOptions,
    ): ReactNode;
  };
}

export interface WithTranslation {
  t: TFunction;
  i18n: I18nInstance;
  tReady: boolean;
}

export function withTranslation(ns?: string | readonly string[]) {
  return function wrap<P extends WithTranslation>(
    Component: ComponentType<P>,
  ): ComponentType<Omit<P, keyof WithTranslation>> {
    function Translated(props: Omit<P, keyof WithTranslation>) {
      const { t, i18n, ready } = useTranslation(ns);
      return React.createElement(Component, {
        ...(props as unknown as P),
        t,
        i18n,
        tReady: ready,
      });
    }
    Translated.displayName = `withTranslation(${Component.displayName || Component.name || "Component"})`;
    return Translated;
  };
}
