import { useEffect, useRef, useState } from 'react';
import type { StreamAPI, StreamRuntimeStatus, StreamServiceSettings, ZoomAccount, ZoomMeeting, ZoomMeetingSetup, ZoomMeetingUpdate } from '@lumacast/stream-model';
import { useToast } from '@lumacast/ui';
import { asksToReconnect, dismissProblem, showProblem } from '../../shared/problem';
import { providerErrorMessage } from '../../shared/provider-error';
import { providerSessions, useProviderState } from '../../shared/provider-session';
import { describeMeeting } from './setup-text';

export type ZoomMeetingMetadata = Pick<ZoomMeeting, 'id' | 'topic' | 'startTime' | 'durationMinutes'>;

export interface UseZoomChannelParams {
  api: StreamAPI;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  status: StreamRuntimeStatus;
  /** An extra lock the caller owns. Only this output's own activity locks the meeting otherwise. */
  selectionLocked?: boolean;
  onOperationStart?: () => () => void;
}

export interface ZoomChannel {
  /** The native Zoom output is unavailable on this platform. */
  unavailableReason: string | null;
  account: ZoomAccount | null;
  meetings: ZoomMeeting[];
  accountLoading: boolean;
  /** Meetings are being fetched. */
  loading: boolean;
  accountBusy: boolean;
  /** Why the last sign-in or request failed, or ''. */
  error: string;
  /** The open meeting dialog. */
  dialog: 'create' | 'edit' | null;
  /** Zoom no longer accepts this sign-in. */
  needsReconnect: boolean;
  outputActive: boolean;
  /** The meeting cannot change: this output is connecting or live, or the caller locked it. */
  meetingChangesLocked: boolean;
  interactionBusy: boolean;
  canManageMeetings: boolean;
  selectedMeeting: ZoomMeeting | null;
  /** The meeting the output is running against; held for the whole run so a list refresh cannot swap it. */
  retainedMeeting: ZoomMeetingMetadata | null;
  selectableMeeting: ZoomMeetingMetadata | null;
  selectedMeetingIsStale: boolean;
  detailsMeetingId: string;
  /** The meeting to show as the current choice, or null while the list should show. */
  visibleMeeting: ZoomMeetingMetadata | null;
  /** Plain-language failure for this output's status, or ''. */
  statusMessage: string;
  refreshMeetings(): Promise<void>;
  /** Resolves with the account, or null when the sign-in did not finish. */
  connectAccount(): Promise<ZoomAccount | null>;
  disconnectAccount(): Promise<void>;
  /** Creates and selects a meeting. Rejects when Zoom refuses. */
  createMeeting(setup: ZoomMeetingSetup): Promise<void>;
  updateMeeting(meetingId: string, update: ZoomMeetingUpdate): Promise<void>;
  copyLink(joinUrl: string): Promise<void>;
  selectMeeting(meeting: ZoomMeeting): void;
  /** Clears the selection so the list shows again. */
  returnToList(): void;
  openCreate(): void;
  /** Signs in again first when the account may not change meetings yet. */
  openEdit(): Promise<void>;
  closeDialog(): void;
}

/**
 * The Zoom account, scheduled meetings, selection and meeting creation. One source of truth for the Zoom dock and
 * the Zoom channel card; they differ only in what they draw.
 */
