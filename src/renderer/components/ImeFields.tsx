import React, { useEffect, useRef, useState } from 'react';

interface ImeSharedProps {
  value: string;
  onCommit: (nextValue: string) => void;
  /** Optional identity key (e.g. cue.id / layer.id) that forces immediate draft reset when switched */
  resetKey?: string;
}

function useImeDraft(
  value: string,
  onCommit: (nextValue: string) => void,
  resetKey?: string
) {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const isComposingRef = useRef(false);
  const isFocusedRef = useRef(false);
  const committedQueueRef = useRef<string[]>([]);
  const lastCommittedRef = useRef<string>(value);
  const prevResetKeyRef = useRef(resetKey);

  draftRef.current = draft;

  // Immediate reset when editing a different item (e.g. switching cue or layer)
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      isComposingRef.current = false;
      committedQueueRef.current = [];
      lastCommittedRef.current = value;
      draftRef.current = value;
      setDraft(value);
    }
  }, [resetKey, value]);

  // Sync external state updates (Undo/Redo, Reset button, AI transcribe) without interrupting IME or fast typing
  useEffect(() => {
    if (isComposingRef.current) return;
    if (value === draftRef.current) {
      const idx = committedQueueRef.current.indexOf(value);
      if (idx >= 0) {
        committedQueueRef.current = committedQueueRef.current.slice(idx + 1);
      } else {
        committedQueueRef.current = [];
      }
      lastCommittedRef.current = value;
      return;
    }
    if (isFocusedRef.current) {
      const echoIdx = committedQueueRef.current.indexOf(value);
      if (echoIdx >= 0) {
        // Stale async IPC echo from an earlier keystroke while user kept typing: ignore it!
        committedQueueRef.current = committedQueueRef.current.slice(echoIdx + 1);
        return;
      }
    }
    committedQueueRef.current = [];
    lastCommittedRef.current = value;
    draftRef.current = value;
    setDraft(value);
  }, [value]);

  const emitCommit = (nextVal: string) => {
    if (nextVal === lastCommittedRef.current && nextVal === value) return;
    lastCommittedRef.current = nextVal;
    committedQueueRef.current.push(nextVal);
    if (committedQueueRef.current.length > 24) {
      committedQueueRef.current.shift();
    }
    onCommit(nextVal);
  };

  const handleFocus = () => {
    isFocusedRef.current = true;
  };

  const handleBlur = () => {
    isFocusedRef.current = false;
    isComposingRef.current = false;
    const latest = draftRef.current;
    if (latest !== lastCommittedRef.current && latest !== value) {
      emitCommit(latest);
    }
  };

  const handleCompositionStart = () => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = (finalVal: string) => {
    isComposingRef.current = false;
    draftRef.current = finalVal;
    setDraft(finalVal);
    if (finalVal !== lastCommittedRef.current) {
      emitCommit(finalVal);
    }
  };

  const handleChange = (nextVal: string, nativeIsComposing: boolean) => {
    draftRef.current = nextVal;
    setDraft(nextVal);
    if (!isComposingRef.current && !nativeIsComposing) {
      emitCommit(nextVal);
    }
  };

  return {
    draft,
    handleFocus,
    handleBlur,
    handleCompositionStart,
    handleCompositionEnd,
    handleChange
  };
}

export type ImeInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange'
> &
  ImeSharedProps;

export const ImeInput: React.FC<ImeInputProps> = ({
  value,
  onCommit,
  resetKey,
  onFocus,
  onBlur,
  onCompositionStart,
  onCompositionEnd,
  ...rest
}) => {
  const ime = useImeDraft(value, onCommit, resetKey);

  return (
    <input
      {...rest}
      value={ime.draft}
      onFocus={(e) => {
        ime.handleFocus();
        onFocus?.(e);
      }}
      onBlur={(e) => {
        ime.handleBlur();
        onBlur?.(e);
      }}
      onCompositionStart={(e) => {
        ime.handleCompositionStart();
        onCompositionStart?.(e);
      }}
      onCompositionEnd={(e) => {
        ime.handleCompositionEnd(e.currentTarget.value);
        onCompositionEnd?.(e);
      }}
      onChange={(e) => {
        const nativeEvt = e.nativeEvent as InputEvent | undefined;
        ime.handleChange(e.target.value, Boolean(nativeEvt?.isComposing));
      }}
    />
  );
};

export type ImeTextareaProps = Omit<
  React.TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'onChange'
> &
  ImeSharedProps;

export const ImeTextarea: React.FC<ImeTextareaProps> = ({
  value,
  onCommit,
  resetKey,
  onFocus,
  onBlur,
  onCompositionStart,
  onCompositionEnd,
  ...rest
}) => {
  const ime = useImeDraft(value, onCommit, resetKey);

  return (
    <textarea
      {...rest}
      value={ime.draft}
      onFocus={(e) => {
        ime.handleFocus();
        onFocus?.(e);
      }}
      onBlur={(e) => {
        ime.handleBlur();
        onBlur?.(e);
      }}
      onCompositionStart={(e) => {
        ime.handleCompositionStart();
        onCompositionStart?.(e);
      }}
      onCompositionEnd={(e) => {
        ime.handleCompositionEnd(e.currentTarget.value);
        onCompositionEnd?.(e);
      }}
      onChange={(e) => {
        const nativeEvt = e.nativeEvent as InputEvent | undefined;
        ime.handleChange(e.target.value, Boolean(nativeEvt?.isComposing));
      }}
    />
  );
};
