import { useCallback, useEffect, useRef, useState } from 'react';
import type { StreamAPI, StreamRuntimeStatus, StreamServiceSettings, ZoomAccount, ZoomMeeting, ZoomMeetingSetup, ZoomMeetingUpdate } from '@lumacast/stream-model';
import { useToast } from '@lumacast/ui';
import { providerErrorMessage } from '../../shared/provider-error';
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
  accountError: string;
  meetingsError: string;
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
  retryAccountCheck(): Promise<void>;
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
  resetAccountError(): void;
}

/**
 * The Zoom account, scheduled meetings, selection and meeting creation. One source of truth for the Zoom dock and
 * the Zoom channel card; they differ only in what they draw.
 */
export function useZoomChannel({ api, settings, onChange, status, selectionLocked = false, onOperationStart }: UseZoomChannelParams): ZoomChannel {
  const unavailableReason = api.platform === 'linux' ? 'Zoom output is supported on Windows and macOS only.' : null;
  const [account, setAccount] = useState<ZoomAccount | null>(null);
  const [meetings, setMeetings] = useState<ZoomMeeting[]>([]);
  const [accountLoading, setAccountLoading] = useState(!unavailableReason);
  const [loading, setLoading] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [meetingsError, setMeetingsError] = useState('');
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
  const requestId = useRef(0);
  const mounted = useRef(true);
  const outputActive = status.state === 'live' || status.state === 'connecting';
  const meetingChangesLocked = outputActive || selectionLocked || Boolean(unavailableReason);
  const meetingChangesLockedRef = useRef(meetingChangesLocked);
  meetingChangesLockedRef.current = meetingChangesLocked;
  const interactionBusy = accountBusy || loading || accountLoading;
  const canManageMeetings = Boolean(account) && !meetingChangesLocked && !interactionBusy;

  useEffect(() => {
    mounted.current = true;
    const id = ++requestId.current;
    if (unavailableReason) {
      setAccountLoading(false);
      return () => { mounted.current = false; requestId.current += 1; };
    }
    void api.getZoomAccount().then(async (connected) => {
      if (!mounted.current || id !== requestId.current) return;
      setAccount(connected);
      setAccountLoading(false);
      if (!connected) return;
      setLoading(true);
      try {
        const next = await api.listZoomMeetings();
        if (mounted.current && id === requestId.current) setMeetings(next);
      } catch (error) {
        if (mounted.current && id === requestId.current) {
          setMeetingsError(providerErrorMessage('Zoom', error, 'Could not load Zoom meetings. Try again.'));
        }
      } finally {
        if (mounted.current && id === requestId.current) setLoading(false);
      }
    }).catch((error) => {
      if (mounted.current && id === requestId.current) {
        setAccountError(providerErrorMessage('Zoom', error, 'Could not check your Zoom account. Try again.'));
        setAccountLoading(false);
      }
    });
    return () => { mounted.current = false; requestId.current += 1; };
  }, [api, unavailableReason]);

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
  const cachedSelectedMeeting = !accountLoading && !loading && (!accountError || Boolean(account)) && selectedMeetingMetadata?.id === settings.zoom.selectedMeetingId
    ? selectedMeetingMetadata
    : null;
  const selectableMeeting = selectedMeeting ?? cachedSelectedMeeting;
  const selectedMeetingIsStale = Boolean(account && !meetingChangesLocked && settings.zoom.selectedMeetingId && !selectedMeeting && !loading && !meetingsError);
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

  const loadMeetings = useCallback(async (id: number): Promise<void> => {
    setLoading(true);
    try {
      const next = await api.listZoomMeetings();
      if (mounted.current && id === requestId.current) setMeetings(next);
    } catch (error) {
      if (mounted.current && id === requestId.current) {
        setMeetingsError(providerErrorMessage('Zoom', error, 'Could not load Zoom meetings. Try again.'));
      }
    } finally {
      if (mounted.current && id === requestId.current) setLoading(false);
    }
  }, [api]);

  async function retryAccountCheck(): Promise<void> {
    if (meetingChangesLocked) return;
    const id = ++requestId.current;
    setAccountLoading(true);
    setAccountError('');
    setMeetingsError('');
    try {
      const connected = await api.getZoomAccount();
      if (!mounted.current || id !== requestId.current) return;
      if (meetingChangesLockedRef.current) return;
      setAccount(connected);
      if (!connected) {
        setMeetings([]);
        return;
      }
      await loadMeetings(id);
    } catch (error) {
      if (mounted.current && id === requestId.current) {
        setAccountError(providerErrorMessage('Zoom', error, 'Could not check your Zoom account. Try again.'));
      }
    } finally {
      if (mounted.current && id === requestId.current) setAccountLoading(false);
    }
  }

  const refreshMeetings = useCallback(async () => {
    if (unavailableReason) return;
    const id = ++requestId.current;
    setMeetingsError('');
    await loadMeetings(id);
  }, [loadMeetings, unavailableReason]);

  async function connectAccount(): Promise<ZoomAccount | null> {
    if (meetingChangesLocked) return null;
    const finishOperation = onOperationStart?.();
    const id = ++requestId.current;
    setAccountLoading(false);
    setLoading(false);
    setAccountBusy(true);
    setAccountError('');
    setMeetingsError('');
    try {
      const connected = await api.connectZoomAccount();
      if (!mounted.current || id !== requestId.current) return null;
      if (meetingChangesLockedRef.current) return null;
      setAccount(connected);
      await loadMeetings(id);
      return connected;
    } catch (error) {
      if (mounted.current && id === requestId.current) {
        setAccountError(providerErrorMessage('Zoom', error, 'Could not connect Zoom. Try again.'));
      }
      return null;
    } finally {
      finishOperation?.();
      if (mounted.current && id === requestId.current) setAccountBusy(false);
    }
  }

  async function disconnectAccount(): Promise<void> {
    if (meetingChangesLocked) return;
    const finishOperation = onOperationStart?.();
    const id = ++requestId.current;
    setAccountLoading(false);
    setLoading(false);
    setAccountBusy(true);
    setAccountError('');
    try {
      await api.disconnectZoomAccount();
      if (!mounted.current || id !== requestId.current) return;
      if (meetingChangesLockedRef.current) return;
      setAccount(null);
      setMeetings([]);
      setDetailsMeetingId('');
      setSelectedMeetingMetadata(null);
      updateZoom({ selectedMeetingId: '' });
    } catch (error) {
      if (mounted.current && id === requestId.current) {
        setAccountError(providerErrorMessage('Zoom', error, 'Could not disconnect Zoom. Try again.'));
      }
    } finally {
      finishOperation?.();
      if (mounted.current && id === requestId.current) setAccountBusy(false);
    }
  }

  async function createMeeting(setup: ZoomMeetingSetup): Promise<void> {
    const finishOperation = onOperationStart?.();
    try {
      const created = await api.createZoomMeeting(setup);
      if (!mounted.current) return;
      setMeetings((previous) => [created, ...previous.filter((meeting) => meeting.id !== created.id)]);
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
    else setAccountError('Zoom did not give permission to change meetings.');
  }

  function selectMeeting(meeting: ZoomMeeting): void {
    if (meetingChangesLocked || interactionBusy) return;
    setSelectedMeetingMetadata(meeting);
    updateZoom({ topic: meeting.topic, startTime: meeting.startTime, durationMinutes: meeting.durationMinutes, selectedMeetingId: meeting.id });
    setDetailsMeetingId(meeting.id);
  }

  return {
    unavailableReason, account, meetings, accountLoading, loading, accountBusy, accountError: unavailableReason ?? accountError, meetingsError, dialog,
    needsReconnect: Boolean(account) && /\breconnect\b/i.test(`${accountError} ${meetingsError}`),
    outputActive, meetingChangesLocked, interactionBusy, canManageMeetings, selectedMeeting, retainedMeeting, selectableMeeting,
    selectedMeetingIsStale, detailsMeetingId, visibleMeeting, statusMessage,
    retryAccountCheck, refreshMeetings, connectAccount, disconnectAccount, createMeeting, updateMeeting, copyLink, selectMeeting,
    returnToList: () => {
      updateZoom({ selectedMeetingId: '' });
      setDetailsMeetingId('');
    },
    openCreate: () => {
      if (canManageMeetings) setDialog('create');
    },
    openEdit,
    closeDialog: () => setDialog(null),
    resetAccountError: () => setAccountError(''),
  };
}
