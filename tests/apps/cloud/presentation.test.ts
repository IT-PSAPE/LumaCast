import { describe, expect, it } from 'vitest';
import type { AppRelease, AppState } from '@lumacast/suite';
import {
  activityDay,
  activityTitle,
  companionApps,
  isSelectable,
  joinNames,
  latestOutcomeFor,
  operationStatusLabel,
  outcomeNotice,
  primaryAction,
  selectionSentence,
  selfUpdateView,
  updatableApps,
  versionAction,
} from '../../../apps/cloud/renderer/presentation';
import { parseReleaseNotes, plainInline } from '../../../apps/cloud/renderer/release-notes';
import type { OperationSnapshot, SelfUpdateState } from '../../../apps/cloud/shared/desktop-api';

const release = (version: string): AppRelease => ({
  app: 'cast', version, tag: `cast-v${version}`, legacy: false, publishedAt: null, notesUrl: '', notes: null, assets: [],
});

function app(overrides: Partial<AppState> = {}): AppState {
  return { app: 'cast', status: 'up-to-date', installed: null, latest: release('0.1.27'), releases: [release('0.1.27')], ...overrides };
}

function operation(overrides: Partial<OperationSnapshot> = {}): OperationSnapshot {
  return {
    id: 'op-1', app: 'cast', kind: 'update', version: '0.1.27', status: 'done',
    progress: { percent: 100, bytesPerSecond: null }, startedAt: '2026-12-20T10:00:00Z', finishedAt: '2026-12-20T10:01:00Z',
    error: null, ...overrides,
  } as OperationSnapshot;
}

const selfUpdate = (status: SelfUpdateState['status'], overrides: Partial<SelfUpdateState> = {}): SelfUpdateState =>
  ({ status, availableVersion: null, percent: null, error: null, checkedAt: null, ...overrides });

describe('a lost connection', () => {
  it('is shown while the download waits, and says that Retry continues', () => {
    const progress = { transferred: 40, total: 100, percent: 40, bytesPerSecond: null };
    expect(operationStatusLabel(operation({ status: 'downloading', progress: { ...progress, reconnecting: true } }))).toBe('Reconnecting · 40%');
    const failed = operation({ status: 'failed', errorCode: 'network', error: 'LumaCloud could not reach GitHub.', progress });
    expect(outcomeNotice(failed, 'LumaCast').detail).toBe('LumaCloud could not reach GitHub. Retry continues where the download stopped.');
    expect(outcomeNotice({ ...failed, progress: { ...progress, transferred: 0 } }, 'LumaCast').detail).toBe('LumaCloud could not reach GitHub.');
  });
});

describe('card button', () => {
  it('carries the app state in its label', () => {
    expect(primaryAction(app({ status: 'not-installed' }), []).label).toBe('Install');
    expect(primaryAction(app({ status: 'not-installed', latest: null, releases: [] }), [])).toEqual({ label: 'Coming Soon', action: 'none' });
    // Before the first catalog arrives nothing says that an app is unreleased.
    expect(primaryAction(app({ status: 'not-installed', latest: null, releases: [] }), [], false)).toEqual({ label: 'Install', action: 'none' });
    expect(primaryAction(app({ status: 'update-available' }), [])).toEqual({ label: 'Update to 0.1.27', action: 'update' });
  });

  it.each(['up-to-date', 'ahead', 'unknown'] as const)('opens an installed companion when its status is %s', (status) => {
    const installed = { app: 'cast', version: '0.1.27', location: '/Applications/LumaCast.app', scope: 'user' } as const;
    const state = app({ status, installed, latest: status === 'unknown' ? null : release('0.1.27') });
    expect(primaryAction(state, [])).toEqual({ label: 'Open Application', action: 'open' });
  });

  it('gives an active operation the button until it finishes', () => {
    const running = operation({ status: 'queued', finishedAt: null });
    expect(primaryAction(app({ status: 'update-available' }), [running])).toEqual({ label: 'Queued', action: 'none' });
  });
});

describe("LumaCloud's own update in the status bar", () => {
  const version = { availableVersion: '0.4.0' };
  it.each([
    [selfUpdate('unavailable'), 'Development build', null],
    [selfUpdate('idle'), 'Check for Updates', 'check'],
    [selfUpdate('checking'), 'Checking…', null],
    [selfUpdate('up-to-date'), 'Up to date', null],
    [selfUpdate('available', version), 'Download Update', 'download'],
    [selfUpdate('downloading', version), 'Downloading update', null],
    [selfUpdate('downloading', { ...version, percent: 42.4 }), 'Downloading update 42%', null],
    [selfUpdate('ready', version), 'Restart to Update', 'restart'],
    [selfUpdate('error', { error: 'net::ERR_TIMED_OUT' }), 'Check for Updates', 'check'],
    [selfUpdate('error', { ...version, error: 'net::ERR_TIMED_OUT' }), 'Download Update', 'download'],
    [selfUpdate('error', { ...version, error: 'Could not get code signature for running application' }), 'Open Download Page', 'open-download-page'],
  ])('reads %o as one state or button', (state, label, action) => {
    expect(selfUpdateView(state)).toMatchObject({ label, action });
  });

  it('does not speak every percent of a download', () => {
    const spoken = [1, 42].map((percent) => selfUpdateView(selfUpdate('downloading', { ...version, percent })).announcement);
    expect(spoken).toEqual(['Downloading LumaCloud update.', 'Downloading LumaCloud update.']);
  });
});

