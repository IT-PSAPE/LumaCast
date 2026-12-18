// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultProject, createDefaultTextStyle, type AudioFilters, type AudioTrack, type StreamProject, type StreamSource, MAX_SOURCE_GROUP_DEPTH } from '@lumacast/stream-model';
import { ProjectStore } from '../../../../packages/stream-host/src/project-store';

type Workspace = Awaited<ReturnType<ProjectStore['load']>>;
type StoreOptions = ConstructorParameters<typeof ProjectStore>[1];

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lumastream-project-'));
  temporaryDirectories.push(directory);
  return directory;
}

async function tmpStore(options?: StoreOptions): Promise<{ directory: string; store: ProjectStore }> {
  const directory = await temporaryDirectory();
  return { directory, store: new ProjectStore(directory, options) };
}

async function seed(directory: string, project: StreamProject): Promise<void> {
  await writeFile(path.join(directory, 'scene-collection.json'), JSON.stringify(project), 'utf8');
}

/** Writes `project` as a legacy scene-collection file in a fresh directory and loads it. */
async function openSeeded(project: StreamProject, options?: StoreOptions): Promise<{ directory: string; store: ProjectStore; workspace: Workspace }> {
  const directory = await temporaryDirectory();
  await seed(directory, project);
  const store = new ProjectStore(directory, options);
  return { directory, store, workspace: await store.load() };
}

async function expectRejected(project: StreamProject, message: string | RegExp, options?: StoreOptions): Promise<void> {
  const directory = await temporaryDirectory();
  await seed(directory, project);
  await expect(new ProjectStore(directory, options).load()).rejects.toThrow(message);
}

function saveProject(store: ProjectStore, workspace: Workspace, project: StreamProject): Promise<void> {
  return store.save(workspace.activeCollectionId, workspace.activeProfileId, project);
}

function buildProject(configure: (project: StreamProject) => void): StreamProject {
  const project = createDefaultProject();
  configure(project);
  return project;
}

function addSource(project: StreamProject, source: StreamSource): StreamSource {
  const scene = project.scenes[0];
  if (!scene) throw new Error('Default Stream project has no scene.');
  scene.sources.push(source);
  return source;
}

function projectWithSource(build: (project: StreamProject) => StreamSource): StreamProject {
  return buildProject((project) => { addSource(project, build(project)); });
}

function firstSource(project: StreamProject, kind?: StreamSource['kind']): StreamSource {
  const sources = project.scenes[0]?.sources ?? [];
  const source = kind ? sources.find((item) => item.kind === kind) : sources[0];
  if (!source) throw new Error(`${kind ?? 'First'} source was not created.`);
  return source;
}

function sourceById(project: StreamProject, id: string): StreamSource {
  const source = project.scenes[0]?.sources.find((item) => item.id === id);
  if (!source) throw new Error(`Source ${id} was not found.`);
  return source;
}

function withSource(build: () => StreamProject, mutate: (source: StreamSource) => void): StreamProject {
  const project = build();
  mutate(firstSource(project));
  return project;
}

function mapSources(project: StreamProject, transform: (source: StreamSource) => StreamSource): StreamProject {
  return { ...project, scenes: project.scenes.map((scene) => ({ ...scene, sources: scene.sources.map(transform) })) };
}

/** Saves a patched copy of one source and reloads, so tests assert on what actually persisted. */
async function saveSourcePatch(store: ProjectStore, workspace: Workspace, id: string, patch: (source: StreamSource) => StreamSource): Promise<Workspace> {
  await saveProject(store, workspace, mapSources(workspace.project, (source) => source.id === id ? patch(source) : source));
  return store.load();
}

function projectWithDisplaySource(): StreamProject {
  return projectWithSource((project) => ({
    id: 'display-source',
    name: 'Display 1',
    kind: 'display',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: project.output.width, height: project.output.height },
    captureId: 'screen:1',
    cursorMode: 'never',
  }));
}

function projectWithWindowSource(): StreamProject {
  return projectWithSource((project) => ({
    id: 'window-source', name: 'Music Player', kind: 'window', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: project.output.width, height: project.output.height },
    captureId: 'window:123:456',
  }));
}

function projectWithTextSource(): StreamProject {
  return projectWithSource(() => ({
    id: 'text-source', name: 'Title', kind: 'text', visible: true, muted: false, volume: 1,
    transform: { x: 100, y: 80, width: 800, height: 240 }, text: 'Stream title', color: '#ffffff', textStyle: createDefaultTextStyle(),
  }));
}

function cameraSource(overrides: Partial<StreamSource> = {}): StreamSource {
  return {
    id: 'camera-source', name: 'Camera', kind: 'camera', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 320, height: 240 },
    ...overrides,
  };
}

const customTextStyle = (() => {
  const style = createDefaultTextStyle();
  style.fontFamily = 'Georgia';
  style.fontSize = 68;
  style.bold = false;
  style.italic = true;
  style.horizontalAlignment = 'center';
  style.verticalAlignment = 'bottom';
  style.outline = { enabled: true, color: '#123456', width: 5 };
  style.shadow = { enabled: true, color: '#654321', blur: 18, offsetX: -7, offsetY: 12 };
  style.background = { color: '#abcdef', opacity: 0.42 };
  return style;
})();

function projectWithMicrophoneSource(): StreamProject {
  return projectWithSource(() => {
    const audioFilters: AudioFilters = {
      gainDb: 0,
      noiseSuppression: false,
      noiseGate: false,
      noiseGateOpenThresholdDb: -26,
      noiseGateCloseThresholdDb: -32,
      noiseGateAttackMs: 10,
      noiseGateHoldMs: 150,
      noiseGateReleaseMs: 250,
      expander: false,
      expanderThresholdDb: -40,
      expanderRatio: 2,
      expanderAttackMs: 10,
      expanderReleaseMs: 150,
      compressor: false,
      compressorThresholdDb: -18,
      compressorRatio: 4,
      limiter: false,
    };
    return {
      id: 'microphone-source',
      name: 'Microphone',
      kind: 'microphone',
      visible: true,
      muted: false,
      volume: 1,
      transform: { x: 0, y: 0, width: 1, height: 1 },
      audioFilters,
    };
  });
}

function projectWithDesktopAudioSource(): StreamProject {
  return projectWithSource(() => ({
    id: 'desktop-audio-source',
    name: 'Desktop Audio',
    kind: 'desktop-audio',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 1, height: 1 },
    captureId: 'screen:1',
  }));
}

function projectWithApplicationAudioSource(): StreamProject {
  return projectWithSource(() => ({
    id: 'application-audio-source',
    name: 'Music Player',
    kind: 'application-audio',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: 1, height: 1 },
    applicationPath: 'C:\\Program Files\\Music Player\\player.exe',
  }));
}

