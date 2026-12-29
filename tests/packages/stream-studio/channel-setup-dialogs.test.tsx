// @vitest-environment jsdom
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultStreamServiceSettings, createDefaultYouTubeStreamDraft, createDefaultZoomMeetingSetup,
  type StreamAPI, type StreamServiceSettings, type YouTubeBroadcast, type ZoomMeeting,
} from '@lumacast/stream-model';
import { ConfirmProvider, Toaster } from '@lumacast/ui';
import { YouTubeChannelCard } from '../../../packages/stream-studio/src/features/channels/youtube-channel-card';
import { ZoomChannelCard } from '../../../packages/stream-studio/src/features/channels/zoom-channel-card';

// Working out what is hidden, for every role lookup in a form this size, takes most of the time in jsdom.
configure({ defaultHidden: true });
vi.setConfig({ testTimeout: 20_000 });

const NOW = Date.parse('2026-12-24T09:20:00Z');
const START = '2026-12-27T10:00:00.000Z';
const broadcast: YouTubeBroadcast = { id: 'broadcast1', title: 'Sunday Service', description: '', scheduledStartTime: START, privacy: 'public', status: 'ready', thumbnailUrl: '' };
const zoomMeeting: ZoomMeeting = { id: '98765432101', topic: 'Online Prayer', startTime: '2026-12-27T18:00:00Z', durationMinutes: 60, status: 'waiting', joinUrl: 'https://zoom.example/j/98765432101' };
const weekly = { ...createDefaultZoomMeetingSetup(), topic: 'Online Prayer', startTime: '2026-12-27T18:00', timeZone: 'UTC', repeat: 'weekly' as const, weekdays: [0], passcode: '123456' };
const lastStream = { ...createDefaultYouTubeStreamDraft(), title: 'Sunday Service', scheduledStartTime: '2026-12-20T10:00:00.000Z', madeForKids: false };

function createApi(overrides: Partial<Record<keyof StreamAPI, unknown>> = {}) {
  return {
    getYouTubeAccount: vi.fn(async () => ({ channelId: 'channel', title: 'Example' })),
    listYouTubeBroadcasts: vi.fn(async () => [broadcast]),
    getYouTubeLiveDetails: vi.fn(async () => null),
    getYouTubeStreamOptions: vi.fn(async () => ({ categories: [{ id: '29', title: 'Nonprofits & Activism' }], playlists: [] })),
    getLastYouTubeThumbnail: vi.fn(async () => null),
    createYouTubeStream: vi.fn(async (draft) => ({ ...broadcast, id: 'broadcast2', title: draft.title, scheduledStartTime: draft.scheduledStartTime })),
    applyYouTubeStreamParts: vi.fn(async () => []),
    getYouTubeStream: vi.fn(async () => ({ draft: { ...lastStream, scheduledStartTime: START }, started: false, thumbnailUrl: '' })),
    updateYouTubeStream: vi.fn(async (_id, draft) => ({ ...broadcast, title: draft.title })),
    chooseYouTubeThumbnail: vi.fn(async () => ({ id: 'picture', name: 'sunday-service.png', bytes: 1_800_000, previewUrl: 'data:image/png;base64,AA==' })),
    getZoomAccount: vi.fn(async () => ({ userId: 'user', displayName: 'Example', email: '', canEditMeetings: true })),
    connectZoomAccount: vi.fn(async () => ({ userId: 'user', displayName: 'Example', email: '', canEditMeetings: true })),
    listZoomMeetings: vi.fn(async () => [zoomMeeting]),
    createZoomMeeting: vi.fn(async (setup) => ({ ...zoomMeeting, id: '98765432102', topic: setup.topic })),
    getZoomMeeting: vi.fn(async () => ({ setup: weekly, series: { occurrenceId: 'occurrence', count: 12, next: weekly } })),
    updateZoomMeeting: vi.fn(async () => undefined),
    writeClipboardText: vi.fn(async () => undefined),
    ...overrides,
  };
}

let settings: StreamServiceSettings;
type Api = ReturnType<typeof createApi>;

