import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Banner, Field, Input, Modal, NumberField, Button, TextField } from '@lumacast/ui';
import type { StreamServiceSettings, ZoomAccount } from '@lumacast/stream-model';

function toLocalDateTimeValue(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function parseLocalDateTime(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

const DIALOG = 'flex min-w-0 flex-col gap-3 p-3';
const DIALOG_FOOTER = 'mt-1 flex justify-end gap-2 border-t border-secondary pt-2';

export function ZoomSettingsDialog({ open, account, busy, readOnly = false, error, onConnect, onDisconnect, onClose }: {
  open: boolean; account: ZoomAccount | null; busy: boolean; readOnly?: boolean; error: string; onConnect(): void; onDisconnect(): void; onClose(): void;
}) {
  return <Modal open={open} onClose={onClose} closeDisabled={busy} size="sm" ><Modal.Header><Modal.Title>Zoom settings</Modal.Title></Modal.Header>
    <div className={DIALOG}>
      <section className="flex min-w-0 items-center justify-between gap-2" aria-label="Zoom account">
        <div className="flex min-w-0 flex-col gap-0.5"><strong className="text-label-sm truncate font-semibold text-primary">{account?.displayName ?? 'Not connected'}</strong>{account?.email && <span className="truncate text-body-sm text-tertiary">{account.email}</span>}</div>
        {account ? <Button variant="default" disabled={busy || readOnly} onClick={onDisconnect}>{busy ? 'Disconnecting…' : 'Disconnect'}</Button> : <Button variant="default" disabled={busy || readOnly} onClick={onConnect}>{busy ? 'Connecting…' : 'Connect Zoom'}</Button>}
      </section>
      {error && <Banner tone="error" size="sm">{error}</Banner>}
      <div className={DIALOG_FOOTER}><Button variant="default" disabled={busy} onClick={onClose}>Done</Button></div>
    </div>
  </Modal>;
}

export function CreateZoomMeetingDialog({ open, initialDraft, busy, error, onClose, onSubmit }: {
  open: boolean; initialDraft: StreamServiceSettings['zoom']; busy: boolean; error: string; onClose(): void; onSubmit(draft: StreamServiceSettings['zoom']): void;
}) {
  const [draft, setDraft] = useState(() => ({ ...initialDraft }));
  const [attempted, setAttempted] = useState(false);
  const initialDraftRef = useRef(initialDraft);
  initialDraftRef.current = initialDraft;
  useEffect(() => {
    if (!open) return;
    const initial = initialDraftRef.current;
    setDraft({ ...initial, startTime: initial.startTime && Date.parse(initial.startTime) > Date.now() ? initial.startTime : new Date(Date.now() + 10 * 60_000).toISOString() });
    setAttempted(false);
  }, [open]);
  const topicValid = Boolean(draft.topic.trim());
  const timestamp = Date.parse(draft.startTime);
  const timeValid = Number.isFinite(timestamp) && timestamp > Date.now();
  const durationValid = Number.isInteger(draft.durationMinutes) && draft.durationMinutes >= 1 && draft.durationMinutes <= 1440;

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault(); setAttempted(true);
    if (!busy && topicValid && timeValid && durationValid) onSubmit({ ...draft, topic: draft.topic.trim() });
  }
  return <Modal open={open} onClose={onClose} closeDisabled={busy} size="sm" ><Modal.Header><Modal.Title>New Zoom meeting</Modal.Title></Modal.Header>
    <div className={DIALOG}>
      <form className="flex flex-col gap-2" noValidate onSubmit={submit}>
        <Field disabled={busy} invalid={attempted && !topicValid}>
          <Field.Label>Topic</Field.Label>
          <TextField
            size="sm"
            maxLength={200}
            disabled={busy}
            value={draft.topic}
            onValueChange={(topic) => setDraft((current) => ({ ...current, topic }))}
          />
          {attempted && !topicValid ? <Field.Error>Enter a meeting topic.</Field.Error> : null}
        </Field>
        <Field disabled={busy} invalid={attempted && !timeValid}>
          <Field.Label>Start time</Field.Label>
          <Input type="datetime-local" size="sm" className="w-full" disabled={busy} value={toLocalDateTimeValue(draft.startTime)} onChange={(event) => setDraft((current) => ({ ...current, startTime: parseLocalDateTime(event.target.value) }))} />
          {attempted && !timeValid ? <Field.Error>Choose a future start time.</Field.Error> : null}
        </Field>
        <Field disabled={busy} invalid={attempted && !durationValid}>
          <Field.Label>Duration</Field.Label>
          <NumberField
            size="sm"
            min={1}
            max={1440}
            step={1}
            precision={0}
            disabled={busy}
            value={draft.durationMinutes}
            onValueChange={(durationMinutes) => setDraft((current) => ({ ...current, durationMinutes }))}
          >
            <span className="pointer-events-none shrink-0 select-none text-right text-tertiary">min</span>
          </NumberField>
          {attempted && !durationValid ? <Field.Error>Duration must be 1–1440 minutes.</Field.Error> : null}
        </Field>
        {error && <Banner tone="error" size="sm">{error}</Banner>}
        <div className={DIALOG_FOOTER}><Button variant="default" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create meeting'}</Button></div>
      </form>
    </div>
  </Modal>;
}
