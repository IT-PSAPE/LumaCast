import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { OperatorAnnouncer, describeOperatorChange, type OperatorSnapshot } from '../../../../apps/stream/renderer/chrome/operator-announcer';
import { createDefaultProject, type StreamProject } from '../../../../apps/stream/shared/desktop-api';
import { createSource } from '../../../../apps/stream/renderer/shared/source-factory';

afterEach(cleanup);

const snap = (overrides: Partial<OperatorSnapshot> = {}): OperatorSnapshot => ({
  activeSceneId: 'a', liveSceneId: 'a', studioMode: false,
  scenes: [{ id: 'a', name: 'Intro', sources: [{ id: 's1', name: 'Camera' }] }, { id: 'b', name: 'Main', sources: [] }],
  ...overrides,
});

describe('describeOperatorChange', () => {
  it('is silent on first render and when nothing relevant changed', () => {
    expect(describeOperatorChange(null, snap())).toBe('');
    expect(describeOperatorChange(snap(), snap())).toBe('');
  });
  it('announces a Program scene switch and, in Studio Mode, the Preview scene', () => {
    expect(describeOperatorChange(snap(), snap({ activeSceneId: 'b', liveSceneId: 'b' }))).toBe('Program is now Main');
    expect(describeOperatorChange(snap({ studioMode: true }), snap({ studioMode: true, activeSceneId: 'b' }))).toBe('Preview is now Main');
  });
  it('announces sources added to and removed from the edited scene, summarising long lists', () => {
    const base = snap();
    const added = snap({ scenes: [{ id: 'a', name: 'Intro', sources: [{ id: 's1', name: 'Camera' }, { id: 's2', name: 'Logo' }] }, base.scenes[1]!] });
    expect(describeOperatorChange(base, added)).toBe('Added Logo to Intro');
    expect(describeOperatorChange(added, base)).toBe('Removed Logo from Intro');
    const many = snap({ scenes: [{ id: 'a', name: 'Intro', sources: ['1', '2', '3', '4', '5'].map((id) => ({ id: `n${id}`, name: `Src ${id}` })) }, base.scenes[1]!] });
    expect(describeOperatorChange(snap({ scenes: [{ id: 'a', name: 'Intro', sources: [] }, base.scenes[1]!] }), many)).toBe('Added Src 1, Src 2, Src 3 and 2 more to Intro');
  });
  it('does not announce source differences caused by selecting another scene', () => {
    const switched = snap({ activeSceneId: 'b', scenes: [{ id: 'a', name: 'Intro', sources: [] }, { id: 'b', name: 'Main', sources: [] }] });
    expect(describeOperatorChange(snap(), switched)).toBe('');
  });
});

describe('OperatorAnnouncer shared channel', () => {
  it('speaks keyboard-driven announcements and repeats an identical message', async () => {
    const { act } = await import('@testing-library/react');
    const { announce } = await import('../../../../apps/stream/renderer/shared/announcer');
    render(<OperatorAnnouncer project={createDefaultProject('win32')} />);
    act(() => announce('Moved Logo: X 10, Y 20'));
    expect(screen.getByRole('status').textContent).toBe('Moved Logo: X 10, Y 20');
    act(() => announce('Moved Logo: X 10, Y 20'));
    expect(screen.getByRole('status').textContent).toContain('Moved Logo: X 10, Y 20');
    expect(screen.getByRole('status').textContent).not.toBe('Moved Logo: X 10, Y 20');
  });
});

describe('OperatorAnnouncer', () => {
  it('speaks added sources through a polite status region', () => {
    const project: StreamProject = createDefaultProject('win32');
    const view = render(<OperatorAnnouncer project={project} />);
    expect(screen.getByRole('status').textContent).toBe('');
    const scene = project.scenes[0]!;
    const source = createSource('text', project.output);
    view.rerender(<OperatorAnnouncer project={{ ...project, scenes: [{ ...scene, sources: [...scene.sources, source] }, ...project.scenes.slice(1)] }} />);
    expect(screen.getByRole('status').textContent).toBe(`Added ${source.name} to ${scene.name}`);
  });
});
