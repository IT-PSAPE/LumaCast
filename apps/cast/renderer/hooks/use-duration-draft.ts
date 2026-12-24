import { useEffect, useState, type KeyboardEvent } from 'react';
import { formatDurationInput, parseDurationSeconds } from '../utils/duration-input';

/** The text of a duration field. It is passed on with Enter or when the field is left, and only when it can be read as a time. */
export function useDurationDraft(seconds: number, onCommit: (next: number) => void) {
  const [draft, setDraft] = useState(() => formatDurationInput(seconds));

  useEffect(() => {
    setDraft(formatDurationInput(seconds));
  }, [seconds]);

  function commit() {
    const parsed = parseDurationSeconds(draft);
    if (parsed === null) {
      setDraft(formatDurationInput(seconds));
      return;
    }
    if (parsed !== seconds) onCommit(parsed);
    setDraft(formatDurationInput(parsed));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setDraft(formatDurationInput(seconds));
    }
  }

  return { draft, setDraft, commit, handleKeyDown };
}