function projectWithMediaSource(): StreamProject {
  return projectWithSource((project) => ({
    id: 'media-source',
    name: 'Clip',
    kind: 'media',
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: project.output.width, height: project.output.height },
    assetId: '00000000-0000-4000-8000-000000000001',
    assetExtension: 'mp4',
    mediaKind: 'video',
    loop: false,
    restartPlaybackWhenActive: false,
    showNothingWhenPlaybackEnds: false,
  }));
}

const playbackRestartKinds = ['media', 'browser', 'slideshow', 'presentation'] as const;
type PlaybackRestartSourceKind = (typeof playbackRestartKinds)[number];

function projectWithPlaybackRestartSource(kind: PlaybackRestartSourceKind): StreamProject {
  return projectWithSource((project) => ({
    id: `${kind}-source`,
    name: kind,
    kind,
    visible: true,
    muted: false,
    volume: 1,
    transform: { x: 0, y: 0, width: project.output.width, height: project.output.height },
    ...(kind === 'media' ? { assetId: '00000000-0000-4000-8000-000000000003', assetExtension: 'mp3', mediaKind: 'audio' } : {}),
    ...(kind === 'browser' ? { url: 'https://example.com' } : {}),
    ...(kind === 'slideshow' ? {
      slideshowImages: [{ assetId: '00000000-0000-4000-8000-000000000004', assetExtension: 'png', name: 'Slide' }],
      slideIndex: 0,
    } : {}),
    ...(kind === 'presentation' ? {
      presentationSlides: [{ assetId: '00000000-0000-4000-8000-000000000005', assetExtension: 'png', name: 'Slide' }],
      slideIndex: 0,
    } : {}),
  }));
}

function groupSource(id: string, name: string, children: StreamSource[]): StreamSource {
  return { id, name, kind: 'group', visible: true, muted: false, volume: 1, transform: { x: 0, y: 0, width: 1, height: 1 }, children };
}

const groupLeaf: StreamSource = {
  id: 'group-leaf', name: 'Leaf', kind: 'text', visible: true, muted: false, volume: 1,
  transform: { x: 0, y: 0, width: 1, height: 1 }, text: 'Leaf', color: '#ffffff',
};

/** Wraps the leaf in `levels` groups; the outermost group is returned. */
function nestedGroups(levels: number, idPrefix: string, namePrefix: string): StreamSource {
  let nested = groupLeaf;
  for (let depth = 0; depth < levels; depth += 1) nested = groupSource(`${idPrefix}-${depth}`, `${namePrefix} ${depth}`, [nested]);
  return nested;
}

function sceneSource(id: string, name: string, referencedSceneId: string): StreamSource {
  return {
    id, name, kind: 'scene', referencedSceneId, visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 1920, height: 1080 },
  };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

interface RejectedCase {
  label: string;
  project: StreamProject;
  error: string | RegExp;
  options?: StoreOptions;
}

describe('LumaStream rejected persisted settings', () => {
  const rejectedCases: RejectedCase[] = [
    // text
    {
      label: 'text styling on non-text sources',
      project: withSource(projectWithDisplaySource, (source) => { Object.assign(source, { textStyle: createDefaultTextStyle() }); }),
      error: 'Project contains invalid text settings.',
    },
    // audio
    {
      label: 'an audio input device on a non-camera source',
      project: withSource(projectWithDisplaySource, (source) => { Object.assign(source, { audioDeviceId: 'explicit-audio-input' }); }),
      error: 'invalid camera audio device',
    },
    {
      label: 'a camera audio input that would select the implicit default microphone',
      project: (() => {
        const project = projectWithDisplaySource();
        addSource(project, cameraSource({ audioDeviceId: 'default' }));
        return project;
      })(),
      error: 'invalid camera audio device',
    },
    {
      label: 'a relative executable path',
      project: withSource(projectWithApplicationAudioSource, (source) => { source.applicationPath = 'player.exe'; }),
      error: 'invalid application audio source',
    },
    {
      label: 'an application audio source without an executable path',
      project: withSource(projectWithApplicationAudioSource, (source) => { delete source.applicationPath; }),
      error: 'incomplete application audio source',
    },
    {
      label: 'unsupported track numbers',
      project: withSource(projectWithMicrophoneSource, (source) => { Object.assign(source, { audioTracks: [1, 7] }); }),
      error: 'Project contains invalid audio track routing.',
    },
    {
      label: 'duplicate track assignments',
      project: (() => {
        const project = withSource(projectWithMicrophoneSource, (source) => { source.audioTracks = [1]; });
        Object.assign(project.output, { recordingAudioTracks: [2, 2] });
        return project;
      })(),
      error: 'Project contains invalid video settings.',
    },
    {
      label: 'gain outside the supported range',
      project: withSource(projectWithMicrophoneSource, (source) => { source.audioFilters!.gainDb = 30.5; }),
      error: 'Project contains invalid audio filters.',
    },
    {
      label: 'a balance outside the supported stereo range',
      project: withSource(projectWithDisplaySource, (source) => { source.balance = 1.01; }),
      error: 'Project contains invalid source audio balance.',
    },
    // capture and source state
    {
      label: 'unsupported cursor modes',
      project: withSource(projectWithDisplaySource, (source) => { Object.assign(source, { cursorMode: 'sometimes' }); }),
      error: 'Project contains invalid cursor capture settings.',
    },
    {
      label: 'cursor settings on non-capture sources',
      project: withSource(projectWithDisplaySource, (source) => { source.cursorMode = 'never'; source.kind = 'camera'; }),
      error: 'Project contains invalid cursor capture settings.',
    },
    {
      label: 'a non-boolean saved lock setting',
      project: withSource(projectWithDisplaySource, (source) => { Object.assign(source, { locked: 'yes' }); }),
      error: 'Project contains invalid source lock settings.',
    },
    {
      label: 'source rotation outside the canonical range',
      project: withSource(projectWithDisplaySource, (source) => { source.transform.rotation = 181; }),
      error: 'Project contains an invalid source transform.',
    },
    {
      label: 'camera modes outside the supported presets',
      project: projectWithSource(() => cameraSource({
        name: 'USB Camera', transform: { x: 0, y: 0, width: 640, height: 360 }, cameraFrameRate: 120 as never,
      })),
      error: 'Project contains invalid camera frame-rate settings.',
    },
    // playback restart
    ...playbackRestartKinds.map((kind) => ({
      label: `non-boolean Program reset values on ${kind} sources`,
      project: withSource(() => projectWithPlaybackRestartSource(kind), (source) => { Object.assign(source, { restartPlaybackWhenActive: 'yes' }); }),
      error: 'invalid playback restart setting',
    })),
    {
      label: 'the Program reset option on capture sources',
      project: withSource(projectWithDisplaySource, (source) => { source.restartPlaybackWhenActive = true; }),
      error: 'invalid playback restart setting',
    },
    {
      label: 'the Program reset option on other sources',
      project: withSource(projectWithTextSource, (source) => { source.restartPlaybackWhenActive = true; }),
      error: 'invalid playback restart setting',
    },
    // output
    {
      label: 'a saved rate-control mode unsupported by its selected encoder',
      project: buildProject((project) => { project.output.streamVideoEncoder = 'libopenh264'; project.output.streamRateControl = 'quality'; }),
      error: 'Project contains invalid video settings.',
      options: { platform: 'win32' },
    },
    {
      label: 'an output width above the engine bounds',
      project: buildProject((project) => { project.output.width = 16385; }),
      error: 'Project contains invalid video settings.',
    },
    {
      label: 'a canvas base width above the engine bounds',
      project: buildProject((project) => { project.output.baseWidth = 16385; }),
      error: 'Project contains invalid video settings.',
    },
    {
      label: 'a canvas base height below the engine bounds',
      project: buildProject((project) => { project.output.baseHeight = 179; }),
      error: 'Project contains invalid video settings.',
    },
    {
      label: 'a frame rate above the engine bounds',
      project: buildProject((project) => { project.output.frameRate = 240.01; }),
      error: 'Project contains invalid video settings.',
    },
    // hotkeys
    {
      label: 'bindings for scene IDs that are absent from the collection',
      project: { ...createDefaultProject(), sceneSwitchHotkeys: { missing: 'Control+Shift+1' } },
      error: 'Project contains invalid scene switch hotkeys.',
    },
    {
      label: 'bindings for source IDs that are absent from the collection',
      project: { ...createDefaultProject(), sourceVisibilityHotkeys: { missing: 'Control+Shift+2' } },
      error: 'Project contains invalid source visibility hotkeys.',
    },
    // slideshows
    {
      label: 'slideshow settings outside their supported bounds',
      project: buildProject((project) => {
        addSource(project, {
          id: 'slide-show', name: 'Invalid Slides', kind: 'slideshow', visible: true, muted: false, volume: 1,
          transform: { x: 0, y: 0, width: project.output.width, height: project.output.height },
          slideshowImages: [{ assetId: 'f53a46ac-0bd4-4cab-8ab1-3d7c5a66f0af', assetExtension: 'exe', name: 'Invalid' }],
          slideshowIntervalSeconds: 0,
        });
      }),
      error: 'Project contains invalid slide images.',
    },
    // groups
    {
      label: 'source groups nested beyond the safe limit',
      project: buildProject((project) => { addSource(project, nestedGroups(MAX_SOURCE_GROUP_DEPTH + 1, 'group', 'Group')); }),
      error: 'Source groups exceed the maximum nesting depth.',
    },
    {
      label: 'duplicate source IDs inside a group',
      project: buildProject((project) => {
        addSource(project, groupSource('shared-id', 'Group', [{ ...groupLeaf, id: 'shared-id', name: 'Child', text: 'Child' }]));
      }),
      error: 'Project contains duplicate source IDs.',
    },
    // scene sources
    {
      label: 'a Scene source that references a missing target',
      project: buildProject((project) => { addSource(project, sceneSource('scene-ref', 'Missing', 'absent')); }),
      error: 'A scene source references a scene that does not exist.',
    },
    {
      label: 'a Scene source that references its own scene',
      project: buildProject((project) => { addSource(project, sceneSource('scene-ref', 'Self', project.scenes[0]!.id)); }),
      error: 'Scene references cannot contain a cycle.',
    },
    {
      label: 'indirect Scene source cycles',
      project: buildProject((project) => {
        const first = project.scenes[0]!;
        const second = { id: 'second-scene', name: 'Second', sources: [sceneSource('second-to-first', 'First', first.id)] };
        first.sources.push(sceneSource('first-to-second', 'Second', second.id));
        project.scenes.push(second);
      }),
      error: 'Scene references cannot contain a cycle.',
    },
    {
      label: 'a Scene reference on a non-Scene source',
      project: buildProject((project) => {
        addSource(project, {
          id: 'color-ref', name: 'Color', kind: 'color', color: '#ffffff', referencedSceneId: project.scenes[0]!.id, visible: true, muted: false, volume: 1,
          transform: { x: 0, y: 0, width: 1920, height: 1080 },
        });
      }),
      error: 'Project contains an invalid Scene source reference.',
    },
  ];

  it.each(rejectedCases)('rejects $label', async ({ project, error, options }) => {
    await expectRejected(project, error, options);
  });
});

