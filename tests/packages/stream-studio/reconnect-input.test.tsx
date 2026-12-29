// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDefaultProject, type StreamSource } from '@lumacast/stream-model';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceProperties } from '../../../packages/stream-studio/src/docks/source-properties';
import { DEFAULT_CHROMA_KEY, DEFAULT_SOURCE_CROP, DEFAULT_SOURCE_FILTERS } from '../../../packages/stream-studio/src/shared/source-factory';

vi.mock('../../../packages/stream-studio/src/audio/audio-mixer', () => ({}));

afterEach(cleanup);

it('offers to reconnect a camera only once it is unavailable', () => {
  const source = { id: 'cam', kind: 'camera', name: 'Front', label: 'Front', visible: true, locked: false, volume: 1, muted: false, transform: { x: 0, y: 0, width: 100, height: 100, rotation: 0 } } as unknown as StreamSource;
  const project = createDefaultProject('linux');
  const onReconnectInput = vi.fn();
  const props = {
    source, project, activeSceneId: project.scenes[0]!.id, referenceableScenes: [], platform: 'linux', working: false,
    desktopAudioMode: 'unavailable', inputDeviceOptions: { camera: [], microphone: [] }, runtimesSnapshot: new Map(),
    mediaElements: new Map(), mediaPlaybackStates: {}, textStyle: null, filters: DEFAULT_SOURCE_FILTERS, crop: DEFAULT_SOURCE_CROP, chromaKey: DEFAULT_CHROMA_KEY, hasAudioMeter: false, onReconnectInput,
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
