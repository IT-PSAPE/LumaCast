import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ClipboardText, Eye, EyeSlash } from '@phosphor-icons/react';
import { Banner, Field, Input, Modal, Button, Select, Textarea, TextField, Tooltip } from '@lumacast/ui';
import type { StreamServiceSettings, YouTubeAccount, YouTubeBroadcastDraft, YouTubePrivacy } from '@lumacast/stream-model';
import { getStreamKey, getStreamService, updateStreamServiceSettings } from '@lumacast/stream-model';
import { LegacyStreamKeyNotice } from '../dialogs/legacy-stream-key-notice';

const PRIVACY_OPTIONS: ReadonlyArray<{ value: YouTubePrivacy; label: string }> = [
  { value: 'public', label: 'Public' },
  { value: 'unlisted', label: 'Unlisted' },
  { value: 'private', label: 'Private' },
];

const DIALOG = 'flex min-w-0 flex-col gap-4 overflow-auto p-4';
const DIALOG_FOOTER = 'flex items-center justify-end gap-2 border-t border-secondary pt-3';
const DIALOG_NOTE = 'text-label-sm m-0 text-tertiary';
const DIALOG_MODAL = 'max-h-[min(var(--spacing-overlay-height-md),88vh)]';
const DIALOG_HEADING = 'text-label-md m-0 text-primary';

export interface YouTubeSettingsDialogProps {
  open: boolean;
  account: YouTubeAccount | null;
  busy: boolean;
  readOnly?: boolean;
  readClipboardText(): Promise<string>;
  error: string;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  onConnect(): void;
  onDisconnect(): void;
  onClose(): void;
}

