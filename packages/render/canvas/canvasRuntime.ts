import { isSafeId } from "./canvasTree";

export type CanvasRuntimeAction =
  | {
      type: "toggle";
      key: string;
    }
  | {
      type: "setState";
      key: string;
      value: unknown;
    }
  | {
      type: "scrollTo";
      targetId: string;
    };

export type CanvasRuntimeState = Record<string, unknown>;

export function parseCanvasRuntimeAction(action: unknown): CanvasRuntimeAction | null {
  if (!action || typeof action !== "object" || Array.isArray(action)) return null;
  const candidate = action as Record<string, unknown>;
  const type = candidate.type;

  if (type === "toggle" && isSafeId(candidate.key)) {
    return { type, key: candidate.key };
  }

  if (type === "setState" && isSafeId(candidate.key)) {
    return { type, key: candidate.key, value: candidate.value };
  }

  if (type === "scrollTo" && isSafeId(candidate.targetId)) {
    return { type, targetId: candidate.targetId };
  }

  return null;
}

export function reduceCanvasRuntimeAction(
  state: CanvasRuntimeState,
  action: CanvasRuntimeAction
): CanvasRuntimeState {
  if (action.type === "toggle") {
    if (!isSafeId(action.key)) return state;
    return {
      ...state,
      [action.key]: !state[action.key],
    };
  }

  if (action.type === "setState") {
    if (!isSafeId(action.key)) return state;
    return {
      ...state,
      [action.key]: action.value,
    };
  }

  return state;
}
