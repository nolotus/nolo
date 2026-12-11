import { toErrorMessage } from "core/errorMessage";

type StructuredLogger = {
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
};

type StructuredLogLevel = keyof StructuredLogger;

const serializeStructuredPayload = (payload: Record<string, unknown>) => {
  try {
    return JSON.stringify(payload);
  } catch (error) {
    return JSON.stringify({
      serializationError: toErrorMessage(error),
    });
  }
};

export const logStructuredSsrEvent = (
  logger: StructuredLogger,
  level: StructuredLogLevel,
  tag: string,
  payload: Record<string, unknown>
) => {
  const log = logger[level];
  if (typeof log !== "function") return;
  log.call(logger, `${tag} ${serializeStructuredPayload(payload)}`);
};
