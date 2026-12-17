import { readSpaceWorkspaceFolder } from "./spaceWorkspaces";
export interface DesktopFolderProjectGroup {
  id: string;
  name: string;
  contentKeys: string[];
}

/** Device-local desktop folder list, separate from Space and cloud Project data. */
export interface DesktopFolderProject {
  id: string;
  name: string;
  localPath: string;
  spaceId?: string | null;
  linkedContentLabels?: Record<string, string>;
  linkedContentKeys?: string[];
  archiveKey?: string;
  outcomeKeys?: string[];
  groups?: DesktopFolderProjectGroup[];
  instructions?: string;
}

export const DESKTOP_FOLDER_PROJECTS_KEY = "nolo:desktop-folder-projects:v1";

export function updateDesktopProject(
  storage: Pick<Storage, "getItem" | "setItem">,
  projectId: string,
  patch: Partial<Pick<DesktopFolderProject, "name" | "localPath" | "spaceId" | "linkedContentKeys" | "linkedContentLabels" | "archiveKey" | "outcomeKeys" | "groups" | "instructions">>,
): DesktopFolderProject {
  const raw = storage.getItem(DESKTOP_FOLDER_PROJECTS_KEY);
  let parsedRawLength = 0;
  if (raw) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("项目记录无法读取");
    }
    if (!Array.isArray(parsed)) throw new Error("项目记录无法读取");
    parsedRawLength = parsed.length;
  }
  const projects = readDesktopFolderProjects(raw);
  if (raw && parsedRawLength !== projects.length) throw new Error("项目记录包含无效或重复项，未覆盖原记录");
  const current = projects.find((p) => p.id === projectId);
  if (!current) throw new Error("项目不存在");
  if (patch.instructions !== undefined && typeof patch.instructions !== "string") {
    throw new Error("项目指令格式错误");
  }
  const updated = { ...current, ...patch, id: current.id };
  if (!updated.name.trim()) throw new Error("请填写项目名称");
  storage.setItem(DESKTOP_FOLDER_PROJECTS_KEY, JSON.stringify(projects.map((p) => p.id === projectId ? updated : p)));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(DESKTOP_FOLDER_SELECTION_EVENT));
  return updated;
}

export function readDesktopFolderProjects(raw: string | null): DesktopFolderProject[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const ids = new Set<string>();
    return value.filter((item): item is DesktopFolderProject =>
      !!item && typeof item === "object" && typeof item.id === "string" &&
      !!item.id.trim() && typeof item.name === "string" && !!item.name.trim() &&
      typeof item.localPath === "string" &&
      (item.linkedContentKeys === undefined || (Array.isArray(item.linkedContentKeys) && item.linkedContentKeys.every((key: unknown) => typeof key === "string"))) &&
      (item.outcomeKeys === undefined || (Array.isArray(item.outcomeKeys) && item.outcomeKeys.every((key: unknown) => typeof key === "string"))) &&
      (item.archiveKey === undefined || typeof item.archiveKey === "string") &&
      (item.groups === undefined || (Array.isArray(item.groups) && item.groups.every((g: unknown) =>
        !!g && typeof g === "object" &&
        typeof (g as any).id === "string" && !!(g as any).id.trim() &&
        typeof (g as any).name === "string" && !!(g as any).name.trim() &&
        Array.isArray((g as any).contentKeys) && (g as any).contentKeys.every((k: unknown) => typeof k === "string")
      ))))
      .map((item) => {
        if (item.instructions !== undefined && typeof item.instructions !== "string") {
          const { instructions: _bad, ...rest } = item;
          return rest as DesktopFolderProject;
        }
        return item;
      })
      .filter((item) => {
        const key = item.localPath.trim() ? `path:${item.localPath}` : `id:${item.id}`;
        if (seen.has(key) || ids.has(item.id)) return false;
        ids.add(item.id);
        seen.add(key);
        return true;
      });
  } catch {
    return [];
  }
}

