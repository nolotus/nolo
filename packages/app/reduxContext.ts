import { useContext } from "react";
import { ReactReduxContext } from "react-redux";

/** Optional useStore() for legacy Redux Provider bridges. */
export const useOptionalReduxStore = () => useContext(ReactReduxContext)?.store;
