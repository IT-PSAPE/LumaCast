// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Stage, TextElementPayload } from '@lumacast/composition';
import type { AppSnapshot } from '@lumacast/protocol';
import { BindingProvider, type BindingValue } from '../../../packages/canvas/src/binding-context';
import { useResolvedText } from '../../../packages/canvas/src/use-resolved-text';
import { asClient, createProject, installMain, installMedia, liveState, openShow, resetStores, type FakeMain } from './fixtures/session-show';
import { StageMessageBar } from '@renderer/features/playback/stage-message-bar';
import { useLiveBindingValue, useStageBindingValue, useStageScene } from '@renderer/features/playback/use-stage-scene';

vi.hoisted(() => { globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never; });

const NOW = 1_700_000_000_000;
const HOST_AHEAD = 60_000;
let main: FakeMain;
let onStage: BindingValue;
let onPreview: BindingValue;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
  installMedia();
});
afterEach(() => { cleanup(); resetStores(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const linked = { type: 'text', payload: { text: '', binding: { kind: 'stage-message' } } } as unknown as Stage['elements'][number];
const group = { type: 'group', payload: { children: [linked] } } as unknown as Stage['elements'][number];

function Outputs() {
  const scene = useStageScene();
  onStage = useStageBindingValue(scene);
  onPreview = useLiveBindingValue(scene);
  return null;
}
async function open(patch: Partial<AppSnapshot> = {}) {
  main = installMain(createProject(patch));
  return openShow(<><StageMessageBar /><Outputs /></>);
}
const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message to the stage' });
const type = (text: string) => { act(() => input().focus()); fireEvent.change(input(), { target: { value: text } }); };
const enter = (options = {}) => act(async () => { fireEvent.keyDown(input(), { key: 'Enter', ...options }); });
const button = (name: string) => screen.getByRole('button', { name });

it('puts what is typed on the stage and nowhere else, until the next message or Clear', async () => {
  await open();
  expect(onStage.stageMessage).toBe('');
  type('  Two minutes  ');
  await enter({ shiftKey: true });
  expect(onStage.stageMessage).toBe('');
  await enter();
  expect([onStage.stageMessage, onPreview.stageMessage]).toEqual(['Two minutes', '']);
  expect(input().value).toBe('');
  // The keyboard goes back to the slides.
  expect(document.activeElement).toBe(document.body);
  type('Wrap up');
  await act(async () => { fireEvent.click(button('Send')); });
  expect(onStage.stageMessage).toBe('Wrap up');
  // Not the async form: it takes a turn of the event loop for each of the hour's 180,000 schedule ticks.
  act(() => { vi.advanceTimersByTime(3_600_000); });
  expect(onStage.stageMessage).toBe('Wrap up');
  // Pressing a button focuses it first, which must not open the bar and take the button away.
  const clear = button('Clear stage message');
  act(() => clear.focus());
  fireEvent.click(clear);
  expect(clear.isConnected).toBe(false);
  expect(onStage.stageMessage).toBe('');
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
});

it('takes a message down after the chosen time, never the one that replaced it', async () => {
  const view = await open();
  type('Ten');
  fireEvent.click(button('10 s'));
  await enter();
  await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
  expect(screen.getByText('00:04')).toBeTruthy();
  type('Ten more');
  await enter();
  await act(async () => { await vi.advanceTimersByTimeAsync(9_900); });
  expect(onStage.stageMessage).toBe('Ten more');
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(onStage.stageMessage).toBe('');
  view.unmount();
  await open();
  type('Again');
  expect(button('10 s').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button('Until cleared'));
  await enter();
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(onStage.stageMessage).toBe('Again');
});

it('keeps an unsent message through Escape and says when nobody would see it', async () => {
  const [front] = createProject().stages;
  const view = await open({ stages: [front!, { ...front!, id: 'back', elements: [group] }] });
  type('Hello');
  expect(screen.getByText('No stage is showing.')).toBeTruthy();
  act(() => view.show.stage.setCurrentStageId('front'));
  expect(screen.getByText('“front” has no text linked to Stage message.')).toBeTruthy();
  act(() => view.show.stage.setCurrentStageId('back'));
  expect(screen.queryByText(/No stage|no text linked/)).toBeNull();
  fireEvent.keyDown(input(), { key: 'Escape' });
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  expect([input().value, onStage.stageMessage]).toEqual(['Hello', '']);
});

it('goes through the host, which alone takes it down, and gives the text back when it is refused', async () => {
  const view = await open();
  main.emit('state', { ...asClient(), clockOffsetMs: HOST_AHEAD } as never);
  main.emit('project', { epoch: 1, seq: 1, kind: 'reset', snapshot: createProject() });
  main.answer = async () => ({ ok: false, reason: 'The host is busy. Try again' });
  type('Come off');
  await enter();
  expect(main.sent).toEqual([{ type: 'stage.message', text: 'Come off', seconds: null }]);
  expect([input().value, view.notices]).toEqual(['Come off', ['The host is busy. Try again']]);
  fireEvent.change(input(), { target: { value: '' } });
  const stageMessage = { text: 'From the host', sentAtMs: NOW + HOST_AHEAD, clearAtMs: NOW + HOST_AHEAD + 5_000 };
  main.emit('live', liveState({ stageMessage }));
  expect(onStage.stageMessage).toBe('From the host');
  const shown = view.show.stage.message;
  expect(shown).toEqual({ text: 'From the host', sentAtMs: NOW, clearAtMs: NOW + 5_000 });
  main.emit('live', liveState({ stageMessage, contentVisible: false }));
  expect(view.show.stage.message).toBe(shown);
  await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
  expect(onStage.stageMessage).toBe('From the host');
  main.emit('live', liveState());
  expect(onStage.stageMessage).toBe('');
});

it('cannot be used by an operator without Show', async () => {
  await open();
  main.emit('state', asClient([]));
  expect(input().disabled).toBe(true);
});

it('draws the message on a stage and a placeholder where there is none to show', () => {
  const payload: Pick<TextElementPayload, 'text' | 'binding'> = { text: '', binding: { kind: 'stage-message' } };
  const read = (stageMessage: string | null) => renderHook(() => useResolvedText(payload), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <BindingProvider value={{ currentSlideText: null, nextSlideText: null, slideNotes: null, timerReadings: {}, stageMessage }}>{children}</BindingProvider>
    ),
  }).result.current.text;
  expect([read(null), read(''), read('Smile')]).toEqual(['[Stage Message]', '', 'Smile']);
});