async function show(channel: 'YouTube' | 'Zoom', api: Api, initial: (settings: StreamServiceSettings) => void = () => undefined, live = false) {
  settings = createDefaultStreamServiceSettings();
  settings.youtube.broadcastId = broadcast.id;
  settings.youtube.title = broadcast.title;
  settings.youtube.scheduledStartTime = START;
  settings.zoom.selectedMeetingId = zoomMeeting.id;
  settings.zoom.topic = zoomMeeting.topic;
  initial(settings);
  const Card = channel === 'YouTube' ? YouTubeChannelCard : ZoomChannelCard;
  function Harness() {
    const [value, setValue] = useState(settings);
    settings = value;
    return <ConfirmProvider><Card
      api={api as unknown as StreamAPI} settings={value} onChange={setValue} status={{ state: live ? 'live' : 'stopped' } as never} outputActive={live}
      startedAt={live ? NOW : null} now={NOW} onGoLive={vi.fn()} onGoLiveNow={vi.fn()} onStop={vi.fn()} onOpenDashboard={vi.fn()} onOpenSettings={vi.fn()} onRemove={vi.fn()}
    /><Toaster /></ConfirmProvider>;
  }
  await act(async () => { render(<Harness />); });
}

async function choose(channel: string, item: string) {
  fireEvent.click(screen.getByRole('button', { name: `${channel} actions` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  return within(await screen.findByRole('dialog'));
}

const press = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('YouTube stream', () => {
  it('asks for what is missing, and drops each message once it is answered', async () => {
    const api = createApi();
    await show('YouTube', api);
    const dialog = await choose('YouTube', 'New stream…');
    await press(dialog.getByRole('button', { name: 'Create Stream' }));
    expect(dialog.getByText('Enter a title')).toBeTruthy();
    expect(dialog.getByText('Choose one. YouTube needs this answer')).toBeTruthy();
    expect(api.createYouTubeStream).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByRole('textbox', { name: /Title/ }), { target: { value: 'Carols' } });
    expect(dialog.queryByText('Enter a title')).toBeNull();
    expect(dialog.getByText('Choose one. YouTube needs this answer')).toBeTruthy();
  });

  it('starts from the last stream a week later, then selects the new one', async () => {
    const api = createApi();
    await show('YouTube', api, (next) => { next.youtube.lastStream = lastStream; });
    const dialog = await choose('YouTube', 'New stream…');
    await press(dialog.getByRole('button', { name: 'Create Stream' }));
    expect(api.createYouTubeStream).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sunday Service', scheduledStartTime: START, madeForKids: false }));
    expect(api.applyYouTubeStreamParts).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New YouTube Stream' })).toBeNull());
    expect(settings.youtube.broadcastId).toBe('broadcast2');
    expect(await screen.findByText('Stream created')).toBeTruthy();
  });

  it('keeps everything typed when YouTube refuses', async () => {
    const api = createApi({ createYouTubeStream: vi.fn(async () => { throw new Error('This YouTube channel is not enabled for live streaming. Check channel eligibility in YouTube Studio.'); }) });
    await show('YouTube', api, (next) => { next.youtube.lastStream = lastStream; });
    const dialog = await choose('YouTube', 'New stream…');
    await press(dialog.getByRole('button', { name: 'Create Stream' }));
    expect(await dialog.findByText(/^YouTube channel not eligible for streaming\. /)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Check Eligibility' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Try Again' })).toBeTruthy();
    expect(dialog.getByRole<HTMLInputElement>('textbox', { name: /Title/ }).value).toBe('Sunday Service');
    expect(settings.youtube.broadcastId).toBe('broadcast1');
  });

  it('repeats only the thumbnail when that is what failed', async () => {
    const api = createApi({ applyYouTubeStreamParts: vi.fn().mockResolvedValueOnce(['thumbnail']).mockResolvedValue([]) });
    await show('YouTube', api, (next) => { next.youtube.lastStream = { ...lastStream, categoryId: '29' }; });
    const dialog = await choose('YouTube', 'New stream…');
    await press(dialog.getByRole('button', { name: 'Choose Image…' }));
    await press(dialog.getByRole('button', { name: 'Create Stream' }));
    expect(await screen.findByText('Stream created without its thumbnail')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Try Again' }));
    expect(api.createYouTubeStream).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.applyYouTubeStreamParts as StreamAPI['applyYouTubeStreamParts']).mock.calls.map((call) => call[2])).toEqual([['details', 'thumbnail'], ['thumbnail']]);
  });

  it('edits a live stream, except what YouTube fixes at the start', async () => {
    const api = createApi({ getYouTubeStream: vi.fn(async () => ({ draft: { ...lastStream, scheduledStartTime: '2026-12-24T09:00:00.000Z' }, started: true, thumbnailUrl: '' })) });
    await show('YouTube', api, undefined, true);
    const dialog = await choose('YouTube', 'Edit stream…');
    const title = await dialog.findByRole('textbox', { name: /Title/ });
    expect(dialog.getByLabelText<HTMLInputElement>(/Start date/).disabled).toBe(true);
    fireEvent.change(title, { target: { value: 'Christmas Eve' } });
    await press(dialog.getByRole('button', { name: 'Save Changes' }));
    // The start has passed, and is sent back exactly as it was.
    expect(api.updateYouTubeStream).toHaveBeenCalledWith('broadcast1', expect.objectContaining({ title: 'Christmas Eve', scheduledStartTime: '2026-12-24T09:00:00.000Z' }));
    expect(api.applyYouTubeStreamParts).not.toHaveBeenCalled();
  });

  it('offers a new stream when nothing is scheduled', async () => {
    await show('YouTube', createApi({ listYouTubeBroadcasts: vi.fn(async () => []) }), (next) => { next.youtube.broadcastId = ''; });
    await press(await screen.findByRole('button', { name: 'New Stream…' }));
    expect(await screen.findByRole('dialog', { name: 'New YouTube Stream' })).toBeTruthy();
  });
});

