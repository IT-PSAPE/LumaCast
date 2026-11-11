import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssetEditorProvider, useDeckEditor, useOverlayEditor, useStageEditor, useThemeEditor } from '../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { PlaybackProvider, useAudio, usePresentationLayers, usePresentationMediaLayer, useVideo } from '../../../../../apps/cast/renderer/contexts/playback/playback-context';

// A playback transport tick (audio `timeupdate`, video `timeupdate`) must
// re-render only the transport consumers, never editor or library/layer
// consumers: each domain publishes through its own narrow, memoised context.

const stable = vi.hoisted(() => ({
  setStatusText: vi.fn(),
  mutatePatch: vi.fn(),
  record: vi.fn(),
  clearOutputItem: vi.fn(),
  empty: [] as never[],
  emptyMap: new Map(),
  navigation: { currentOutputItemRef: { id: 'item-1', type: 'presentation' }, outputArmVersion: 0, clearOutputItem: undefined as unknown as () => void },
  workbench: { state: { workbenchMode: 'show', overlayDefaults: { animationKind: 'dissolve', durationMs: 400, autoClearDurationMs: null } } },
  audioAsset: { id: 'audio-1', type: 'audio', name: 'Track', src: 'cast-media://audio-1' },
}));
stable.navigation.clearOutputItem = stable.clearOutputItem;
const mediaAssets = [stable.audioAsset];
const mediaAssetsById = new Map(mediaAssets.map((asset) => [asset.id, asset]));

vi.mock('../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useCast: () => ({ setStatusText: stable.setStatusText, mutatePatch: stable.mutatePatch }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/workbench-context', () => ({
  useWorkbench: () => stable.workbench,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/navigation-context', () => ({
  useNavigation: () => stable.navigation,
}));
vi.mock('../../../../../apps/cast/renderer/contexts/observability-port', () => ({
  useObservabilityPort: () => ({ record: stable.record }),
}));
vi.mock('../../../../../apps/cast/renderer/contexts/use-project-content', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjectContent: () => ({
    overlays: stable.empty,
    presentationThemes: stable.empty,
    lyricThemes: stable.empty,
    overlayThemes: stable.empty,
    stages: stable.empty,
    slideElementsBySlideId: stable.emptyMap,
    slides: stable.empty,
    presentationsById: stable.emptyMap,
    lyricsById: stable.emptyMap,
    mediaAssets,
    mediaAssetsById,
    overlaysById: stable.emptyMap,
  }),
}));
vi.mock('@lumacast/canvas', () => ({
  getLayerVideoElement: vi.fn(() => null),
  retainVideoSource: vi.fn(() => ({ setOptions: vi.fn(), release: vi.fn() })),
  subscribeToVideoPool: vi.fn(() => () => {}),
}));
vi.mock('../../../../../apps/cast/renderer/runtime/ndi-audio-capture', () => ({
  addNdiAudioElement: vi.fn(),
  removeNdiAudioElement: vi.fn(),
}));

const renders = { audio: 0, video: 0, layers: 0, mediaLayer: 0, overlayEditor: 0, themeEditor: 0, deckEditor: 0, stageEditor: 0 };
function Consumers() {
  useAudio(); renders.audio += 1;
  return null;
}
function VideoConsumer() { useVideo(); renders.video += 1; return null; }
function LayersConsumer() { usePresentationLayers(); renders.layers += 1; return null; }
function MediaLayerConsumer() { usePresentationMediaLayer(); renders.mediaLayer += 1; return null; }
function EditorConsumers() {
  useOverlayEditor(); renders.overlayEditor += 1;
  return null;
}
function ThemeConsumer() { useThemeEditor(); renders.themeEditor += 1; return null; }
function DeckConsumer() { useDeckEditor(); renders.deckEditor += 1; return null; }
function StageConsumer() { useStageEditor(); renders.stageEditor += 1; return null; }

let audioElement: HTMLAudioElement | null = null;
const realCreateElement = document.createElement.bind(document);

beforeEach(() => {
  for (const key of Object.keys(renders) as (keyof typeof renders)[]) renders[key] = 0;
  audioElement = null;
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    const element = realCreateElement(tag, options);
    if (tag === 'audio') audioElement = element as HTMLAudioElement;
    return element;
  }) as typeof document.createElement);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function mount() {
  render(
    <AssetEditorProvider>
      <PlaybackProvider>
        <Consumers />
        <VideoConsumer />
        <LayersConsumer />
        <MediaLayerConsumer />
        <EditorConsumers />
        <ThemeConsumer />
        <DeckConsumer />
        <StageConsumer />
      </PlaybackProvider>
    </AssetEditorProvider>,
  );
}

describe('playback tick isolation', () => {
  it('re-renders only audio consumers on an audio timeupdate', () => {
    mount();
    expect(audioElement).not.toBeNull();
    const before = { ...renders };

    act(() => {
      Object.defineProperty(audioElement!, 'currentTime', { value: 12.5, configurable: true });
      audioElement!.dispatchEvent(new Event('timeupdate'));
    });

    expect(renders.audio).toBeGreaterThan(before.audio);
    expect(renders.video).toBe(before.video);
    expect(renders.layers).toBe(before.layers);
    expect(renders.mediaLayer).toBe(before.mediaLayer);
    expect(renders.overlayEditor).toBe(before.overlayEditor);
    expect(renders.themeEditor).toBe(before.themeEditor);
    expect(renders.deckEditor).toBe(before.deckEditor);
    expect(renders.stageEditor).toBe(before.stageEditor);
  });

  it('does not re-render editor or layer consumers for repeated ticks', () => {
    mount();
    const before = { ...renders };
    act(() => {
      for (let t = 1; t <= 20; t += 1) {
        Object.defineProperty(audioElement!, 'currentTime', { value: t / 4, configurable: true });
        audioElement!.dispatchEvent(new Event('timeupdate'));
      }
    });
    expect(renders.layers).toBe(before.layers);
    expect(renders.overlayEditor).toBe(before.overlayEditor);
    expect(renders.themeEditor).toBe(before.themeEditor);
    expect(renders.deckEditor).toBe(before.deckEditor);
    expect(renders.stageEditor).toBe(before.stageEditor);
  });
});
