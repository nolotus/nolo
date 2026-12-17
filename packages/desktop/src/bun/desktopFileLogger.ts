import {
  appendFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";

const DEFAULT_DESKTOP_LOG_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_DESKTOP_LOG_MAX_BACKUPS = 2;

type DesktopFileLogWriterOptions = {
  logPath: string;
  maxBytes?: number;
  maxBackups?: number;
};

function rotateDesktopLogFile(logPath: string, maxBackups: number): void {
  if (maxBackups <= 0) {
    rmSync(logPath, { force: true });
    return;
  }

  const oldestBackup = `${logPath}.${maxBackups}`;
  if (existsSync(oldestBackup)) {
    rmSync(oldestBackup, { force: true });
  }

  for (let index = maxBackups - 1; index >= 1; index -= 1) {
    const source = `${logPath}.${index}`;
    const target = `${logPath}.${index + 1}`;
    if (existsSync(source)) {
      renameSync(source, target);
    }
  }

  if (existsSync(logPath)) {
    renameSync(logPath, `${logPath}.1`);
  }
}

export function createRotatingDesktopLogWriter({
  logPath,
  maxBytes = DEFAULT_DESKTOP_LOG_MAX_BYTES,
  maxBackups = DEFAULT_DESKTOP_LOG_MAX_BACKUPS,
}: DesktopFileLogWriterOptions): (line: string) => void {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
  } catch {
    // Keep logging best-effort; unwritable log directories must not break desktop startup.
  }

  const safeMaxBytes = Number.isFinite(maxBytes)
    ? Math.max(1024, Math.floor(maxBytes))
    : DEFAULT_DESKTOP_LOG_MAX_BYTES;
  const safeMaxBackups = Number.isFinite(maxBackups)
    ? Math.max(0, Math.floor(maxBackups))
    : DEFAULT_DESKTOP_LOG_MAX_BACKUPS;

  let currentBytes = 0;
  try {
    if (existsSync(logPath)) {
      currentBytes = statSync(logPath).size;
    }
  } catch {
    currentBytes = 0;
  }

  return (line: string) => {
    try {
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (currentBytes > 0 && currentBytes + lineBytes > safeMaxBytes) {
        rotateDesktopLogFile(logPath, safeMaxBackups);
        currentBytes = 0;
      }
      appendFileSync(logPath, line);
      currentBytes += lineBytes;
    } catch {
      // Keep logging best-effort; file-system failures must not break desktop startup.
    }
  };
}