/** A selection is a composer preference, never a mutation of an existing Run. */
export const DESKTOP_SELECTED_FOLDER_PROJECT_KEY = "nolo:desktop-selected-folder-project:v1";
export const DESKTOP_FOLDER_SELECTION_EVENT = "nolo:desktop-folder-selection";

function resolveSelectedDesktopFolder(
  projects: readonly DesktopFolderProject[], selectedId: string | null,
): DesktopFolderProject | null {
  return projects.find((project) => project.id === selectedId) ?? null;
}

/** One snapshot of the composer choice; cwd and Dialog binding must never disagree. */
export function readSelectedDesktopFolderProject(
  storage: Pick<Storage, "getItem">,
): DesktopFolderProject | null {
  return resolveSelectedDesktopFolder(
    readDesktopFolderProjects(storage.getItem(DESKTOP_FOLDER_PROJECTS_KEY)),
    storage.getItem(DESKTOP_SELECTED_FOLDER_PROJECT_KEY),
  );
}

/** Device-local composer choice. Missing/removed project never falls back to a stale path. */
export function readSelectedDesktopFolderPath(storage: Pick<Storage, "getItem">): string | null {
  return readSelectedDesktopFolderProject(storage)?.localPath ?? null;
}

/** Per-dialog device-local binding. A missing Project must not silently select a different folder. */
export const DESKTOP_DIALOG_PROJECTS_KEY = "nolo:desktop-dialog-projects:v1";
export function readDialogProjectId(storage: Pick<Storage, "getItem">, dialogKey: string): string | null {
  try {
    const raw = storage.getItem(DESKTOP_DIALOG_PROJECTS_KEY);
    const records: unknown = raw ? JSON.parse(raw) : {};
    if (!records || typeof records !== "object" || Array.isArray(records)) return null;
    if (!Object.hasOwn(records, dialogKey)) return null;
    const id = (records as Record<string, unknown>)[dialogKey];
    return typeof id === "string" && id.trim() ? id : null;
  } catch { return null; }
}
export function bindDialogToProject(
  storage: Pick<Storage, "getItem" | "setItem">, dialogKey: string, projectId: string,
): void {
  if (!dialogKey.trim() || !projectId.trim()) throw new Error("Invalid dialog/project binding");
  const raw = storage.getItem(DESKTOP_DIALOG_PROJECTS_KEY);
  let records: Record<string, string> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      records = Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "string"));
    }
  } catch { /* Keep the new binding if old JSON is malformed. */ }
  storage.setItem(DESKTOP_DIALOG_PROJECTS_KEY, JSON.stringify({ ...records, [dialogKey]: projectId }));
}

function readDesktopDefaultWorkspacePath(): string | null {
  if (typeof window === "undefined") return null;
  return window.__NOLO_DESKTOP_CWD__?.trim() || null;
}

/**
 * One resolution for "which directory does this Dialog run in".
 * - bound Project resolves → its local path;
 * - bound Project is gone → `missing: true`, never a fallback to another folder
 *   or the default workspace (the composer must block instead);
 * - no binding → the Space's device-local folder, then the desktop default workspace.
 */
export function resolveDialogWorkspaceFolder(
  storage: Pick<Storage, "getItem">, dialogKey: string, spaceId?: string | null, userId?: string | null,
): { cwd: string | null; projectId: string | null; missing: boolean } {
  const projectId = readDialogProjectId(storage, dialogKey);
  if (projectId) {
    const projects = readDesktopFolderProjects(storage.getItem(DESKTOP_FOLDER_PROJECTS_KEY));
    const project = resolveSelectedDesktopFolder(projects, projectId);
    return { cwd: project?.localPath || null, projectId, missing: !project };
  }
  return { cwd: readSpaceWorkspaceFolder(storage, spaceId, userId) ?? readDesktopDefaultWorkspacePath(), projectId: null, missing: false };
}