describe('LumaStream legacy defaults and round-trips', () => {
  const legacyDefaults: Array<{
    label: string;
    build: () => StreamProject;
    strip: (source: StreamSource) => void;
    read: (source: StreamSource) => unknown;
    defaultValue: unknown;
    patch: (source: StreamSource) => StreamSource;
    patched: unknown;
  }> = [
    {
      label: 'defaults older display captures to motion and round-trips the selected mode',
      build: projectWithDisplaySource,
      strip: (source) => { delete source.cursorMode; },
      read: (source) => source.cursorMode,
      defaultValue: 'motion',
      patch: (source) => ({ ...source, cursorMode: 'always' as const }),
      patched: 'always',
    },
    {
      label: 'defaults older audio filters to unity gain and round-trips the setting',
      build: projectWithMicrophoneSource,
      strip: (source) => { delete (source.audioFilters as Partial<AudioFilters>).gainDb; },
      read: (source) => source.audioFilters?.gainDb,
      defaultValue: 0,
      patch: (source) => ({ ...source, audioFilters: { ...source.audioFilters!, gainDb: 8.5 } }),
      patched: 8.5,
    },
    {
      label: 'defaults legacy sources to center and preserves left/right balance',
      build: projectWithDisplaySource,
      strip: (source) => { delete source.balance; },
      read: (source) => source.balance,
      defaultValue: 0,
      patch: (source) => ({ ...source, balance: -0.65 }),
      patched: -0.65,
    },
    {
      label: 'defaults legacy sources to unlocked and round-trips a locked source',
      build: projectWithDisplaySource,
      strip: (source) => { delete source.locked; },
      read: (source) => source.locked,
      defaultValue: false,
      patch: (source) => ({ ...source, locked: true }),
      patched: true,
    },
    {
      label: 'defaults legacy transforms to zero rotation and round-trips configured rotation',
      build: projectWithDisplaySource,
      strip: (source) => { delete source.transform.rotation; },
      read: (source) => source.transform.rotation,
      defaultValue: 0,
      patch: (source) => ({ ...source, transform: { ...source.transform, rotation: -37.5 } }),
      patched: -37.5,
    },
    {
      label: 'applies safe text style defaults to legacy sources and round-trips customized styles',
      build: projectWithTextSource,
      strip: (source) => { delete source.textStyle; },
      read: (source) => source.textStyle,
      defaultValue: createDefaultTextStyle(),
      patch: (source) => ({ ...source, textStyle: customTextStyle }),
      patched: customTextStyle,
    },
  ];

  it.each(legacyDefaults)('$label', async ({ build, strip, read, defaultValue, patch, patched }) => {
    const project = build();
    const legacySource = firstSource(project);
    strip(legacySource);
    const { store, workspace } = await openSeeded(project);
    expect(read(firstSource(workspace.project))).toEqual(defaultValue);
    const restored = await saveSourcePatch(store, workspace, legacySource.id, patch);
    expect(read(firstSource(restored.project))).toEqual(patched);
  });
});

