import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ClipboardText, Eye, EyeSlash } from '@phosphor-icons/react';
import { Banner, Field, Modal, Button, Select, TextField, Tooltip } from '@lumacast/ui';
import type { StreamServiceSettings, YouTubeAccount } from '@lumacast/stream-model';
import { getStreamKey, getStreamService, updateStreamServiceSettings } from '@lumacast/stream-model';
import { LegacyStreamKeyNotice } from '../dialogs/legacy-stream-key-notice';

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
