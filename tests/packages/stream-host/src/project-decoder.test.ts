// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createDefaultProject, type StreamProject } from '@lumacast/stream-model';
import { decodeProject } from '../../../../packages/stream-host/src/project-decoder';

function projectWithTwoScenes(): StreamProject {
  const project = createDefaultProject('win32');
  project.scenes.push({ id: 'scene-b', name: 'Scene B', sources: [] });
  return project;
}

function roundTrip(project: unknown) {
  return decodeProject(JSON.parse(JSON.stringify(project)), 'win32');
}

describe('decodeProject playlists', () => {
  it('leaves a project without playlists unchanged', () => {
    const decoded = roundTrip(projectWithTwoScenes());
    expect('playlists' in decoded).toBe(false);
    expect('activePlaylistId' in decoded).toBe(false);
  });

  it('decodes and returns playlists with the active one', () => {
    const project = projectWithTwoScenes();
    const [first, second] = project.scenes.map((scene) => scene.id) as [string, string];
    const decoded = roundTrip({
      ...project,
      playlists: [{ id: 'p1', name: 'Show', sceneIds: [second, first] }, { id: 'p2', name: 'Empty', sceneIds: [] }],
      activePlaylistId: 'p2',
    });
    expect(decoded.playlists).toEqual([{ id: 'p1', name: 'Show', sceneIds: [second, first] }, { id: 'p2', name: 'Empty', sceneIds: [] }]);
    expect(decoded.activePlaylistId).toBe('p2');
    expect(decoded.version).toBe(1);
  });

  it('keeps a valid playlist icon through save and load', () => {
    const project = projectWithTwoScenes();
    const decoded = roundTrip({ ...project, playlists: [{ id: 'p1', name: 'Show', icon: 'church', sceneIds: [] }], activePlaylistId: 'p1' });
    expect(decoded.playlists).toEqual([{ id: 'p1', name: 'Show', icon: 'church', sceneIds: [] }]);
  });

  it.each([
    ['a number', 7],
    ['an empty string', ''],
    ['an over-long string', 'x'.repeat(65)],
    ['null', null],
    ['an object', { name: 'church' }],
  ])('drops a playlist icon that is %s without failing the file', (_label, icon) => {
    const project = projectWithTwoScenes();
    const decoded = roundTrip({ ...project, playlists: [{ id: 'p1', name: 'Show', icon, sceneIds: [] }], activePlaylistId: 'p1' });
    expect(decoded.playlists).toEqual([{ id: 'p1', name: 'Show', sceneIds: [] }]);
  });

  it.each([
    ['playlists that are not a list', { playlists: 'x', activePlaylistId: 'p1' }],
    ['an empty list of playlists', { playlists: [], activePlaylistId: 'p1' }],
    ['playlists without an active id', { playlists: [{ id: 'p1', name: 'A', sceneIds: [] }] }],
    ['an active id without playlists', { activePlaylistId: 'p1' }],
    ['an active id that does not exist', { playlists: [{ id: 'p1', name: 'A', sceneIds: [] }], activePlaylistId: 'p9' }],
    ['a duplicate playlist id', { playlists: [{ id: 'p1', name: 'A', sceneIds: [] }, { id: 'p1', name: 'B', sceneIds: [] }], activePlaylistId: 'p1' }],
    ['a playlist that is not an object', { playlists: ['p1'], activePlaylistId: 'p1' }],
    ['a playlist without a name', { playlists: [{ id: 'p1', sceneIds: [] }], activePlaylistId: 'p1' }],
    ['a name that is too long', { playlists: [{ id: 'p1', name: 'x'.repeat(81), sceneIds: [] }], activePlaylistId: 'p1' }],
    ['a scene id that is not in the project', { playlists: [{ id: 'p1', name: 'A', sceneIds: ['missing'] }], activePlaylistId: 'p1' }],
    ['a scene listed twice', { playlists: [{ id: 'p1', name: 'A', sceneIds: ['scene-b', 'scene-b'] }], activePlaylistId: 'p1' }],
    ['scene ids that are not strings', { playlists: [{ id: 'p1', name: 'A', sceneIds: [1] }], activePlaylistId: 'p1' }],
  ])('rejects %s', (_label, fields) => {
    expect(() => roundTrip({ ...projectWithTwoScenes(), ...fields })).toThrow(/playlist/i);
  });
});
