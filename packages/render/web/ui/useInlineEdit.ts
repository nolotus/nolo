import React, { useState, useEffect, useRef, useCallback } from "react";

interface UseInlineEditOptions {
  onSave: (newValue: string) => void | Promise<void>;
  initialValue: string;
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

interface UseInlineEditReturn {
  isEditing: boolean;
  startEditing: () => void;
  cancelEdit: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  inputProps: {
    value: string;
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
    onBlur: () => void;
    placeholder?: string;
    "aria-label"?: string;
  };
}

/**
 * Hook to manage the state and logic for inline editing of a text value.
 */
export const useInlineEdit = ({
  initialValue,
  onSave,
  placeholder = "输入内容...",
  ariaLabel = "编辑内容",
  disabled = false,
}: UseInlineEditOptions): UseInlineEditReturn => {
  // Co-locate editing flag + value so cancel/revert paths are one update.
  const [editState, setEditState] = useState({
    isEditing: false,
    currentValue: initialValue,
  });
  const { isEditing, currentValue } = editState;
  const inputRef = useRef<HTMLInputElement>(null);
  const previousValueRef = useRef(initialValue);
  const isEditingRef = useRef(false);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  const clearBlurTimer = useCallback(() => {
    if (blurTimerRef.current !== null) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearBlurTimer();
    };
  }, [clearBlurTimer]);

  // Update internal state if the initialValue prop changes externally while not editing
  useEffect(() => {
    if (!isEditing) {
      setEditState((current) =>
        current.currentValue === initialValue
          ? current
          : { ...current, currentValue: initialValue }
      );
      previousValueRef.current = initialValue;
    }
  }, [initialValue, isEditing]);

  // Focus and select text when editing starts
  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  const startEditing = useCallback(() => {
    if (disabled) return;
    clearBlurTimer();
    saveSeqRef.current += 1;
    previousValueRef.current = currentValue;
    isEditingRef.current = true;
    setEditState((current) => ({ ...current, isEditing: true }));
  }, [clearBlurTimer, currentValue, disabled]);

  const handleSave = useCallback(() => {
    clearBlurTimer();
    if (!isEditingRef.current) return;
    isEditingRef.current = false;

    const trimmedValue = currentValue.trim();
    const prevValue = previousValueRef.current;

    if (trimmedValue && trimmedValue !== prevValue) {
      const seq = ++saveSeqRef.current;
      Promise.resolve()
        .then(() => onSave(trimmedValue))
        .then(
          () => {
            if (!isMountedRef.current || saveSeqRef.current !== seq) return;
            previousValueRef.current = trimmedValue;
            setEditState({ isEditing: false, currentValue: trimmedValue });
          },
          () => {
            if (!isMountedRef.current || saveSeqRef.current !== seq) return;
            setEditState({ isEditing: false, currentValue: prevValue });
          },
        );
    } else {
      if (!trimmedValue) {
        console.warn("Input cannot be empty. Reverting changes.");
      }
      setEditState({
        isEditing: false,
        currentValue: prevValue,
      });
    }
  }, [clearBlurTimer, currentValue, onSave]);

  const cancelEdit = useCallback(() => {
    clearBlurTimer();
    saveSeqRef.current += 1;
    isEditingRef.current = false;
    setEditState({
      isEditing: false,
      currentValue: previousValueRef.current,
    });
  }, [clearBlurTimer]);

  const handleInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      setEditState((current) => ({
        ...current,
        currentValue: event.target.value,
      }));
    },
    [],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        handleSave();
      } else if (event.key === "Escape") {
        event.preventDefault();
        cancelEdit();
      }
    },
    [handleSave, cancelEdit],
  );

  const handleBlur = useCallback(() => {
    if (!isEditingRef.current) return;
    clearBlurTimer();
    blurTimerRef.current = setTimeout(() => {
      blurTimerRef.current = null;
      handleSave();
    }, 0);
  }, [clearBlurTimer, handleSave]);

  const inputProps = {
    value: currentValue,
    onChange: handleInputChange,
    onKeyDown: handleKeyDown,
    onBlur: handleBlur,
    placeholder,
    "aria-label": ariaLabel,
  };

  return {
    isEditing,
    startEditing,
    cancelEdit,
    inputRef,
    inputProps,
  };
};
