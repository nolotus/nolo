// Handoff channel for files dropped onto a conversation entry outside the
// dialog page (e.g. the space content list). The dialog's message input
// consumes staged files when it mounts for that dialog and turns them into
// regular composer attachments.
//
// File objects cannot go through route state or Redux (non-serializable), so
// this is an in-memory map keyed by dialog key. Entries are removed when
// consumed and bounded by LRU capacity so abandoned drafts do not retain
// File binary blobs indefinitely.

export const MAX_STAGED_FILE_DIALOGS = 32;

const stagedFilesByDialog = new Map<string, File[]>();

export function stageFilesForDialog(dialogKey: string, files: File[]): void {
	if (!dialogKey || files.length === 0) return;
	const existing = stagedFilesByDialog.get(dialogKey);
	if (existing !== undefined) {
		stagedFilesByDialog.delete(dialogKey);
		stagedFilesByDialog.set(dialogKey, [...existing, ...files]);
		return;
	}
	while (stagedFilesByDialog.size >= MAX_STAGED_FILE_DIALOGS) {
		const oldestKey = stagedFilesByDialog.keys().next().value;
		if (oldestKey === undefined) break;
		stagedFilesByDialog.delete(oldestKey);
	}
	stagedFilesByDialog.set(dialogKey, [...files]);
}

export function takeStagedFilesForDialog(dialogKey: string): File[] {
	const files = stagedFilesByDialog.get(dialogKey);
	if (!files?.length) return [];
	stagedFilesByDialog.delete(dialogKey);
	return files;
}

export function __getStagedDialogFileCountForTest(): number {
	return stagedFilesByDialog.size;
}
