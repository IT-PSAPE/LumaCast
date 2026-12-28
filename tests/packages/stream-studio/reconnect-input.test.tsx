// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDefaultProject, type StreamSource } from '@lumacast/stream-model';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

vi.stubGlobal('AudioWorkletNode', class {});
const { SourceProperties } = await import('../../../packages/stream-studio/src/docks/source-properties');

afterEach(cleanup);

it('offers to reconnect a camera only once it is unavailable', () => {
  const source = { id: 'cam', kind: 'camera', name: 'Front', visible: true, locked: false, volume: 1, muted: false, transform: { x: 0, y: 0, width: 100, height: 100, rotation: 0 } } as unknown as StreamSource;
  const project = createDefaultProject('linux');
  const onReconnectInput = vi.fn();
  const props = {
    source, project, activeSceneId: project.scenes[0]!.id, referenceableScenes: [], platform: 'linux', working: false,
    desktopAudioMode: 'unavailable', inputDeviceOptions: { camera: [], microphone: [] }, runtimesSnapshot: new Map(),
    mediaElements: new Map(), mediaPlaybackStates: {}, textStyle: null, filters: {}, crop: {}, chromaKey: {}, hasAudioMeter: false, onReconnectInput,
  } as unknown as ComponentProps<typeof SourceProperties>;
  // Hidden, so nothing asks for the device, and then still opening.
  const { rerender } = render(<SourceProperties {...props} />);
  expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  rerender(<SourceProperties {...props} sourceStatus={{ state: 'starting' }} />);
  expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  rerender(<SourceProperties {...props} sourceStatus={{ state: 'unavailable' }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(onReconnectInput).toHaveBeenCalledWith(source);
});
