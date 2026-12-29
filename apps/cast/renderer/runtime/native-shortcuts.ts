import { create } from 'zustand';
import { normalizeGlobalShortcut, type StreamShortcutProfile } from '@lumacast/stream-model';
import { castApi } from './cast-gateway';
import { readableError } from './readable-error';

const OUTPUT_KEY = 'lumacast.output-shortcuts.v1';

export type OutputBindings = Record<string, string>;
export type ApplyStreamBindings = (next: StreamShortcutProfile) => Promise<StreamShortcutProfile>;

function savedOutputs(): OutputBindings {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(OUTPUT_KEY) ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([, key]) => typeof key === 'string' && key));
    }
  } catch { /* Corrupt preferences cannot turn an output on. */ }
  return {};
}

interface NativeShortcuts {
  outputs: OutputBindings;
  outputError: string;
  profile: StreamShortcutProfile | null;
  streamError: string;
  retryStreamLoad: (() => void) | null;
  saveProfile: ApplyStreamBindings | null;
  capturing: boolean;
  captureError: string;
}

export const useNativeShortcuts = create<NativeShortcuts>(() => ({
  outputs: savedOutputs(), outputError: '', profile: null, streamError: '', retryStreamLoad: null, saveProfile: null, capturing: false, captureError: '',
}));

export function setStreamBindings(profile: StreamShortcutProfile, saveProfile: ApplyStreamBindings) {
  useNativeShortcuts.setState({ profile, saveProfile, retryStreamLoad: null, streamError: profile.registrationError ?? '' });
}

// A transient read failure can be retried from Settings without starting Studio.
// Once Studio takes ownership, an old read must never replace its bindings.
export function loadStreamShortcuts(prepare: (next?: StreamShortcutProfile) => Promise<StreamShortcutProfile>) {
  let cancelled = false;
  function load() {
    if (cancelled) return;
    useNativeShortcuts.setState({ streamError: '', retryStreamLoad: null });
    void prepare().then(profile => {
      if (!cancelled) setStreamBindings(profile, prepare);
    }, error => {
      if (!cancelled) useNativeShortcuts.setState({ streamError: readableError(error), retryStreamLoad: load });
    });
  }
  load();
  return () => {
    cancelled = true;
    useNativeShortcuts.setState({ saveProfile: null, retryStreamLoad: null });
  };
}

export async function setShortcutCapture(active: boolean) {
  useNativeShortcuts.setState({ capturing: active });
  try {
    await castApi.setShortcutCapture?.(active);
    if (!active) useNativeShortcuts.setState({ captureError: '' });
  } catch (error) {
    useNativeShortcuts.setState({ captureError: readableError(error) });
    throw error;
  }
}

export async function registerOutputBindings(next: OutputBindings, rollback = useNativeShortcuts.getState().outputs) {
  const register = castApi.setOutputShortcuts;
  if (!register) throw new Error('System-wide shortcuts require the desktop app.');
  await register(next);
  try {
    if (Object.keys(next).length) localStorage.setItem(OUTPUT_KEY, JSON.stringify(next));
    else localStorage.removeItem(OUTPUT_KEY);
  } catch (error) {
    await register(rollback);
    throw error;
  }
  useNativeShortcuts.setState({ outputs: next, outputError: '' });
}

function profileKeys(profile: StreamShortcutProfile) {
  const keys = [...Object.values(profile.hotkeys), ...Object.values(profile.sceneSwitchHotkeys), ...Object.values(profile.sourceVisibilityHotkeys)];
  return new Set(keys.map(key => {
    try { return normalizeGlobalShortcut(key); } catch { return ''; }
  }));
}

async function saveStream(profile: StreamShortcutProfile) {
  const { saveProfile } = useNativeShortcuts.getState();
  if (!saveProfile) throw new Error('Stream is starting. Try again in a moment.');
  const saved = await saveProfile(profile);
  if (saved.registrationError) throw new Error(saved.registrationError);
  if (useNativeShortcuts.getState().saveProfile === saveProfile) setStreamBindings(saved, saveProfile);
}

export async function applyShortcutChanges(outputs: OutputBindings, profile: StreamShortcutProfile | null) {
  const state = useNativeShortcuts.getState();
  const outputChanged = !!state.outputError || JSON.stringify(outputs) !== JSON.stringify(state.outputs);
  if (!profile) {
    if (outputChanged) await registerOutputBindings(outputs);
    if (state.captureError) await setShortcutCapture(false);
    return;
  }
  if (!state.saveProfile || !state.profile) throw new Error('Stream is starting. Try again in a moment.');
  const previous = state.profile;
  const previousKeys = profileKeys(previous);
  const transfer = outputChanged && Object.values(outputs).some(key => previousKeys.has(key));
  // An output taking a Stream chord has to wait for Stream to release it.
  // For a two-way swap, release the outgoing output chord without persisting
  // the intermediate state. Restore in the reverse order on failure.
  let streamSaved = false;
  try {
    if (transfer) {
      if (!castApi.setOutputShortcuts) throw new Error('System-wide shortcuts require the desktop app.');
      await castApi.setOutputShortcuts({});
    } else if (outputChanged) await registerOutputBindings(outputs);
    await saveStream(profile);
    streamSaved = true;
    if (transfer) await registerOutputBindings(outputs, {});
  } catch (error) {
    if (streamSaved) {
      try { await saveStream(previous); }
      catch (restoreError) { useNativeShortcuts.setState({ streamError: readableError(restoreError) }); }
    }
    if (outputChanged) {
      try { await registerOutputBindings(state.outputs); }
      catch (restoreError) { useNativeShortcuts.setState({ outputError: readableError(restoreError) }); }
    }
    throw error;
  }
  if (state.captureError) await setShortcutCapture(false);
}
