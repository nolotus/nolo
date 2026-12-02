import { useState } from "react";

/** Retired account prompt: retained for legacy imports, without persistence. */
export const useAutoSaveGlobalPrompt = () => {
  const [draftPrompt, setDraftPrompt] = useState("");
  return { draftPrompt, setDraftPrompt };
};
