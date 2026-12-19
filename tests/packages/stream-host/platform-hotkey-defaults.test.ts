import { expect, it } from 'vitest';
import { createDefaultProject, DEFAULT_STREAM_GLOBAL_HOTKEYS, defaultStreamGlobalHotkeysForPlatform } from '../../../packages/stream-model/src';
import { decodeProject } from '../../../packages/stream-host/src/project-decoder';

it('uses safe Linux defaults for new and legacy default projects', () => {
  const safe = defaultStreamGlobalHotkeysForPlatform('linux');
  expect(safe).toEqual({
    toggleStreaming: 'Control+Shift+F9', toggleRecording: 'Control+Shift+F10',
    toggleReplayBuffer: 'Control+Shift+F11', saveReplay: 'Control+Shift+F12',
  });
  expect(createDefaultProject('linux').hotkeys).toEqual(safe);
  const project = createDefaultProject('linux');
  expect(decodeProject({ ...project, hotkeys: DEFAULT_STREAM_GLOBAL_HOTKEYS }, 'linux').hotkeys).toEqual(safe);
  expect(decodeProject({ ...project, hotkeys: undefined }, 'linux').hotkeys).toEqual(safe);
  expect(createDefaultProject('darwin').hotkeys).toEqual(DEFAULT_STREAM_GLOBAL_HOTKEYS);
});

it('keeps Windows defaults off F12 for new projects and existing unmodified profiles', () => {
  const expected = { ...DEFAULT_STREAM_GLOBAL_HOTKEYS, saveReplay: 'Control+Alt+Shift+F11' };
  const project = createDefaultProject('win32');
  expect(project.hotkeys).toEqual(expected);
  expect(decodeProject({ ...project, hotkeys: DEFAULT_STREAM_GLOBAL_HOTKEYS }, 'win32').hotkeys).toEqual(expected);
});

it('preserves explicit mixed bindings for registration to validate', () => {
  const project = createDefaultProject('linux');
  const requested = { ...DEFAULT_STREAM_GLOBAL_HOTKEYS, toggleRecording: 'Control+Shift+F10' };
  expect(decodeProject({ ...project, hotkeys: requested }, 'linux').hotkeys).toEqual(requested);
});
