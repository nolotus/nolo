// packages/core/chat/processTerminalNoticeTypes.ts
//
// Pure data types for background process terminal notices and bounded output
// capsules shared between core turn events and agent-runtime process tracking.

/**
 * Facts about an ORIGINAL stream, recorded live by a bounded caller-side
 * capture (launchProcess drain). Because the capture buffers at most a
 * bounded full-output slice, these counters — not the size of the buffered
 * text — are the source of truth for "how much did the process produce".
 */
export type ProcessTaskStreamProvenance = {
  /** True when the caller's tail ring evicted earlier data. */
  evicted: boolean;
  /** Chars in the original stream (accurate even when the capture bounded). */
  totalChars: number;
  /** Lines in the original stream (`countLines` convention). */
  totalLines: number;
};

/** Recovery path and output counters (capsule.spill aggregates separate streamSpills). */
export type ProcessTaskResultSpillRef = {
  displayPath: string;
  totalChars: number;
  totalLines: number;
};

export type ProcessTaskResultCapsule = {
  /** Bounded stdout tail (chars-capped, may be the full stream when small). */
  stdout: string;
  /** Bounded stderr tail (chars-capped, may be the full stream when small). */
  stderr: string;
  exitCode: number;
  /**
   * Wall time from the registry envelope's startedAt (captured at spawn) to
   * the terminal moment. Undefined only when no envelope startedAt exists.
   */
  durationMs?: number;
  /** True when the inline tails are not the complete streams. */
  truncated: boolean;
  /** Short fail-open diagnostic when a stdout/stderr stream could not be read. */
  captureError?: string;
  /** Present when the full output was spilled to the tool spill store. */
  spill?: ProcessTaskResultSpillRef;
  /** Separate original streams when capture already published spill files. */
  streamSpills?: { stdout?: ProcessTaskResultSpillRef; stderr?: ProcessTaskResultSpillRef };
};

export type ProcessTerminalNotice = {
  taskId: string;
  pid: number;
  label: string;
  command: string;
  /** Registry status axis value at the terminal transition. */
  status: "stopped" | "exited" | "failed";
  exitCode?: number;
  /**
   * True once the envelope has been promoted to a background task (execShell detach).
   * Ambient processes (launchProcess) have promoted === false and are notice-only.
   */
  promoted?: boolean;
  /**
   * Bounded stdout/stderr result captured at the terminal transition. Present
   * only for promoted execShell detach exits (the close path builds it before
   * markExited fires); absent for ambient launchProcess tasks and user kills.
   */
  resultCapsule?: ProcessTaskResultCapsule;
};