describe('Zoom meeting', () => {
  it('creates a meeting with a fresh passcode, and does not remember it', async () => {
    const api = createApi();
    await show('Zoom', api, (next) => { next.zoom.lastMeeting = { ...weekly, startTime: '2026-12-20T18:00', passcode: '' }; });
    const dialog = await choose('Zoom', 'New meeting…');
    await press(dialog.getByRole('button', { name: 'Create Meeting' }));
    expect(api.createZoomMeeting).toHaveBeenCalledWith(expect.objectContaining({ topic: 'Online Prayer', startTime: '2026-12-27T18:00', repeat: 'weekly', passcode: expect.stringMatching(/^\d{6}$/) }));
    await waitFor(() => expect(settings.zoom.selectedMeetingId).toBe('98765432102'));
    expect(settings.zoom.lastMeeting?.passcode).toBe('');
    expect(await screen.findByText('Online Prayer repeats every Sunday at 18:00, 12 times.')).toBeTruthy();
  });

  it('changes one meeting of a series unless all are chosen', async () => {
    const api = createApi();
    await show('Zoom', api);
    const dialog = await choose('Zoom', 'Edit meeting…');
    expect((await dialog.findByRole<HTMLInputElement>('textbox', { name: /Topic/ })).disabled).toBe(true);
    fireEvent.change(dialog.getByRole('textbox', { name: 'Agenda' }), { target: { value: 'New year' } });
    await press(dialog.getByRole('button', { name: 'Save Changes' }));
    expect(api.updateZoomMeeting).toHaveBeenCalledWith(zoomMeeting.id, expect.objectContaining({ occurrenceId: 'occurrence', setup: expect.objectContaining({ agenda: 'New year' }) }));

    const again = await choose('Zoom', 'Edit meeting…');
    await press(await again.findByText('All 12 meetings'));
    expect(again.getByRole<HTMLInputElement>('textbox', { name: /Topic/ }).disabled).toBe(false);
    await press(again.getByRole('button', { name: 'Save Changes' }));
    expect(api.updateZoomMeeting).toHaveBeenLastCalledWith(zoomMeeting.id, expect.objectContaining({ occurrenceId: null }));
  });

  it('opens the section that holds a problem', async () => {
    const api = createApi();
    await show('Zoom', api, (next) => { next.zoom.lastMeeting = { ...weekly, alternativeHosts: ['not-an-address'] }; });
    const dialog = await choose('Zoom', 'New meeting…');
    expect(dialog.getByRole('button', { name: /^Joining/ }).getAttribute('aria-expanded')).toBe('false');
    await press(dialog.getByRole('button', { name: 'Create Meeting' }));
    expect(dialog.getByRole('button', { name: /^Joining/ }).getAttribute('aria-expanded')).toBe('true');
    expect(dialog.getByText('Enter full email addresses')).toBeTruthy();
    expect(api.createZoomMeeting).not.toHaveBeenCalled();
  });

  it('signs in again before editing when the permission is missing', async () => {
    const api = createApi({ getZoomAccount: vi.fn(async () => ({ userId: 'user', displayName: 'Example', email: '', canEditMeetings: false })) });
    await show('Zoom', api);
    await choose('Zoom', 'Reconnect to edit…');
    expect(api.connectZoomAccount).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('dialog', { name: 'Edit Zoom Meeting' })).toBeTruthy();
  });

  it('copies the join link', async () => {
    const api = createApi();
    await show('Zoom', api);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom actions' }));
    await press(await screen.findByRole('menuitem', { name: 'Copy link' }));
    expect(api.writeClipboardText).toHaveBeenCalledWith(zoomMeeting.joinUrl);
  });
});
