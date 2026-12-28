import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { classifyHotkeyCapture, formatGlobalShortcut, hotkeyCaptureLabel, normalizeGlobalShortcut, type StreamGlobalHotkeys, type StreamShortcutProfile } from '@lumacast/stream-model';
import { Button, Field, TextField } from '@lumacast/ui';
import { useOutputChannelsStore } from '../../contexts/output-channels';
import { castApi } from '../../runtime/cast-gateway';
import { readableError } from '../../runtime/readable-error';
import { applyShortcutChanges, setShortcutCapture, useNativeShortcuts, type OutputBindings } from '../../runtime/native-shortcuts';

type Group = 'output' | 'hotkeys' | 'sceneSwitchHotkeys' | 'sourceVisibilityHotkeys';
interface Binding {
  group: Group;
  id: string;
  label: string;
  value: string;
}
const actions: Record<keyof StreamGlobalHotkeys, string> = {
  toggleStreaming: 'Start / stop streaming',
  toggleRecording: 'Start / stop recording',
  toggleReplayBuffer: 'Start / stop replay buffer',
  saveReplay: 'Save replay',
};

const bindingKey = ({ group, id }: Binding) => `${group}:${id}`;

function bindingValue(bindings: Record<string, string>, id: string): string {
  return Object.hasOwn(bindings, id) ? bindings[id] : '';
}

function streamRows(profile: StreamShortcutProfile | null): Binding[] {
  if (!profile) return [];
  const rows: Binding[] = (Object.keys(actions) as (keyof StreamGlobalHotkeys)[]).map(id =>
    ({ group: 'hotkeys', id, label: actions[id], value: profile.hotkeys[id] }));
  for (const scene of profile.scenes) {
    rows.push({ group: 'sceneSwitchHotkeys', id: scene.id, label: `Switch to ${scene.name}`, value: bindingValue(profile.sceneSwitchHotkeys, scene.id) });
    for (const source of scene.sources) {
      rows.push({ group: 'sourceVisibilityHotkeys', id: source.id, label: `${scene.name} · Show / hide ${source.name}`, value: bindingValue(profile.sourceVisibilityHotkeys, source.id) });
    }
  }
  return rows;
}

interface KeyPress {
  code: string;
  keyReleased: boolean;
  label: string;
  candidate?: string;
}

export function SystemShortcuts() {
  const profile = useNativeShortcuts(state => state.profile);
  return <ShortcutAssignments key={JSON.stringify([profile?.activeProfileId, profile?.activeCollectionId])} profile={profile} />;
}

