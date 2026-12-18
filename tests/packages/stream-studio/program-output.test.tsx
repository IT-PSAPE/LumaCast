// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultProject, type StreamAPI, type StreamProject, type StreamSource } from '@lumacast/stream-model';
import { useProgram } from '../../../packages/stream-studio/src/features/scenes/use-program';
import { useRecording } from '../../../packages/stream-studio/src/features/recording/use-recording';
import { useReplayBuffer } from '../../../packages/stream-studio/src/features/replay-buffer/use-replay-buffer';
import { buildStreamOutputSettings } from '../../../packages/stream-studio/src/features/streaming/output-status';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function projectWithSource(): StreamProject {
  const project = createDefaultProject('darwin');
  const source: StreamSource = { id: 'color', name: 'Color', kind: 'color', visible: true, muted: false, volume: 1,
    transform: { x: 0, y: 0, width: 100, height: 100 }, color: '#000000' };
  return { ...project, scenes: [{ ...project.scenes[0]!, sources: [source] }] };
}

it('uses current encoding settings for recording and streaming while keeping the Program scene frozen', async () => {
  const project = projectWithSource();
  const openRecording = vi.fn().mockRejectedValue(new Error('Recording unavailable'));
  const api = { openRecording, loadRecordingPreferences: vi.fn().mockResolvedValue({ directory: '', filenameFormat: 'test' }),
    listRecoveryFiles: vi.fn().mockResolvedValue([]) } as unknown as StreamAPI;
  const canvas = { current: {} as HTMLCanvasElement };
  const { result, rerender } = renderHook(({ draft }: { draft: StreamProject }) => {
    const program = useProgram({ project: draft, workspaceKey: 'workspace' });
    const recording = useRecording({ api, project: program.programProject, programCanvasRef: canvas,
      ensureMixer: () => { throw new Error('Unexpected mixer access'); }, setActionError: vi.fn(), working: false, setWorking: vi.fn() });
    return { program, recording };
  }, { initialProps: { draft: project } });
  const initialScenes = result.current.program.programSnapshot!.scenes;
  const draft: StreamProject = { ...project,
    output: { ...project.output, recordingContainer: 'mkv', recordingVideoBitrateKbps: 12000,
      recordingAudioTracks: [2, 3], streamVideoBitrateKbps: 9000, streamAudioTrack: 3 },
    scenes: [{ ...project.scenes[0]!, sources: [{ ...project.scenes[0]!.sources[0]!, color: '#ffffff' }] }] };
  rerender({ draft });
  const program = result.current.program;
  expect(program.programSnapshot!.scenes).toBe(initialScenes);
  expect(program.programScene!.sources[0]!.color).toBe('#000000');
  expect(buildStreamOutputSettings(program.programProject!.output).videoBitrateKbps).toBe(9000);
  expect(program.programProject!.output.streamAudioTrack).toBe(3);
  expect(program.canTransition(project.liveSceneId)).toBe(true);
  await act(async () => { await result.current.recording.startRecording(); });
  expect(openRecording).toHaveBeenCalledWith(expect.objectContaining({ container: 'mkv', videoBitrateKbps: 12000, audioTracks: [2, 3] }));
});

it('keeps video settings committed until Transition and does not require Transition for encoding alone', () => {
  const project = projectWithSource();
  const { result, rerender } = renderHook(({ draft }: { draft: StreamProject }) => useProgram({ project: draft, workspaceKey: 'workspace' }),
    { initialProps: { draft: project } });
  const encoded: StreamProject = { ...project, output: { ...project.output, recordingContainer: 'mp4', streamVideoBitrateKbps: 8000 } };
  rerender({ draft: encoded });
  expect(result.current.canTransition(project.liveSceneId)).toBe(false);
  const resized: StreamProject = { ...encoded, output: { ...encoded.output, baseWidth: 1280, baseHeight: 720,
    width: 1280, height: 720, frameRate: 60 } };
  rerender({ draft: resized });
  expect(result.current.programProject!.output).toMatchObject({ baseWidth: 1920, baseHeight: 1080,
    width: 1920, height: 1080, frameRate: 30, recordingContainer: 'mp4', streamVideoBitrateKbps: 8000 });
  expect(result.current.canTransition(project.liveSceneId)).toBe(true);
  act(() => { expect(result.current.commitProgram(project.liveSceneId)).toBe(true); });
  expect(result.current.programProject!.output).toMatchObject(resized.output);
  expect(result.current.outgoingProject!.output).toMatchObject({ width: 1920, height: 1080, frameRate: 30 });
});

it('follows draft video settings immediately outside Studio Mode', () => {
  const project = { ...projectWithSource(), studioMode: false };
  const { result, rerender } = renderHook(({ draft }: { draft: StreamProject }) => useProgram({ project: draft, workspaceKey: 'workspace' }),
    { initialProps: { draft: project } });
  const draft = { ...project, output: { ...project.output, width: 1280, height: 720, frameRate: 60 } };
  rerender({ draft });
  expect(result.current.programProject!.output).toMatchObject(draft.output);
});

it('captures replay video at the configured recording bitrate', async () => {
  const options = vi.fn();
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    state = 'inactive';
    constructor(_stream: unknown, settings: unknown) { options(settings); }
    addEventListener() {}
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  }
  class FakeMediaStream {
    getVideoTracks() { return []; }
    getTracks() { return []; }
  }
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  vi.stubGlobal('MediaStream', FakeMediaStream);
  const canvas = { current: { captureStream: () => new FakeMediaStream() } as unknown as HTMLCanvasElement };
  const project = projectWithSource();
  const { result, rerender } = renderHook(({ draft }: { draft: StreamProject }) => {
    const program = useProgram({ project: draft, workspaceKey: 'workspace' });
    return useReplayBuffer({ api: {} as StreamAPI, project: program.programProject, programCanvasRef: canvas,
      ensureMixer: () => ({ resume: async () => undefined }) as never, setActionError: vi.fn(), working: false, setWorking: vi.fn() });
  }, { initialProps: { draft: project } });
  rerender({ draft: { ...project, output: { ...project.output, recordingVideoBitrateKbps: 12000, recordingAudioTracks: [] } } });
  await act(async () => { await result.current.startReplayBuffer(); });
  expect(options).toHaveBeenCalledWith(expect.objectContaining({ videoBitsPerSecond: 12_000_000 }));
});