/** Settings for the compact YouTube dock; API work stays with the dock owner. */
export function YouTubeSettingsDialog({ open, account, busy, readOnly = false, readClipboardText, error, settings, onChange, onConnect, onDisconnect, onClose }: YouTubeSettingsDialogProps) {
  const [keyVisible, setKeyVisible] = useState(false);
  const [pasteFailed, setPasteFailed] = useState(false);
  const settingsRef = useRef(settings);
  const openRef = useRef(open);
  const previousOpenRef = useRef(open);
  const readOnlyRef = useRef(readOnly);
  const settingsRevisionRef = useRef(0);
  const pasteRequestRef = useRef(0);
  settingsRef.current = settings;
  openRef.current = open;
  readOnlyRef.current = readOnly;
  const youtubePreset = getStreamService('youtube');

  useEffect(() => {
    if (!open) return;
    setKeyVisible(false);
    setPasteFailed(false);
  }, [open]);

  useEffect(() => () => { pasteRequestRef.current += 1; }, []);
  useLayoutEffect(() => {
    if ((previousOpenRef.current && !open) || readOnly) pasteRequestRef.current += 1;
    previousOpenRef.current = open;
  }, [open, readOnly]);

  function update(patch: Partial<StreamServiceSettings>): void {
    if (readOnlyRef.current) return;
    settingsRevisionRef.current += 1;
    const nextSettings = updateStreamServiceSettings(settingsRef.current, { service: 'youtube', ...patch });
    settingsRef.current = nextSettings;
    onChange(nextSettings);
  }

  function close(): void {
    pasteRequestRef.current += 1;
    onClose();
  }

  async function pasteStreamKey(): Promise<void> {
    if (!openRef.current || readOnlyRef.current) return;
    const requestId = ++pasteRequestRef.current;
    const settingsRevision = settingsRevisionRef.current;
    const isCurrentRequest = () => requestId === pasteRequestRef.current
      && openRef.current && !readOnlyRef.current && settingsRevision === settingsRevisionRef.current;
    try {
      const text = await readClipboardText();
      if (!isCurrentRequest()) return;
      setPasteFailed(false);
      if (text.length > 0) update({ streamKey: text.slice(0, 512) });
    } catch {
      if (isCurrentRequest()) setPasteFailed(true);
    }
  }

  return (
    <Modal open={open} onClose={close} size="sm" className={DIALOG_MODAL}><Modal.Header><Modal.Title>YouTube settings</Modal.Title></Modal.Header>
      <div className={DIALOG}>
        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="youtube-account-heading">
          <h3 id="youtube-account-heading" className={DIALOG_HEADING}>YouTube account</h3>
          <div className="flex min-w-0 items-center gap-2 rounded-control border border-secondary bg-secondary p-2">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <strong className="text-label-sm truncate text-primary">{account?.channelTitle ?? 'Not connected'}</strong>
              {account && <span className="text-body-sm text-tertiary">Connected channel</span>}
            </div>
            {account
              ? <Button variant="default" disabled={busy || readOnly} onClick={onDisconnect}>{busy ? 'Disconnecting…' : 'Disconnect'}</Button>
              : <Button variant="default" disabled={busy || readOnly} onClick={onConnect}>{busy ? 'Connecting…' : 'Connect YouTube'}</Button>}
          </div>
          {error && <Banner tone="error" size="sm">{error}</Banner>}
        </section>

        <section className="flex min-w-0 flex-col gap-2" aria-labelledby="youtube-manual-heading">
          <h3 id="youtube-manual-heading" className={DIALOG_HEADING}>Manual streaming</h3>
          <p className={DIALOG_NOTE}>Used when no YouTube account is connected.</p>
          {settings.legacyKeyNeedsReentry && !readOnly && <LegacyStreamKeyNotice onDiscard={() => update({ legacyKeyNeedsReentry: false })} />}
          <Field disabled={readOnly}>
            <Field.Label>YouTube ingest server</Field.Label>
            <Select
              size="sm"
              value={settings.serverId}
              disabled={readOnly}
              onValueChange={(serverId) => update({ serverId })}
            >
              {youtubePreset.servers.map((server) => <Select.Option key={server.id} value={server.id}>{server.label}</Select.Option>)}
            </Select>
          </Field>
          <Field disabled={readOnly}>
            <Field.Label>{youtubePreset.keyLabel}</Field.Label>
            <TextField
              size="sm"
              type={keyVisible ? 'text' : 'password'}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              maxLength={512}
              disabled={readOnly}
              value={getStreamKey(updateStreamServiceSettings(settings, { service: 'youtube' }))}
              onValueChange={(streamKey) => {
              setPasteFailed(false);
              update({ streamKey });
            }}
            >
              <Tooltip content={keyVisible ? 'Hide stream key' : 'Show stream key'}><Button.Icon variant="ghost" size="md" label="Show stream key" pressed={keyVisible} disabled={readOnly} onClick={() => setKeyVisible((visible) => !visible)}>
                {keyVisible ? <EyeSlash /> : <Eye />}
              </Button.Icon></Tooltip>
              <Button.Icon variant="ghost" size="md" label="Paste stream key" disabled={readOnly} onClick={() => void pasteStreamKey()}>
                <ClipboardText />
              </Button.Icon>
            </TextField>
          </Field>
          {pasteFailed && <Banner tone="error" size="sm">Clipboard access was denied.</Banner>}
        </section>

        <div className={DIALOG_FOOTER}>
          <Button variant="default" onClick={close}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}

export interface CreateYouTubeStreamDialogProps {
  open: boolean;
  initialDraft: YouTubeBroadcastDraft;
  busy: boolean;
  selectionLocked?: boolean;
  error: string;
  onClose(): void;
  onSubmit(draft: YouTubeBroadcastDraft): void;
}

function toLocalDateTimeValue(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function parseLocalDateTime(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

export function CreateYouTubeStreamDialog({ open, initialDraft, busy, selectionLocked = false, error, onClose, onSubmit }: CreateYouTubeStreamDialogProps) {
  const [draft, setDraft] = useState<YouTubeBroadcastDraft>(() => ({ ...initialDraft }));
  const [touched, setTouched] = useState({ title: false, startTime: false });
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const formId = useId();
  const titleId = `${formId}-title`;
  const startTimeId = `${formId}-start-time`;
  const initialDraftRef = useRef(initialDraft);
  initialDraftRef.current = initialDraft;
  useEffect(() => {
    if (!open) return;
    setDraft({ ...initialDraftRef.current });
    setTouched({ title: false, startTime: false });
    setSubmitAttempted(false);
  }, [open]);
  const titleValid = Boolean(draft.title.trim());
  const startTimestamp = Date.parse(draft.scheduledStartTime);
  const startTimeValid = Number.isFinite(startTimestamp) && startTimestamp > Date.now();
  const showTitleError = (touched.title || submitAttempted) && !titleValid;
  const showStartTimeError = (touched.startTime || submitAttempted) && !startTimeValid;

  function update(patch: Partial<YouTubeBroadcastDraft>): void {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setSubmitAttempted(true);
    if (busy || selectionLocked || !titleValid || !startTimeValid) return;
    onSubmit(draft);
  }

  return (
    <Modal open={open} onClose={onClose} closeDisabled={busy} size="sm" className={DIALOG_MODAL}><Modal.Header><Modal.Title>Create stream</Modal.Title></Modal.Header>
      <div className={DIALOG}>
        <form className="flex min-w-0 flex-col gap-4" noValidate onSubmit={submit}>
          <Field id={titleId} disabled={busy || selectionLocked} invalid={showTitleError} required={true}>
            <Field.Label>Title</Field.Label>
            <TextField
              size="sm"
              maxLength={100}
              required
              disabled={busy || selectionLocked}
              value={draft.title}
              onBlur={() => setTouched((current) => ({ ...current, title: true }))}
              onValueChange={(title) => update({ title })}
            />
            {showTitleError ? <Field.Error>Enter a title.</Field.Error> : null}
          </Field>
          <Field disabled={busy || selectionLocked}>
            <Field.Label>Description</Field.Label>
            <Textarea
              rows={3}
              maxLength={5000}
              disabled={busy || selectionLocked}
              commitOn="change"
              value={draft.description}
              onValueChange={(description) => update({ description })}
            />
          </Field>
          <Field disabled={busy || selectionLocked}>
            <Field.Label>Stream privacy</Field.Label>
            <Select
              size="sm"
              disabled={busy || selectionLocked}
              value={draft.privacy}
              onValueChange={(privacy) => update({ privacy })}
            >
              {PRIVACY_OPTIONS.map((option) => <Select.Option key={String(option.value)} value={option.value}>{option.label}</Select.Option>)}
            </Select>
          </Field>
          <Field id={startTimeId} disabled={busy || selectionLocked} invalid={showStartTimeError}>
            <Field.Label>Start time</Field.Label>
            <Input
              type="datetime-local"
              size="sm"
              className="w-full"
              required
              disabled={busy || selectionLocked}
              value={toLocalDateTimeValue(draft.scheduledStartTime)}
              onBlur={() => setTouched((current) => ({ ...current, startTime: true }))}
              onChange={(event) => update({ scheduledStartTime: parseLocalDateTime(event.target.value) })}
            />
            {showStartTimeError ? <Field.Error>Choose a future start time.</Field.Error> : null}
          </Field>
          <p className={DIALOG_NOTE}>The stream will be created and selected. It will not go live yet.</p>
          {error && <Banner tone="error" size="sm">{error}</Banner>}
          <div className={DIALOG_FOOTER}>
            <Button variant="default" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={busy || selectionLocked}>{busy ? 'Creating…' : 'Create stream'}</Button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

export interface EndYouTubeStreamDialogProps {
  open: boolean;
  busy?: boolean;
  onCancel(): void;
  onConfirm(): void;
}

export function EndYouTubeStreamDialog({ open, busy = false, onCancel, onConfirm }: EndYouTubeStreamDialogProps) {
  return (
    <Modal open={open} onClose={onCancel} closeDisabled={busy} size="sm" className={DIALOG_MODAL}><Modal.Header><Modal.Title>End stream?</Modal.Title></Modal.Header>
      <div className={DIALOG}>
        <p className="text-label-sm m-0 text-secondary">This will stop your YouTube stream.</p>
        <div className={DIALOG_FOOTER}>
          <Button variant="default" disabled={busy} onClick={onCancel}>Keep streaming</Button>
          <Button variant="danger" disabled={busy} onClick={onConfirm}>{busy ? 'Ending…' : 'End stream'}</Button>
        </div>
      </div>
    </Modal>
  );
}
