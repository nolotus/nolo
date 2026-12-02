import type { ShareActionConfig } from "share/action";
import { readAndWaitAction } from "./actions/readAndWait";
import { writeAction } from "./actions/write";
import { patchAction } from "./actions/patch";
import { upsertAction } from "./actions/upsert";
import { removeAction } from "./actions/remove";
import { purgeAction } from "./actions/purge";
import { uploadFileAction } from "./actions/upload";
import { readFileContentAction } from "./actions/fileContent";

/** Inject the current snapshot and the caller's runtime services (including its DB). */
export type DbDataAccessContext = {
  getState: () => unknown;
  extra: unknown;
};

export const dbDataAccess = {
  // Resolve the binding at call time: esbuild chunk evaluation can otherwise
  // capture an uninitialized readAction as a payload creator.
  async read(payload: Parameters<typeof import("./actions/read").readAction>[0], context: DbDataAccessContext) {
    const { readAction } = await import("./actions/read");
    return readAction(payload, context);
  },
  readAndWait: readAndWaitAction,
  write: writeAction,
  patch: patchAction,
  upsert: upsertAction,
  remove: removeAction,
  purge: purgeAction,
  upload: uploadFileAction,
  readFileContent: readFileContentAction,
  // A static edge would recreate share/action → settings → dbActionThunks → dbSlice.
  async share(config: ShareActionConfig, context: DbDataAccessContext) {
    const { shareResourceAction } = await import("share/action");
    // The legacy share signature also declares dispatch, which share never reads.
    return shareResourceAction(config, context as Parameters<typeof shareResourceAction>[1]);
  },
};