describe('LumaStream text source persistence', () => {
  it.each([
    ['font size', (style: Record<string, unknown>) => { style.fontSize = 513; }],
    ['font family', (style: Record<string, unknown>) => { style.fontFamily = ''; }],
    ['alignment', (style: Record<string, unknown>) => { style.horizontalAlignment = 'justify'; }],
    ['outline color', (style: Record<string, unknown>) => { (style.outline as Record<string, unknown>).color = 'red'; }],
    ['shadow offset', (style: Record<string, unknown>) => { (style.shadow as Record<string, unknown>).offsetX = 129; }],
    ['background opacity', (style: Record<string, unknown>) => { (style.background as Record<string, unknown>).opacity = 1.1; }],
  ])('rejects invalid text %s', async (_name, mutate) => {
    const project = projectWithTextSource();
    const { textStyle } = firstSource(project, 'text');
    if (!textStyle) throw new Error('Text source settings were not created.');
    mutate(textStyle as unknown as Record<string, unknown>);
    await expectRejected(project, 'Project contains invalid text settings.');
  });
});

describe('LumaStream desktop audio persistence', () => {
  it('round-trips the desktop loopback source and its selected display', async () => {
    const { workspace } = await openSeeded(projectWithDesktopAudioSource());
    const source = sourceById(workspace.project, 'desktop-audio-source');
    expect(source.kind).toBe('desktop-audio');
    expect(source.captureId).toBe('screen:1');
    expect(source.audioTracks).toEqual([1]);
  });

  it('round-trips explicit capture audio settings and preserves legacy sources without them', async () => {
    const project = projectWithDisplaySource();
    firstSource(project, 'display').captureAudioEnabled = false;
    addSource(project, cameraSource({ captureAudioEnabled: true, audioDeviceId: 'explicit-audio-input' }));
    addSource(project, cameraSource({ id: 'legacy-camera-source', name: 'Legacy Camera' }));

    const { workspace } = await openSeeded(project);
    expect(sourceById(workspace.project, 'display-source').captureAudioEnabled).toBe(false);
    expect(sourceById(workspace.project, 'camera-source')).toMatchObject({ captureAudioEnabled: true, audioDeviceId: 'explicit-audio-input' });
    expect(sourceById(workspace.project, 'display-source')).not.toHaveProperty('audioDeviceId');
    expect(sourceById(workspace.project, 'legacy-camera-source')).not.toHaveProperty('captureAudioEnabled');
  });
});

