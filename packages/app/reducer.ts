// All business slices have moved to per-domain stores. Redux temporarily
// provides dispatch, thunk extra and a subscription shell for legacy callers.
export const reducer = {};

export type RootReducer = typeof reducer;
export type ReduxShellState = Readonly<Record<string, never>>;

// Allocate per store: the root is also the key for per-store domain bindings.
export function createReduxShell() {
  return (state: ReduxShellState = {}): ReduxShellState => state;
}
