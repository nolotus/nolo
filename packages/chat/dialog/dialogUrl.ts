import { buildRoutableContentPath } from "create/space/contentKeyUtils";

export const buildDialogUrl = (
  dialogKey: string,
  spaceId?: string | null,
  userId?: string | null,
): string =>
  buildRoutableContentPath({
    contentKey: dialogKey,
    type: "dialog",
    spaceId,
    userId: userId ?? undefined,
  });
