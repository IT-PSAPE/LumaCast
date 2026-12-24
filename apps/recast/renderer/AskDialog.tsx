import { Button, Modal } from '@lumacast/ui';
import { useCallback, useRef, useState } from 'react';
import type { Question } from './messages';

/** Asks one question at a time and answers with a promise. */
export function useAsk() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const answer = useRef<((yes: boolean) => void) | null>(null);

  const ask = useCallback((next: Question) => new Promise<boolean>((resolve) => {
    answer.current?.(false);
    answer.current = resolve;
    setQuestion(next);
    setOpen(true);
  }), []);
  function settle(yes: boolean) {
    setOpen(false);
    answer.current?.(yes);
    answer.current = null;
  }

  const dialog = <Modal open={open} size="sm" role="alertdialog" onClose={() => settle(false)}>
    <Modal.Header><div className="min-w-0">
      <Modal.Title>{question?.title ?? ''}</Modal.Title>
      <Modal.Description>{question?.text ?? ''}</Modal.Description>
    </div></Modal.Header>
    <Modal.Footer>
      <Button onClick={() => settle(false)}>Cancel</Button>
      <Button variant={question?.danger ? 'danger' : 'primary'} onClick={() => settle(true)}>{question?.confirm ?? ''}</Button>
    </Modal.Footer>
  </Modal>;
  return { ask, dialog };
}