function ShortcutAssignments({ profile }: { profile: StreamShortcutProfile | null }) {
  const channels = useOutputChannelsStore(state => state.channels);
  const { outputs, streamError, outputError, captureError, saveProfile, retryStreamLoad } = useNativeShortcuts();
  const [changes, setChanges] = useState<Record<string, string>>({});
  const [recording, setRecording] = useState('');
  const press = useRef<KeyPress | null>(null);
  const [preview, setPreview] = useState('');
  const [invalid, setInvalid] = useState('');
  const [applyError, setApplyError] = useState('');
  const [working, setWorking] = useState(false);
  const [saved, setSaved] = useState(false);
  const available = !!castApi.setOutputShortcuts && !!castApi.setShortcutCapture;
  const rows: Binding[] = [
    ...channels.map(({ id, name }): Binding => ({ group: 'output', id, label: `Toggle ${name}`, value: bindingValue(outputs, id) })),
    ...streamRows(profile),
  ];
  const value = (row: Binding) => changes[bindingKey(row)] ?? row.value;
  const changed = rows.filter(row => value(row) !== row.value);
  const streamChanged = changed.some(row => row.group !== 'output');
  const activeError = (applyError || captureError || outputError || streamError)
    .replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z]*Error:\s*)?/, '');

  useEffect(() => {
    const blur = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && focused.hasAttribute('data-shortcut-recorder')) focused.blur();
    };
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('blur', blur);
      if (useNativeShortcuts.getState().capturing) void setShortcutCapture(false).catch(() => {});
    };
  }, []);

  function change(row: Binding, key: string, field: HTMLInputElement) {
    setChanges(current => ({ ...current, [bindingKey(row)]: key }));
    setSaved(false);
    field.blur();
  }

  function capture(event: KeyboardEvent<HTMLInputElement>, row: Binding) {
    if (event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || recording !== bindingKey(row)) return;
    const result = classifyHotkeyCapture(event.nativeEvent, castApi.platform);
    if (result.kind === 'cancel') { event.currentTarget.blur(); return; }
    const label = hotkeyCaptureLabel(event.nativeEvent, castApi.platform);
    const previous = press.current;
    if (previous) {
      previous.candidate = undefined;
      if (result.kind === 'ignore') {
        setInvalid('Hold all modifiers before pressing the shortcut key. Release the keys and try again.');
      } else {
        const combined = previous.label + '+' + label.split('+').at(-1);
        setPreview(combined);
        setInvalid(`${combined} uses two shortcut keys. Use only one, as in Ctrl+Shift+F8.`);
      }
      return;
    }
    if (result.kind === 'clear') { change(row, '', event.currentTarget); return; }
    setPreview(label);
    setInvalid('');
    if (result.kind === 'ignore') return;
    const attempt: KeyPress = { code: event.code || event.key, keyReleased: false, label };
    press.current = attempt;
    if (result.kind === 'invalid') { setInvalid(result.error); return; }
    const shortcut = result.value;
    const display = formatGlobalShortcut(shortcut, castApi.platform);
    setPreview(display);
    const owner = rows.find(other => {
      if (row === other) return false;
      try { return normalizeGlobalShortcut(value(other), castApi.platform) === shortcut; } catch { return false; }
    });
    if (owner) { setInvalid(`${display} is assigned to ${owner.label}.`); return; }
    attempt.candidate = shortcut;
  }

  function release(event: KeyboardEvent<HTMLInputElement>, row: Binding) {
    if (recording !== bindingKey(row) || event.key === 'Tab') return;
    event.stopPropagation();
    const attempt = press.current;
    if (attempt) {
      // macOS can omit a keyup while Command is down. Wait through Command
      // release so a second letter cannot turn the first into a saved binding.
      if ((event.code || event.key) === attempt.code || (castApi.platform === 'darwin' && event.key === 'Meta')) {
        attempt.keyReleased = true;
      }
      if (!attempt.keyReleased) return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    press.current = null;
    if (attempt?.candidate) change(row, attempt.candidate, event.currentTarget);
    else if (!attempt) setPreview('');
  }

  async function apply() {
    if (working) return;
    setWorking(true);
    setApplyError('');
    try {
      const next = Object.create(null) as OutputBindings;
      const stream = profile && (streamChanged || streamError) ? { ...profile, hotkeys: { ...profile.hotkeys }, sceneSwitchHotkeys: Object.create(null), sourceVisibilityHotkeys: Object.create(null) } as StreamShortcutProfile : null;
      for (const row of rows) {
        const key = value(row);
        if (row.group === 'output') {
          if (key) next[row.id] = key;
        } else if (stream) {
          if (row.group === 'hotkeys') stream.hotkeys[row.id as keyof StreamGlobalHotkeys] = key;
          else if (key) stream[row.group][row.id] = key;
        }
      }
      await applyShortcutChanges(next, stream);
      setChanges({});
      setSaved(true);
    } catch (error) {
      setApplyError(readableError(error));
    } finally { setWorking(false); }
  }

  function renderRow(row: Binding) {
    const id = bindingKey(row);
    const active = recording === id;
    return (
      <Field key={id} size="sm" labelPlacement="inline" className="justify-between py-1">
        <Field.Label className="min-w-24 flex-1 break-words">{row.label}</Field.Label>
        <div className="w-44 max-w-full">
          <TextField
            aria-label={`${row.label} shortcut`} size="sm" readOnly
            disabled={!available || working || (row.group !== 'output' && !saveProfile)}
            placeholder={active ? 'Press shortcut' : 'Unassigned'}
            value={active ? preview : formatGlobalShortcut(value(row), castApi.platform)}
            onValueChange={() => {}}
            inputProps={{
              'data-shortcut-recorder': '',
              onKeyUp: event => release(event, row),
              onFocusCapture: event => {
                const field = event.currentTarget;
                setRecording(id);
                setApplyError('');
                setInvalid('');
                setSaved(false);
                void setShortcutCapture(true).catch(() => field.blur());
              },
            }}
            onBlur={() => {
              press.current = null;
              setPreview('');
              setInvalid('');
              setRecording('');
              void setShortcutCapture(false).catch(() => {});
            }}
            onKeyDown={event => capture(event, row)}
          />
        </div>
        {active && invalid && <Field.Error className="break-words">{invalid}</Field.Error>}
      </Field>
    );
  }
  const sceneRows = rows.filter(row => row.group === 'sceneSwitchHotkeys' || row.group === 'sourceVisibilityHotkeys');
  return (
    <section aria-label="System-wide shortcuts" className="flex min-w-0 flex-col gap-3 border-b border-primary pb-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-label-md font-semibold text-primary">System-wide shortcuts</h2>
        <div className="flex items-center gap-2">
          {saved && !activeError && <span role="status" className="text-caption text-secondary">Applied</span>}
          {retryStreamLoad && <Button size="sm" variant="ghost" onClick={retryStreamLoad}>Retry Stream shortcuts</Button>}
          {changed.length > 0 && <Button size="sm" variant="ghost" disabled={working} onClick={() => { setChanges({}); setApplyError(''); }}>Discard</Button>}
          <Button size="sm" variant="primary" disabled={!available || working || (!changed.length && !captureError && !outputError && !(streamError && saveProfile))} onClick={() => void apply()}>
            {working ? 'Applying…' : 'Apply shortcuts'}
          </Button>
        </div>
      </div>
      <div className="text-body-sm text-secondary">
        <p>These shortcuts can change live output while another app is active.</p>
        <p>Hold {castApi.platform === 'darwin' ? 'Cmd, Ctrl or Option' : 'Ctrl or Alt'} and press one letter, number, function key or punctuation key. Release to finish. Delete clears, Esc cancels.</p>
      </div>
      {!available && <p className="text-caption text-secondary">Available in the desktop app.</p>}
      {activeError && <p role="alert" className="break-words text-body-sm text-error">{activeError}</p>}
      <div className="grid min-w-0 gap-x-6 gap-y-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr))]">
        <div><h3 className="mb-1 text-label-sm font-semibold text-primary">Outputs</h3>{rows.filter(row => row.group === 'output').map(renderRow)}</div>
        {profile && <div><h3 className="mb-1 text-label-sm font-semibold text-primary">Stream</h3>{rows.filter(row => row.group === 'hotkeys').map(renderRow)}</div>}
      </div>
      {sceneRows.length > 0 && (
        <details>
          <summary className="cursor-pointer text-label-sm font-semibold text-primary">Scenes and sources</summary>
          <p className="my-2 text-caption text-secondary">Scene switches go to Preview in Studio mode and directly to Program otherwise.</p>
          <div className="grid gap-x-6 [grid-template-columns:repeat(auto-fit,minmax(min(100%,22rem),1fr))]">{sceneRows.map(renderRow)}</div>
        </details>
      )}
    </section>
  );
}