export function useZoomChannel({ api, settings, onChange, status, selectionLocked = false, onOperationStart }: UseZoomChannelParams): ZoomChannel {
  const unavailableReason = api.platform === 'linux' ? 'Zoom output is supported on Windows and macOS only.' : null;
  const session = providerSessions(api).zoom;
  const { account, items: meetings, error, accountLoading: accountUnknown, loading, accountBusy } = useProviderState(session);
  const accountLoading = accountUnknown && !unavailableReason;
  const [dialog, setDialog] = useState<'create' | 'edit' | null>(null);
  const { toast } = useToast();
  const [detailsMeetingId, setDetailsMeetingId] = useState(settings.zoom.selectedMeetingId);
  const [selectedMeetingMetadata, setSelectedMeetingMetadata] = useState<ZoomMeetingMetadata | null>(() => settings.zoom.selectedMeetingId ? {
    id: settings.zoom.selectedMeetingId,
    topic: settings.zoom.topic,
    startTime: settings.zoom.startTime,
    durationMinutes: settings.zoom.durationMinutes,
  } : null);
  const [activeMeeting, setActiveMeeting] = useState<ZoomMeetingMetadata | null>(null);
  // The settings as last rendered or last written by this hook. Edits after an await must apply to these, not to the
  // settings captured when the call began.
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  const mounted = useRef(true);
  const outputActive = status.state === 'live' || status.state === 'connecting';
  const meetingChangesLocked = outputActive || selectionLocked || Boolean(unavailableReason);
  const meetingChangesLockedRef = useRef(meetingChangesLocked);
  meetingChangesLockedRef.current = meetingChangesLocked;
  const interactionBusy = accountBusy || loading || accountLoading;
  const canManageMeetings = Boolean(account) && !meetingChangesLocked && !interactionBusy;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { if (!unavailableReason) void session.check(); }, [session, unavailableReason]);

  const selectedMeeting = meetings.find((meeting) => meeting.id === settings.zoom.selectedMeetingId) ?? null;
  useEffect(() => {
    if (selectedMeeting) {
      setSelectedMeetingMetadata(selectedMeeting);
      return;
    }
    if (settings.zoom.selectedMeetingId !== selectedMeetingMetadata?.id) {
      setSelectedMeetingMetadata(settings.zoom.selectedMeetingId ? {
        id: settings.zoom.selectedMeetingId,
        topic: settings.zoom.topic,
        startTime: settings.zoom.startTime,
        durationMinutes: settings.zoom.durationMinutes,
      } : null);
    }
  }, [selectedMeeting, selectedMeetingMetadata?.id, settings.zoom.durationMinutes, settings.zoom.selectedMeetingId, settings.zoom.startTime, settings.zoom.topic]);
  useEffect(() => {
    if (settings.zoom.selectedMeetingId) setDetailsMeetingId(settings.zoom.selectedMeetingId);
  }, [settings.zoom.selectedMeetingId]);
  useEffect(() => {
    if (outputActive) {
      if (!activeMeeting && (selectedMeeting ?? selectedMeetingMetadata)) setActiveMeeting(selectedMeeting ?? selectedMeetingMetadata);
      return;
    }
    setActiveMeeting(null);
  }, [outputActive, selectedMeeting, selectedMeetingMetadata, activeMeeting]);

  const retainedMeeting = outputActive ? (activeMeeting ?? selectedMeeting ?? selectedMeetingMetadata) : selectedMeeting;
  const isShowingActiveMeeting = outputActive && Boolean(retainedMeeting);
  const cachedSelectedMeeting = !accountLoading && !loading && (!error || Boolean(account)) && selectedMeetingMetadata?.id === settings.zoom.selectedMeetingId
    ? selectedMeetingMetadata
    : null;
  const selectableMeeting = selectedMeeting ?? cachedSelectedMeeting;
  const selectedMeetingIsStale = Boolean(account && !meetingChangesLocked && settings.zoom.selectedMeetingId && !selectedMeeting && !loading && !error);
  const showingSelectedDetails = Boolean(selectableMeeting && detailsMeetingId === selectableMeeting.id);
  const visibleMeeting = isShowingActiveMeeting ? retainedMeeting : showingSelectedDetails ? selectableMeeting : null;
  const statusMessage = status.state === 'error'
    ? providerErrorMessage('Zoom', status.message, 'Zoom output could not start. Check the meeting and try again.')
    : '';

  function updateZoom(patch: Partial<StreamServiceSettings['zoom']>): void {
    if (meetingChangesLockedRef.current) return;
    const current = latestSettings.current;
    const next: StreamServiceSettings = { ...current, zoom: { ...current.zoom, ...patch } };
    latestSettings.current = next;
    onChange(next);
  }

  async function refreshMeetings(): Promise<void> {
    if (!unavailableReason) await session.check(true);
  }

  async function connectAccount(): Promise<ZoomAccount | null> {
    if (meetingChangesLocked) return null;
    const finishOperation = onOperationStart?.();
    const connected = await session.connect();
    finishOperation?.();
    return connected;
  }

  async function disconnectAccount(): Promise<void> {
    if (meetingChangesLocked) return;
    const finishOperation = onOperationStart?.();
    if (await session.disconnect(() => void disconnectAccount())) {
      setDetailsMeetingId('');
      setSelectedMeetingMetadata(null);
      updateZoom({ selectedMeetingId: '' });
    }
    finishOperation?.();
  }

  async function createMeeting(setup: ZoomMeetingSetup): Promise<void> {
    const finishOperation = onOperationStart?.();
    try {
      const created = await api.createZoomMeeting(setup);
      if (!mounted.current) return;
      session.setItems((previous) => [created, ...previous.filter((meeting) => meeting.id !== created.id)]);
      if (!meetingChangesLockedRef.current) {
        const metadata: ZoomMeetingMetadata = {
          id: created.id, topic: created.topic || setup.topic, startTime: created.startTime, durationMinutes: created.durationMinutes || setup.durationMinutes,
        };
        setSelectedMeetingMetadata(metadata);
        updateZoom({
          topic: metadata.topic, startTime: metadata.startTime, durationMinutes: metadata.durationMinutes, selectedMeetingId: metadata.id,
          lastMeeting: { ...setup, passcode: '' },
        });
        setDetailsMeetingId(metadata.id);
      }
      setDialog(null);
      toast({
        title: 'Meeting created', description: describeMeeting(setup), tone: 'success',
        action: created.joinUrl ? { label: 'Copy Link', onClick: () => void copyLink(created.joinUrl) } : undefined,
      });
    } finally {
      finishOperation?.();
    }
  }

  async function updateMeeting(meetingId: string, update: ZoomMeetingUpdate): Promise<void> {
    await api.updateZoomMeeting(meetingId, update);
    if (!mounted.current) return;
    setDialog(null);
    toast({ title: 'Meeting saved', description: `${update.setup.topic} is up to date on Zoom.`, tone: 'success' });
    await refreshMeetings();
  }

  async function copyLink(joinUrl: string): Promise<void> {
    try {
      await api.writeClipboardText(joinUrl);
      toast({ title: 'Link copied', tone: 'success' });
    } catch {
      toast({ title: 'The link could not be copied', tone: 'error' });
    }
  }

  async function openEdit(): Promise<void> {
    if (!settings.zoom.selectedMeetingId || !account) return;
    if (account.canEditMeetings) { setDialog('edit'); return; }
    const connected = await connectAccount();
    if (!connected) return;
    if (connected.canEditMeetings) setDialog('edit');
    else showProblem('zoom-account', 'Zoom did not give permission to change meetings. Allow it when you sign in.', { onRetry: () => { dismissProblem('zoom-account'); void openEdit(); } });
  }

  function selectMeeting(meeting: ZoomMeeting): void {
    if (meetingChangesLocked || interactionBusy) return;
    setSelectedMeetingMetadata(meeting);
    updateZoom({ topic: meeting.topic, startTime: meeting.startTime, durationMinutes: meeting.durationMinutes, selectedMeetingId: meeting.id });
    setDetailsMeetingId(meeting.id);
  }

  return {
    unavailableReason, account, meetings, accountLoading, loading, accountBusy, error, dialog,
    needsReconnect: Boolean(account) && asksToReconnect(error),
    outputActive, meetingChangesLocked, interactionBusy, canManageMeetings, selectedMeeting, retainedMeeting, selectableMeeting,
    selectedMeetingIsStale, detailsMeetingId, visibleMeeting, statusMessage,
    refreshMeetings, connectAccount, disconnectAccount, createMeeting, updateMeeting, copyLink, selectMeeting,
    returnToList: () => {
      updateZoom({ selectedMeetingId: '' });
      setDetailsMeetingId('');
    },
    openCreate: () => {
      if (canManageMeetings) setDialog('create');
    },
    openEdit,
    closeDialog: () => setDialog(null),
  };
}
