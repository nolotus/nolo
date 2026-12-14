import { flushSync } from "react-dom";

import { shouldAutoRouteViewTransition } from "app/viewTransitions";
import {
  clearStackNavDirection,
  setStackNavDirection,
  stackNavDirectionForPaths,
  type StackNavDirection,
} from "app/stackNavViewTransitions";
import type { BeforeCommitInfo } from "app-contracts/routing/react";

/**
 * bun-nolo main-site View Transition & Stack Navigator adapter.
 *
 * Kept strictly in the platform layer so Router Core and React Adapter have
 * zero dependency on `react-dom`, `app/viewTransitions`, or `app/stackNavViewTransitions`.
 */
export function handleMainSiteBeforeCommit({
  action,
  from,
  to,
  commit,
}: BeforeCommitInfo): void {
  const doc = typeof document !== "undefined" ? (document as any) : null;
  const autoPlazaDetailVt =
    action === "POP" && shouldAutoRouteViewTransition(from.pathname, to.pathname);

  const stackNavDir: StackNavDirection | null =
    action === "PUSH" || action === "POP"
      ? stackNavDirectionForPaths(from.pathname, to.pathname)
      : null;

  const useTransition =
    action !== "REPLACE" &&
    !!doc?.startViewTransition &&
    (doc?.documentElement?.dataset?.noloRouteViewTransition === "1" ||
      autoPlazaDetailVt ||
      stackNavDir !== null);

  if (useTransition) {
    if ((autoPlazaDetailVt || stackNavDir !== null) && doc?.documentElement) {
      doc.documentElement.dataset.noloRouteViewTransition = "1";
    }
    setStackNavDirection(stackNavDir);
    const transition = doc.startViewTransition(() => {
      flushSync(() => {
        commit();
      });
    });
    Promise.resolve(transition?.finished)
      .catch(() => undefined)
      .finally(() => {
        try {
          delete doc.documentElement.dataset.noloRouteViewTransition;
        } catch {
          // ignore
        }
        clearStackNavDirection();
      });
  } else {
    clearStackNavDirection();
    commit();
  }
}
