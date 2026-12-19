import { useRef } from 'react';
import { Input } from '@lumacast/ui';
import { focusAndSelectOnMount } from '../shared/focus';

export interface InlineRenameInputProps {
  value: string;
  /** Accessible name, e.g. `Rename scene Worship`. */
  label: string;
  maxLength?: number;
  /** Enter or leaving the field. Called with the trimmed text, which may equal the old name or be empty. */
  onCommit: (name: string) => void;
  onCancel: () => void;
}

const FOCUS_HANDOFF_MS = 200;

/** A name edited where it is shown: Enter or blur keeps it, Escape discards it. */
export function InlineRenameInput({ value, label, maxLength = 120, onCommit, onCancel }: InlineRenameInputProps) {
  const draftRef = useRef(value);
  // Set once the edit ends, so the blur that follows the field unmounting cannot commit a discarded draft.
  const settledRef = useRef(false);
  // A menu that opened this edit hands focus back to its button as it closes; that is not the user leaving the field.
  const mountedAtRef = useRef(Date.now());
  const settle = (commit: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;
    if (commit) onCommit(draftRef.current.trim().slice(0, maxLength));
    else onCancel();
  };
  return (
    <Input
      size="sm"
      className="w-full ring-1 ring-brand"
      aria-label={label}
      defaultValue={value}
      maxLength={maxLength}
      ref={focusAndSelectOnMount}
      onChange={(event) => { draftRef.current = event.target.value; }}
      // The row around the field is a button and a drag handle: typing, clicking and pressing here belong to the field.
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat
          || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.getModifierState('AltGraph')) return;
        if (event.key === 'Enter') { event.preventDefault(); settle(true); }
        else if (event.key === 'Escape') { event.preventDefault(); settle(false); }
      }}
      onBlur={(event) => {
        if (Date.now() - mountedAtRef.current < FOCUS_HANDOFF_MS) { event.currentTarget.focus(); return; }
        settle(true);
      }}
    />
  );
}
