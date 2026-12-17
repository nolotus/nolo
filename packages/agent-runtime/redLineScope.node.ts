/**
 * Node/Bun AsyncLocalStorage backing for `ai/context/redLineLedger`'s active
 * turn red-line scope.
 *
 * Kept inside `agent-runtime` (never imported by browser client bundles) so
 * `packages/ai/context/redLineLedger.ts` remains 100% pure & browser-safe
 * under both `Bun.build({ target: "browser" })` and `esbuild` `platform: "browser"`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  registerActiveRedLineScopeHooks,
  type DeniedExecutionTargets,
} from "../ai/context/redLineLedger";

const activeRedLineAls = new AsyncLocalStorage<DeniedExecutionTargets>();

registerActiveRedLineScopeHooks({
  run<T>(targets: DeniedExecutionTargets, fn: () => T): T {
    return activeRedLineAls.run(targets, fn);
  },
  get(): DeniedExecutionTargets | undefined {
    return activeRedLineAls.getStore();
  },
});

export { activeRedLineAls };