describe('selection and bulk updates', () => {
  it('lists every app but LumaCloud, in the order given', () => {
    const apps = (['cloud', 'cast', 'flux', 'recast'] as const).map((id) => app({ app: id }));
    expect(companionApps(apps).map((state) => state.app)).toEqual(['cast', 'flux', 'recast']);
  });

  it('lets only released or installed apps be ticked', () => {
    expect(isSelectable(app())).toBe(true);
    expect(isSelectable(app({ status: 'not-installed', latest: null, releases: [] }))).toBe(false);
  });

  it('updates every idle app with a newer release', () => {
    const apps = [
      app({ status: 'update-available' }),
      app({ app: 'flux', status: 'update-available' }),
    ];
    const busy = operation({ app: 'flux', status: 'downloading', finishedAt: null });
    expect(updatableApps(apps, []).map((state) => state.app)).toEqual(['cast', 'flux']);
    expect(updatableApps([app()], [])).toEqual([]);
    expect(updatableApps(apps, [busy]).map((state) => state.app)).toEqual(['cast']);
  });

  it('writes counts as sentences', () => {
    expect(selectionSentence(0)).toBe('No apps selected');
    expect(selectionSentence(1)).toBe('1 app selected');
    expect(selectionSentence(2)).toBe('2 apps selected');
    expect(joinNames(['LumaCast', 'Lumaflux', 'LumaCloud'])).toBe('LumaCast, Lumaflux and LumaCloud');
  });
});

describe('versions dialog actions', () => {
  it('offers installation when Windows reports a four-part file version', () => {
    expect(versionAction(release('0.3.0'), '0.2.0.0', true)).toEqual({ label: 'Install', emphasis: true });
  });

  it('makes the newest release the call to action and marks the installed one', () => {
    expect(versionAction(release('0.1.27'), null, true)).toEqual({ label: 'Install', emphasis: true });
    expect(versionAction(release('0.1.27'), '0.1.26', true)).toEqual({ label: 'Update', emphasis: true });
    expect(versionAction(release('0.1.26'), '0.1.26', false)).toBeNull();
    expect(versionAction(release('0.1.20'), '0.1.26', false)).toEqual({ label: 'Install This Version', emphasis: false });
  });
});

describe('activity', () => {
  it('titles a row by what is running, what ran, or what stopped', () => {
    expect(activityTitle(operation({ status: 'downloading', finishedAt: null }), 'LumaCast')).toBe('Updating LumaCast to 0.1.27');
    expect(activityTitle(operation(), 'LumaCast')).toBe('Updated LumaCast to 0.1.27');
    expect(activityTitle(operation({ kind: 'install' }), 'LumaCast')).toBe('Installed LumaCast 0.1.27');
    expect(activityTitle(operation({ status: 'cancelled' }), 'LumaCast')).toBe('Stopped updating LumaCast to 0.1.27');
    expect(activityTitle(operation({ kind: 'uninstall', status: 'failed' }), 'LumaCast')).toBe('Could not remove LumaCast');
  });

  it('groups by Today, Yesterday, then the date', () => {
    const now = new Date(2026, 11, 20, 9, 0);
    expect(activityDay(new Date(2026, 11, 20, 1, 0).toISOString(), now)).toBe('Today');
    expect(activityDay(new Date(2026, 11, 19, 23, 0).toISOString(), now)).toBe('Yesterday');
    expect(activityDay(new Date(2026, 11, 10, 12, 0).toISOString(), now)).toMatch(/10/);
  });
});

describe('release notes text', () => {
  it('keeps headings, paragraphs and bullets, and reduces markup to its words', () => {
    expect(parseReleaseNotes([
      "## What's Changed",
      '* Faster **NDI** start-up by @someone in [#12](https://github.com/x/y/pull/12)',
      '- Keeps `focus` on rename',
      '  after a long pause',
      '',
      '![screenshot](https://example.invalid/a.png)',
      '<img src="x"> Plain <b>text</b> with a [link](javascript:alert(1)).',
      '---',
      '1. Numbered',
    ].join('\n'))).toEqual([
      { kind: 'heading', text: "What's Changed" },
      { kind: 'list', items: ['Faster NDI start-up by @someone in #12', 'Keeps focus on rename after a long pause'] },
      { kind: 'paragraph', text: 'Plain text with a link.' },
      { kind: 'list', items: ['Numbered'] },
    ]);
  });

  it('never leaves markup behind', () => {
    expect(plainInline('<script>alert(1)</script>__bold__ _it_')).toBe('alert(1)bold it');
    expect(plainInline('Renamed check_on_launch to *checkOnLaunch*')).toBe('Renamed check_on_launch to checkOnLaunch');
  });
});

describe('the outcome a card shows', () => {
  const at = (version: string | null): AppState =>
    app({ installed: version ? { app: 'cast', version, location: '/Applications/LumaCast.app', scope: 'user' } : null });
  const failed = (kind: OperationSnapshot['kind']) => operation({ kind, status: 'failed', version: '0.1.27' });

  it('is dropped once what is installed answers it', () => {
    expect(latestOutcomeFor(at('0.1.27'), [failed('uninstall')])).toBeDefined();
    expect(latestOutcomeFor(at(null), [failed('uninstall')])).toBeUndefined();
    expect(latestOutcomeFor(at(null), [failed('install')])).toBeDefined();
    expect(latestOutcomeFor(at('0.1.26'), [failed('update')])).toBeDefined();
    expect(latestOutcomeFor(at('0.1.28'), [failed('update')])).toBeUndefined();
    expect(latestOutcomeFor(at('0.1.28'), [failed('downgrade')])).toBeDefined();
  });
});
