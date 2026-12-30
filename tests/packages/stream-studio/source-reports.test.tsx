// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ sources: [] as unknown[], capture: {}, resource: {}, ndi: {} }));
vi.mock('../../../packages/stream-studio/src/application/stream-studio-context', () => ({ useStreamStudio: () => ({ monitor: { runtimeSources: state.sources } }) }));
vi.mock('../../../packages/stream-studio/src/application/workbench-context', () => ({ useWorkbenchContext: () => ({
  features: { capture: { sourceStatuses: state.capture }, ndi: { sourceErrors: state.ndi } }, runtime: { resourceStatuses: state.resource },
}) }));

import { useSourceReports } from '../../../packages/stream-studio/src/application/use-source-reports';

const source = (id: string, originSourceId: string, kind: string) => ({ id, originSourceId, kind, name: originSourceId });
beforeEach(() => Object.assign(state, { sources: [], capture: {}, resource: {}, ndi: {} }));
const reports = () => renderHook(() => useSourceReports()).result.current.map(({ id, status }) => [id, status?.state ?? null, status?.message]);

it('reads failures that only the capture or NDI knows of', () => {
  state.sources = [source('r1', 'mic', 'microphone'), source('r2', 'camera', 'camera'), source('r3', 'ndi', 'ndi')];
  state.capture = { r1: { state: 'unavailable', message: 'Capture ended.' }, r2: { state: 'unavailable', message: 'Permission denied' } };
  state.resource = { r2: { state: 'starting' }, r3: { state: 'ready' } };
  state.ndi = { r3: 'NDI signal lost.' };
  expect(reports()).toEqual([['mic', 'unavailable', 'Capture ended.'], ['camera', 'unavailable', 'Permission denied'], ['ndi', 'unavailable', 'NDI signal lost.']]);
});

it('does not take a source out of use for one that works, and tells of the worse of two devices', () => {
  state.sources = [source('r1', 'camera', 'camera'), source('new', 'mic', 'microphone'), source('old', 'mic', 'microphone')];
  state.resource = { r1: { state: 'ready', idle: true } };
  state.capture = { new: { state: 'ready' }, old: { state: 'unavailable', message: 'Capture ended.' } };
  expect(reports()).toEqual([['camera', null, undefined], ['mic', 'unavailable', 'Capture ended.']]);
});