describe('LumaStream durable desktop capture settings persistence', () => {
  it('loads legacy capture IDs and round-trips durable targets with application audio settings', async () => {
    const { store, workspace: legacy } = await openSeeded(projectWithDisplaySource());
    const legacySource = sourceById(legacy.project, 'display-source');
    expect(legacySource.captureId).toBe('screen:1');
    expect(legacySource).not.toHaveProperty('captureTarget');
    expect(legacySource).not.toHaveProperty('captureBindingId');
    expect(legacySource).not.toHaveProperty('captureAudioMode');

    const restored = await saveSourcePatch(store, legacy, 'display-source', (source) => ({
      ...source,
      captureTarget: { kind: 'screen', name: 'Office Display', displayId: 'display-12' },
      captureAudioEnabled: false,
      captureAudioMode: 'application',
      captureAudioApplicationPath: 'C:\\Program Files\\Audio Capture\\capture.exe',
    }));
    expect(sourceById(restored.project, 'display-source')).toMatchObject({
      captureId: 'screen:1',
      captureTarget: { kind: 'screen', name: 'Office Display', displayId: 'display-12' },
      captureAudioEnabled: false,
      captureAudioMode: 'application',
      captureAudioApplicationPath: 'C:\\Program Files\\Audio Capture\\capture.exe',
    });
  });

  it.each([
    {
      label: 'source and target kinds do not match', sourceKind: 'display',
      patch: { captureTarget: { kind: 'window', name: 'Music Player', appIconHash: 'a'.repeat(64) } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'capture target has an unsupported kind', sourceKind: 'display',
      patch: { captureTarget: { kind: 'camera', name: 'Camera' } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'capture target has the wrong value type', sourceKind: 'display',
      patch: { captureTarget: 'screen:1' },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'capture target name is empty', sourceKind: 'display',
      patch: { captureTarget: { kind: 'screen', name: '' } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'capture target name is too long', sourceKind: 'display',
      patch: { captureTarget: { kind: 'screen', name: 'x'.repeat(513) } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'display ID is too long', sourceKind: 'display',
      patch: { captureTarget: { kind: 'screen', name: 'Display', displayId: 'x'.repeat(257) } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'display ID has the wrong value type', sourceKind: 'display',
      patch: { captureTarget: { kind: 'screen', name: 'Display', displayId: 12 } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'window icon hash is malformed', sourceKind: 'window',
      patch: { captureTarget: { kind: 'window', name: 'Music Player', appIconHash: 'a'.repeat(63) } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'window target has a display ID', sourceKind: 'window',
      patch: { captureTarget: { kind: 'window', name: 'Music Player', displayId: 'display-12' } },
      error: 'Project contains an invalid saved capture target.',
    },
    {
      label: 'capture binding ID is malformed', sourceKind: 'window',
      patch: { captureBindingId: 'not-a-uuid' },
      error: 'Project contains an invalid capture binding.',
    },
    {
      label: 'capture binding ID is set on a camera', sourceKind: 'camera',
      patch: { captureBindingId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
      error: 'Project contains an invalid capture binding.',
    },
    {
      label: 'capture audio mode has the wrong value type', sourceKind: 'display',
      patch: { captureAudioMode: true },
      error: 'Project contains invalid desktop capture audio settings.',
    },
    {
      label: 'capture audio mode is set on a camera', sourceKind: 'camera',
      patch: { captureAudioMode: 'system' },
      error: 'Project contains invalid desktop capture audio settings.',
    },
    {
      label: 'application audio path is relative', sourceKind: 'display',
      patch: { captureAudioMode: 'application', captureAudioApplicationPath: 'capture.exe' },
      error: 'Project contains an invalid capture audio application.',
    },
    {
      label: 'application audio path is missing', sourceKind: 'display',
      patch: { captureAudioMode: 'application' },
      error: 'Project contains an incomplete capture audio application.',
    },
    {
      label: 'application audio path is set with system mode', sourceKind: 'display',
      patch: { captureAudioMode: 'system', captureAudioApplicationPath: 'C:\\capture.exe' },
      error: 'Project contains an invalid capture audio application.',
    },
    {
      label: 'application audio path is set on a camera', sourceKind: 'camera',
      patch: { captureAudioApplicationPath: 'C:\\capture.exe' },
      error: 'Project contains an invalid capture audio application.',
    },
  ] as const)('rejects invalid desktop capture metadata when $label', async ({ sourceKind, patch, error }) => {
    const project = sourceKind === 'window' ? projectWithWindowSource() : projectWithDisplaySource();
    if (sourceKind === 'camera') addSource(project, cameraSource());
    Object.assign(firstSource(project, sourceKind), patch);
    await expectRejected(project, error);
  });

  it.each(['display', 'window'] as const)('round-trips a valid %s capture binding UUID', async (sourceKind) => {
    const project = sourceKind === 'display' ? projectWithDisplaySource() : projectWithWindowSource();
    const source = firstSource(project, sourceKind);
    source.captureBindingId = sourceKind === 'display'
      ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      : 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const { store, workspace } = await openSeeded(project);
    expect(sourceById(workspace.project, source.id).captureBindingId).toBe(source.captureBindingId);
    await saveProject(store, workspace, workspace.project);
    expect(sourceById((await store.load()).project, source.id).captureBindingId).toBe(source.captureBindingId);
  });
});

describe('LumaStream application audio persistence', () => {
  it('round-trips the selected executable path without persisting a process ID', async () => {
    const { workspace } = await openSeeded(projectWithApplicationAudioSource());
    const source = sourceById(workspace.project, 'application-audio-source');
    expect(source.kind).toBe('application-audio');
    expect(source.applicationPath).toBe('C:\\Program Files\\Music Player\\player.exe');
    expect(source).not.toHaveProperty('pid');
  });
});

describe('LumaStream media playback persistence', () => {
  it('round-trips loop, restart-on-active, and end-frame behavior', async () => {
    const { workspace } = await openSeeded(projectWithMediaSource());
    const source = sourceById(workspace.project, 'media-source');
    expect(source.loop).toBe(false);
    expect(source.restartPlaybackWhenActive).toBe(false);
    expect(source.showNothingWhenPlaybackEnds).toBe(false);
  });

  it.each(playbackRestartKinds)('round-trips the Program reset option on %s sources', async (kind) => {
    const project = withSource(() => projectWithPlaybackRestartSource(kind), (source) => { source.restartPlaybackWhenActive = true; });
    const { workspace } = await openSeeded(project);
    expect(firstSource(workspace.project)).toMatchObject({ kind, restartPlaybackWhenActive: true });
  });

  it.each(playbackRestartKinds)('loads legacy %s sources without a Program reset option', async (kind) => {
    const { workspace } = await openSeeded(projectWithPlaybackRestartSource(kind));
    const source = firstSource(workspace.project);
    expect(source).not.toHaveProperty('restartPlaybackWhenActive');
    if (kind === 'slideshow' || kind === 'presentation') expect(source.slideIndex).toBe(0);
  });

  it('ignores a legacy loop field on image sources without rejecting the collection', async () => {
    const project = projectWithSource((base) => ({
      id: 'legacy-image-source',
      name: 'Still Image',
      kind: 'image',
      visible: true,
      muted: false,
      volume: 1,
      transform: { x: 0, y: 0, width: base.output.width, height: base.output.height },
      assetId: '00000000-0000-4000-8000-000000000002',
      assetExtension: 'png',
      mediaKind: 'image',
      loop: true,
    }));
    const { workspace } = await openSeeded(project);
    const source = sourceById(workspace.project, 'legacy-image-source');
    expect(source.kind).toBe('image');
    expect(source.loop).toBeUndefined();
  });
});

describe('LumaStream encoder family persistence', () => {
  it('defaults older collections to Media Foundation and round-trips selected families', async () => {
    const legacyProject = createDefaultProject();
    delete (legacyProject.output as Partial<typeof legacyProject.output>).streamVideoEncoder;
    delete (legacyProject.output as Partial<typeof legacyProject.output>).recordingVideoEncoder;

    const { store, workspace } = await openSeeded(legacyProject, { platform: 'win32' });
    expect(workspace.project.output.streamVideoEncoder).toBe('h264_mf');
    expect(workspace.project.output.recordingVideoEncoder).toBe('h264_mf');

    const project = {
      ...workspace.project,
      output: { ...workspace.project.output, streamVideoEncoder: 'h264_nvenc' as const, recordingVideoEncoder: 'h264_amf' as const },
    };
    await saveProject(store, workspace, project);
    const restored = await store.load();
    expect(restored.project.output.streamVideoEncoder).toBe('h264_nvenc');
    expect(restored.project.output.recordingVideoEncoder).toBe('h264_amf');
  });

  it.each([
    {
      label: 'a win32 collection on darwin',
      saved: 'win32' as const, host: 'darwin' as const,
      configure: (output: StreamProject['output']) => {
        output.streamVideoEncoder = 'h264_nvenc';
        output.streamRateControl = 'cbr';
        output.recordingVideoEncoder = 'h264_mf';
        output.recordingRateControl = 'cbr';
      },
      expected: { streamVideoEncoder: 'h264_videotoolbox', streamRateControl: 'cbr', recordingVideoEncoder: 'h264_videotoolbox' },
    },
    {
      label: 'a darwin collection on win32',
      saved: 'darwin' as const, host: 'win32' as const,
      configure: (output: StreamProject['output']) => {
        output.streamVideoEncoder = 'h264_videotoolbox';
        output.streamRateControl = 'cbr';
      },
      expected: { streamVideoEncoder: 'h264_mf' },
    },
    {
      label: 'a linux OpenH264 collection on darwin',
      saved: 'linux' as const, host: 'darwin' as const,
      configure: (output: StreamProject['output']) => {
        output.streamVideoEncoder = 'libopenh264';
        output.streamRateControl = 'cbr';
      },
      expected: { streamVideoEncoder: 'h264_videotoolbox', streamRateControl: 'cbr' },
    },
  ])('coerces encoder families from another platform to the host default for $label', async ({ saved, host, configure, expected }) => {
    const project = createDefaultProject(saved);
    configure(project.output);
    const { workspace } = await openSeeded(project, { platform: host });
    expect(workspace.project.output).toMatchObject(expected);
  });

  it('creates default collections with the host platform encoder', async () => {
    const { store } = await tmpStore({ platform: 'darwin' });
    const workspace = await store.load();
    expect(workspace.project.output.streamVideoEncoder).toBe('h264_videotoolbox');
    expect(workspace.project.output.recordingVideoEncoder).toBe('h264_videotoolbox');
  });
});

describe('LumaStream scene collection portability', () => {
  it('imports collections with unique names and the active output profile', async () => {
    const { store } = await tmpStore();
    const initial = await store.load();
    const modified = {
      ...initial.project,
      output: { ...initial.project.output, width: 2560 },
    };

    const imported = await store.importCollection('Portable Collection', modified);
    expect(imported.collections.at(-1)?.name).toBe('Portable Collection');
    expect(imported.project.output.width).toBe(initial.project.output.width);

    const duplicate = await store.importCollection('Portable Collection', modified);
    expect(duplicate.collections.at(-1)?.name).toBe('Portable Collection (2)');
    expect(duplicate.project.output.width).toBe(initial.project.output.width);
  });
});

describe('LumaStream scene switch hotkey persistence', () => {
  it('round-trips scene shortcuts with the collection', async () => {
    const { store } = await tmpStore();
    const workspace = await store.load();
    const sceneId = workspace.project.scenes[0]!.id;
    const project = { ...workspace.project, sceneSwitchHotkeys: { [sceneId]: 'Control+Shift+1' } };
    await saveProject(store, workspace, project);

    const restored = await store.load();
    expect(restored.project.sceneSwitchHotkeys).toEqual({ [sceneId]: 'Control+Shift+1' });
  });
});

describe('LumaStream source visibility hotkey persistence', () => {
  it('round-trips source bindings with the collection', async () => {
    const { store } = await tmpStore();
    const workspace = await store.load();
    const project = structuredClone(workspace.project);
    const source = addSource(project, firstSource(projectWithDisplaySource()));
    project.sourceVisibilityHotkeys = { [source.id]: 'Control+Shift+2' };
    await saveProject(store, workspace, project);

    const restored = await store.load();
    expect(restored.project.sourceVisibilityHotkeys).toEqual({ [source.id]: 'Control+Shift+2' });
  });
});

describe('LumaStream image slideshow persistence', () => {
  it('round-trips slideshow images and playback settings', async () => {
    const { store } = await tmpStore();
    const workspace = await store.load();
    const project = workspace.project;
    addSource(project, {
      id: 'slide-show', name: 'Welcome Slides', kind: 'slideshow', visible: true, muted: false, volume: 1,
      transform: { x: 0, y: 0, width: project.output.width, height: project.output.height },
      slideshowImages: [
        { assetId: 'f53a46ac-0bd4-4cab-8ab1-3d7c5a66f0af', assetExtension: 'png', name: 'Opening' },
        { assetId: '6d8a9018-b77e-4c50-a172-4bc615b65ec7', assetExtension: 'jpg', name: 'Closing' },
      ],
      slideshowIntervalSeconds: 12,
      slideshowLoop: false,
      slideIndex: 1,
      slideshowAutoAdvance: false,
      slideshowPlaybackId: 'f9f6a24a-f292-4e63-a16f-30b86d764fa8',
    });

    await saveProject(store, workspace, project);
    const slideshow = sourceById((await store.load()).project, 'slide-show');
    expect(slideshow.kind).toBe('slideshow');
    expect(slideshow.slideshowImages?.map((image) => image.name)).toEqual(['Opening', 'Closing']);
    expect(slideshow.slideshowIntervalSeconds).toBe(12);
    expect(slideshow.slideshowLoop).toBe(false);
    expect(slideshow.slideIndex).toBe(1);
    expect(slideshow.slideshowAutoAdvance).toBe(false);
    expect(slideshow.slideshowPlaybackId).toBe('f9f6a24a-f292-4e63-a16f-30b86d764fa8');
  });
});

describe('LumaStream presentation and manual slide persistence', () => {
  const images = [
    { assetId: 'f53a46ac-0bd4-4cab-8ab1-3d7c5a66f0af', assetExtension: 'png', name: 'Opening' },
    { assetId: '6d8a9018-b77e-4c50-a172-4bc615b65ec7', assetExtension: 'png', name: 'Closing' },
  ];

  const presentation = (): StreamSource => ({
    id: 'presentation', name: 'Sunday service', kind: 'presentation', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 1920, height: 1080 }, presentationSlides: images.map((image) => ({ ...image })), slideIndex: 1,
  });

  it('points a duplicated collection\'s playlists at the copied scenes', async () => {
    const { directory, store } = await tmpStore();
    const workspace = await store.load();
    const sceneId = workspace.project.scenes[0]!.id;
    const project = { ...workspace.project, playlists: [{ id: 'sunday', name: 'Sunday', sceneIds: [sceneId] }], activePlaylistId: 'sunday' };
    await saveProject(store, workspace, project);

    const duplicate = await store.create('Playlist copy', true);

    expect(duplicate.project.scenes[0]!.id).not.toBe(sceneId);
    expect(duplicate.project.playlists).toEqual([{ id: 'sunday', name: 'Sunday', sceneIds: [duplicate.project.scenes[0]!.id] }]);
    await expect(new ProjectStore(directory).load()).resolves.toMatchObject({ project: { activePlaylistId: 'sunday' } });
  });

  it('round-trips presentation pages and manual position through save and collection duplication', async () => {
    const { directory, store } = await tmpStore();
    const workspace = await store.load();
    addSource(workspace.project, presentation());
    await saveProject(store, workspace, workspace.project);

    const restored = await new ProjectStore(directory).load();
    expect(restored.project.scenes[0]!.sources[0]).toMatchObject(presentation());
    const duplicate = await store.create('Presentation copy', true);
    const duplicateSource = duplicate.project.scenes[0]!.sources[0]!;
    expect(duplicateSource.id).not.toBe('presentation');
    expect(duplicateSource).toMatchObject({ kind: 'presentation', presentationSlides: images, slideIndex: 1 });
    duplicateSource.presentationSlides![0]!.name = 'Changed copy';
    await saveProject(store, duplicate, duplicate.project);
    const original = await store.activate(workspace.activeCollectionId);
    expect(original.project.scenes[0]!.sources[0]!.presentationSlides).toEqual(images);
  });

  it.each([
    { label: 'missing presentation pages', patch: { presentationSlides: undefined, slideIndex: undefined }, error: /incomplete or invalid source/ },
    { label: 'empty presentation', patch: { presentationSlides: [] }, error: /invalid slide images/ },
    { label: 'more than 100 pages', patch: { presentationSlides: Array.from({ length: 101 }, () => images[0]) }, error: /invalid slide images/ },
    { label: 'invalid page asset ID', patch: { presentationSlides: [{ ...images[0], assetId: '../outside' }] }, error: /invalid slide images/ },
    { label: 'unsupported page asset extension', patch: { presentationSlides: [{ ...images[0], assetExtension: 'exe' }] }, error: /invalid slide images/ },
    { label: 'empty page label', patch: { presentationSlides: [{ ...images[0], name: '' }] }, error: /invalid slide images/ },
    { label: 'negative slide index', patch: { slideIndex: -1 }, error: /invalid slide position/ },
    { label: 'slide index past the end', patch: { slideIndex: 2 }, error: /invalid slide position/ },
    { label: 'fractional slide index', patch: { slideIndex: 0.5 }, error: /invalid slide position/ },
    { label: 'non-numeric slide index', patch: { slideIndex: '1' }, error: /invalid slide position/ },
    { label: 'presentation pages on another source kind', patch: { kind: 'color' }, error: /invalid presentation settings/ },
    { label: 'automatic advance on a presentation', patch: { slideshowAutoAdvance: true }, error: /invalid slideshow playback settings/ },
    { label: 'slideshow token on a presentation', patch: { slideshowPlaybackId: 'f9f6a24a-f292-4e63-a16f-30b86d764fa8' }, error: /invalid slideshow playback settings/ },
  ])('rejects $label', async ({ patch, error }) => {
    await expectRejected(buildProject((project) => { addSource(project, Object.assign(presentation(), patch)); }), error);
  });

  it.each([
    { slideshowAutoAdvance: 'manual' },
    { slideshowPlaybackId: 'not-a-uuid' },
  ])('rejects malformed slideshow playback settings %#', async (patch) => {
    const source = presentation();
    source.kind = 'slideshow';
    source.slideshowImages = source.presentationSlides;
    delete source.presentationSlides;
    await expectRejected(buildProject((project) => { addSource(project, Object.assign(source, patch)); }), 'invalid slideshow playback settings');
  });

  it('accepts exactly 100 presentation pages and the last valid page index', async () => {
    const project = buildProject((base) => {
      addSource(base, { ...presentation(), presentationSlides: Array.from({ length: 100 }, () => ({ ...images[0]! })), slideIndex: 99 });
    });
    const { workspace } = await openSeeded(project);
    expect(workspace.project.scenes[0]!.sources[0]!.presentationSlides).toHaveLength(100);
    expect(workspace.project.scenes[0]!.sources[0]!.slideIndex).toBe(99);
  });
});

describe('LumaStream multitrack audio persistence', () => {
  it('migrates older projects to track 1 and round-trips source and output track choices', async () => {
    const legacy = projectWithMicrophoneSource();
    const source = firstSource(legacy);
    delete source.audioTracks;
    delete (legacy.output as Partial<typeof legacy.output>).streamAudioTrack;
    delete (legacy.output as Partial<typeof legacy.output>).recordingAudioTracks;

    const { store, workspace } = await openSeeded(legacy);
    expect(firstSource(workspace.project).audioTracks).toEqual([1]);
    expect(workspace.project.output.streamAudioTrack).toBe(1);
    expect(workspace.project.output.recordingAudioTracks).toEqual([1]);

    const updated = {
      ...mapSources(workspace.project, (item) => item.id === source.id ? { ...item, audioTracks: [2, 6] as AudioTrack[] } : item),
      output: { ...workspace.project.output, streamAudioTrack: 4, recordingAudioTracks: [2, 4, 6] as AudioTrack[] },
    };
    await saveProject(store, workspace, updated as StreamProject);
    const restored = await store.load();
    expect(restored.project.output.streamAudioTrack).toBe(4);
    expect(restored.project.output.recordingAudioTracks).toEqual([2, 4, 6]);
    expect(firstSource(restored.project).audioTracks).toEqual([2, 6]);
  });
});

describe('LumaStream video canvas persistence', () => {
  it('round-trips custom dimensions and fractional frame rates', async () => {
    const project = buildProject((base) => {
      base.output.width = 1600;
      base.output.height = 900;
      base.output.frameRate = 59.94;
    });

    const restored = (await openSeeded(project)).workspace.project.output;
    expect(restored.width).toBe(1600);
    expect(restored.height).toBe(900);
    expect(restored.frameRate).toBe(59.94);
  });

  it('keeps the scene canvas separate from scaled output dimensions', async () => {
    const project = buildProject((base) => {
      base.output.baseWidth = 2560;
      base.output.baseHeight = 1440;
      base.output.width = 1280;
      base.output.height = 720;
    });

    const restored = (await openSeeded(project)).workspace.project.output;
    expect(restored).toMatchObject({ baseWidth: 2560, baseHeight: 1440, width: 1280, height: 720 });
  });

  it('uses the old output dimensions as the canvas for projects without base dimensions', async () => {
    const project = buildProject((base) => {
      base.output.width = 1600;
      base.output.height = 900;
      delete (base.output as Partial<typeof base.output>).baseWidth;
      delete (base.output as Partial<typeof base.output>).baseHeight;
    });

    const restored = (await openSeeded(project)).workspace.project.output;
    expect(restored).toMatchObject({ baseWidth: 1600, baseHeight: 900, width: 1600, height: 900 });
  });
});

describe('LumaStream source group persistence', () => {
  it('round-trips group children and regenerates every source ID when a collection is duplicated', async () => {
    const { store } = await tmpStore();
    const initial = await store.load();
    const project = structuredClone(initial.project);
    addSource(project, {
      id: 'group-root', name: 'Overlay', kind: 'group', visible: true, muted: false, volume: 1,
      transform: { x: 100, y: 100, width: 800, height: 500 },
      children: [{
        id: 'group-child', name: 'Title', kind: 'text', visible: true, muted: false, volume: 1,
        transform: { x: 100, y: 100, width: 800, height: 500 }, text: 'Title', color: '#ffffff',
      }],
    });

    const imported = await store.importCollection('Grouped Collection', project);
    const group = imported.project.scenes[0]?.sources.find((source) => source.kind === 'group');
    expect(group?.children?.[0]?.name).toBe('Title');

    const duplicate = await store.create('Grouped Copy', true);
    const duplicateGroup = duplicate.project.scenes[0]?.sources.find((source) => source.kind === 'group');
    expect(duplicateGroup?.id).not.toBe(group?.id);
    expect(duplicateGroup?.children?.[0]?.id).not.toBe(group?.children?.[0]?.id);
  });

  it('accepts nested groups, including at the maximum nesting depth', async () => {
    const nested = buildProject((project) => {
      addSource(project, groupSource('group-root', 'Group', [groupSource('group-child', 'Nested', [groupLeaf])]));
    });
    const { workspace: nestedWorkspace } = await openSeeded(nested);
    expect(nestedWorkspace.project.scenes[0]?.sources[0]?.children?.[0]?.children?.[0]?.id).toBe('group-leaf');

    const maxDepth = buildProject((project) => { addSource(project, nestedGroups(MAX_SOURCE_GROUP_DEPTH, 'max-group', 'Max Group')); });
    const { workspace: maxDepthWorkspace } = await openSeeded(maxDepth);
    expect(maxDepthWorkspace.project.scenes[0]?.sources[0]?.id).toBe(`max-group-${MAX_SOURCE_GROUP_DEPTH - 1}`);
  });
});

describe('LumaStream Scene source persistence', () => {
  it('round-trips Scene source references and remaps scene, source, and hotkey IDs when duplicating a collection', async () => {
    const { store } = await tmpStore();
    const initial = await store.load();
    const project = structuredClone(initial.project);
    const owner = project.scenes[0]!;
    const target = { id: 'reusable-scene', name: 'Reusable', sources: [] };
    owner.sources.push({ ...sceneSource('scene-reference', 'Reusable', target.id), transform: { x: 120, y: 90, width: 960, height: 540 } });
    project.scenes.push(target);
    project.sceneSwitchHotkeys = { [owner.id]: 'Control+1', [target.id]: 'Control+2' };
    project.sourceVisibilityHotkeys = { 'scene-reference': 'Control+Shift+1' };

    const imported = await store.importCollection('Reusable Scenes', project);
    expect(imported.project.scenes[0]?.sources.find((source) => source.id === 'scene-reference')?.referencedSceneId).toBe(target.id);

    const duplicate = await store.create('Reusable Scenes Copy', true);
    const duplicateOwner = duplicate.project.scenes.find((scene) => scene.name === owner.name)!;
    const duplicateTarget = duplicate.project.scenes.find((scene) => scene.name === target.name)!;
    const duplicateReference = duplicateOwner.sources.find((source) => source.kind === 'scene');
    expect(duplicateReference?.id).not.toBe('scene-reference');
    expect(duplicateReference?.referencedSceneId).toBe(duplicateTarget.id);
    expect(duplicate.project.sceneSwitchHotkeys).toEqual({ [duplicateOwner.id]: 'Control+1', [duplicateTarget.id]: 'Control+2' });
    expect(duplicate.project.sourceVisibilityHotkeys).toEqual({ [duplicateReference!.id]: 'Control+Shift+1' });
  });
});

describe('LumaStream camera capture settings persistence', () => {
  it('round-trips selected camera resolution and frame rate', async () => {
    const { store } = await tmpStore();
    const workspace = await store.load();
    const project = structuredClone(workspace.project);
    addSource(project, cameraSource({
      name: 'USB Camera', transform: { x: 0, y: 0, width: 640, height: 360 }, deviceId: 'camera-device',
      cameraResolution: '1920x1080', cameraFrameRate: 60,
    }));
    await saveProject(store, workspace, project);

    const camera = sourceById((await store.load()).project, 'camera-source');
    expect(camera).toMatchObject({ deviceId: 'camera-device', cameraResolution: '1920x1080', cameraFrameRate: 60 });
  });
});

describe('LumaStream output profile persistence', () => {
  const configureOutput = (project: StreamProject): StreamProject => ({
    ...project,
    output: { ...project.output, baseWidth: 2560, baseHeight: 1440, width: 1280, height: 720 },
    hotkeys: { ...project.hotkeys, toggleRecording: 'Control+Alt+R' },
  });

  it('seeds Profile 1 from a legacy project without losing output settings or hotkeys', async () => {
    const legacy = createDefaultProject();
    legacy.output.width = 2560;
    legacy.output.height = 1440;
    legacy.hotkeys.toggleRecording = 'Control+Alt+R';

    const { workspace } = await openSeeded(legacy);
    expect(workspace.profiles).toEqual([{ id: workspace.activeProfileId, name: 'Profile 1' }]);
    expect(workspace.project.output.width).toBe(2560);
    expect(workspace.project.hotkeys.toggleRecording).toBe('Control+Alt+R');
  });

  it('shares active profile output settings across scene collections', async () => {
    const { store } = await tmpStore();
    const original = await store.load();
    await saveProject(store, original, configureOutput(original.project));

    const secondCollection = await store.create('Second Show', false);
    expect(secondCollection.activeProfileId).toBe(original.activeProfileId);
    expect(secondCollection.project.output).toMatchObject({ baseWidth: 2560, baseHeight: 1440, width: 1280, height: 720 });
    expect(secondCollection.project.hotkeys.toggleRecording).toBe('Control+Alt+R');

    const alternateProfile = await store.createProfile('Vertical Stream', false);
    expect(alternateProfile.project.output).toMatchObject({ baseWidth: 1920, baseHeight: 1080, width: 1920, height: 1080 });
    const restored = await store.activateProfile(original.activeProfileId);
    expect(restored.project.output).toMatchObject({ baseWidth: 2560, baseHeight: 1440, width: 1280, height: 720 });
    expect(restored.project.hotkeys.toggleRecording).toBe('Control+Alt+R');
  });

  it('duplicates, renames, activates, and deletes profiles while preserving the final profile', async () => {
    const { store } = await tmpStore();
    const original = await store.load();
    const duplicate = await store.createProfile('Backup Setup', true);
    expect(duplicate.profiles).toHaveLength(2);
    expect(duplicate.project.output).toEqual(original.project.output);

    const duplicateId = duplicate.activeProfileId;
    const renamed = await store.renameProfile(duplicateId, 'Backup Setup 2');
    expect(renamed.find((profile) => profile.id === duplicateId)?.name).toBe('Backup Setup 2');
    await expect(store.createProfile('profile 1', false)).rejects.toThrow('A profile with that name already exists.');

    const afterDelete = await store.deleteProfile(duplicateId);
    expect(afterDelete.profiles).toEqual(original.profiles);
    await expect(store.deleteProfile(original.activeProfileId)).rejects.toThrow('The final profile cannot be deleted.');
  });

  it('rejects saves queued against a profile after another profile becomes active', async () => {
    const { store } = await tmpStore();
    const original = await store.load();
    const changed = await store.createProfile('New Output', false);
    await expect(saveProject(store, original, original.project))
      .rejects.toThrow('The active profile changed before these settings could be saved.');
    expect(changed.activeProfileId).not.toBe(original.activeProfileId);
  });

  it('exports and imports validated profiles with a unique name when one already exists', async () => {
    const { store } = await tmpStore();
    const original = await store.load();
    await saveProject(store, original, configureOutput(original.project));
    const exported = await store.exportProfile(original.activeProfileId);
    expect(exported.format).toBe('lumastream-profile');

    const imported = await store.importProfile({ ...exported, name: 'Portable Setup' });
    expect(imported.project.output).toMatchObject({ baseWidth: 2560, baseHeight: 1440, width: 1280, height: 720 });
    expect(imported.project.hotkeys.toggleRecording).toBe('Control+Alt+R');
    const renamedDuplicate = await store.importProfile({ ...exported, name: 'Portable Setup' });
    expect(renamedDuplicate.profiles.find((profile) => profile.id === renamedDuplicate.activeProfileId)?.name).toBe('Portable Setup (2)');

    await expect(store.importProfile({ ...exported, format: 'obs-profile' }))
      .rejects.toThrow('This file is not a supported profile.');
    await expect(store.importProfile({ ...exported, output: { ...exported.output, width: 128 } }))
      .rejects.toThrow('Project contains invalid video settings.');
  });
});

describe('LumaStream shutdown persistence drain', () => {
  it('waits for accepted revisions and loads after queued writes in a temporary profile', async () => {
    const { directory, store } = await tmpStore();
    const original = await store.load();
    const first = { ...original.project, studioMode: true };
    const latest = { ...first, scenes: first.scenes.map((scene) => ({ ...scene, name: 'Newest revision' })) };
    const writes = [saveProject(store, original, first), saveProject(store, original, latest)];
    const loaded = store.load();
    await store.flush();
    await Promise.all(writes);
    expect((await loaded).project.scenes[0]?.name).toBe('Newest revision');
    expect((await new ProjectStore(directory).load()).project).toMatchObject({ studioMode: true, scenes: [{ name: 'Newest revision' }] });
  });
});
