import { useContext } from "react";
import { ReactReduxContext } from "core/plainStoreReact";

/** Optional useStore() for legacy Redux Provider bridges. */
export const useOptionalReduxStore = () => useContext(ReactReduxContext)?.store;
