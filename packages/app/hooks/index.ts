import type { AppDispatch } from "app/store";
import { useDispatch } from "core/plainStoreReact";

export const useAppDispatch: () => AppDispatch = useDispatch;
