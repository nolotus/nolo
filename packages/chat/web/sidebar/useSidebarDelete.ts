import { useCallback } from "react";
import { useAppDispatch } from "app/store";
import { deleteDbKey } from "app/hooks/deleteDbKey";
import {
  useDeleteContentEntry,
  type DeleteContentCommand,
} from "create/space/components/useDeleteContentEntry";

/** Shared sidebar delete hook unifying dispatch(deleteDbKey) + useDeleteContentEntry across all sidebar hosts. */
export function useSidebarDelete() {
  const dispatch = useAppDispatch();
  const runDelete = useCallback<DeleteContentCommand>(
    (input, spaceId, options) => dispatch(deleteDbKey(input, spaceId, options)),
    [dispatch],
  );
  return useDeleteContentEntry(runDelete);
}
