import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  StreamAPI,
  StreamRuntimeStatus,
  StreamServiceSettings,
  YouTubeAccount,
  YouTubeBroadcast,
  YouTubeBroadcastDraft,
  YouTubeLiveDetails,
} from '@lumacast/stream-model';
import { validateStreamServiceSettings } from '@lumacast/stream-model';
import { providerErrorMessage } from '../../shared/provider-error';

const DETAILS_POLL_INTERVAL_MS = 30_000;
const IDLE_DETAILS_POLL_INTERVAL_MS = 60_000;

/** A saved start time that is still ahead, otherwise five minutes from now. */
export function defaultScheduledStartTime(savedTime?: string): string {
  const savedTimestamp = savedTime ? Date.parse(savedTime) : Number.NaN;
  if (Number.isFinite(savedTimestamp) && savedTimestamp > Date.now()) return new Date(savedTimestamp).toISOString();
  return new Date(Date.now() + 5 * 60 * 1000).toISOString();
}

export interface UseYouTubeChannelParams {
  api: StreamAPI;
  settings: StreamServiceSettings;
  onChange(next: StreamServiceSettings): void;
  status: StreamRuntimeStatus;
  /** This output is starting, connecting, live or still cleaning up. Only this output locks the selection. */
  outputActive: boolean;
  /** An extra lock the caller owns (for example a provider operation running elsewhere). */
  selectionLocked?: boolean;
  onOperationStart?: () => () => void;
}

export interface YouTubeDetailsResult {
  broadcastId: string;
  details: YouTubeLiveDetails;
  outputState: StreamRuntimeStatus['state'];
}

export interface YouTubeChannel {
  account: YouTubeAccount | null;
  accountLoading: boolean;
  accountBusy: boolean;
  broadcasts: YouTubeBroadcast[];
  /** Broadcasts that are not complete: the ones that can be streamed to. */
  scheduledBroadcasts: YouTubeBroadcast[];
  broadcastsLoading: boolean;
  broadcastsError: string;
  settingsError: string;
  createError: string;
  createBusy: boolean;
  createOpen: boolean;
  /** Settings with the service forced to YouTube. */
  youtubeSettings: StreamServiceSettings;
  validationMessage: string | null;
  details: YouTubeLiveDetails | null;
  detailsResult: YouTubeDetailsResult | null;
  detailsLoading: boolean;
  detailsError: string;
  selectedBroadcast: YouTubeBroadcast | undefined;
  /** The selected broadcast, kept from the last list that held it so a refresh does not blank the display. */
  displayedBroadcast: YouTubeBroadcast | null;
  hasManagedSelection: boolean;
  hasStaleSelection: boolean;
  /** No account, but a valid manual server and key: the stream can still go out. */
  canUseManualOutput: boolean;
  outputIsRunning: boolean;
  selectionLocked: boolean;
  refreshBusy: boolean;
  refreshStreams(): Promise<void>;
  /** Reloads the stream list and the selected stream's live details. */
  refresh(): void;
  reloadDetails(): void;
  connectAccount(): Promise<void>;
  disconnectAccount(): Promise<void>;
  createStream(draft: YouTubeBroadcastDraft): Promise<void>;
  selectBroadcast(broadcast: YouTubeBroadcast): void;
  /** Clears the selection so the list shows again; only while the output is idle. */
  clearSelection(): void;
  updateYoutubeDraft(patch: Partial<StreamServiceSettings['youtube']>): void;
  openCreate(): void;
  closeCreate(): void;
  resetSettingsError(): void;
}

/**
 * The YouTube account, stream list, selection, creation and live-details polling. One source of truth for the
 * YouTube dock and the YouTube channel card; they differ only in what they draw.
 */
export function useYouTubeChannel({ api, settings, onChange, status, outputActive, selectionLocked: selectionLockedProp, onOperationStart }: UseYouTubeChannelParams): YouTubeChannel {
  const [account, setAccount] = useState<YouTubeAccount | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [accountBusy, setAccountBusy] = useState(false);
  const [broadcasts, setBroadcasts] = useState<YouTubeBroadcast[]>([]);
  const [broadcastsLoading, setBroadcastsLoading] = useState(false);
  const [broadcastsError, setBroadcastsError] = useState('');
  const [settingsError, setSettingsError] = useState('');
  const [createError, setCreateError] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailsResult, setDetailsResult] = useState<YouTubeDetailsResult | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState('');
  const [detailsReload, setDetailsReload] = useState(0);
  // The settings as last rendered or last written by this hook. Edits after an await must apply to these, not to the
  // settings captured when the call began.
  const latestSettings = useRef(settings);
  latestSettings.current = settings;
  const broadcastRequestId = useRef(0);
  const knownBroadcastRef = useRef<YouTubeBroadcast | null>(null);
  const detailsRequestInFlight = useRef(false);
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');

  useEffect(() => {
    const updateVisibility = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', updateVisibility);
    return () => document.removeEventListener('visibilitychange', updateVisibility);
  }, []);

  const refreshStreams = useCallback(async () => {
    const requestId = ++broadcastRequestId.current;
    setAccountLoading(true);
    setBroadcastsLoading(true);
    setBroadcastsError('');
    setSettingsError('');
    try {
      const connectedAccount = await api.getYouTubeAccount();
      if (requestId !== broadcastRequestId.current) return;
      setAccount(connectedAccount);
      if (!connectedAccount) {
        setBroadcasts([]);
        return;
      }
      const nextBroadcasts = await api.listYouTubeBroadcasts();
      if (requestId === broadcastRequestId.current) setBroadcasts(nextBroadcasts);
    } catch (error) {
      if (requestId === broadcastRequestId.current) {
        const message = providerErrorMessage('YouTube', error, 'Could not load YouTube streams.');
        setBroadcastsError(message);
        setSettingsError(message);
      }
    } finally {
      if (requestId === broadcastRequestId.current) {
        setAccountLoading(false);
        setBroadcastsLoading(false);
      }
    }
  }, [api]);

  useEffect(() => {
    void refreshStreams();
    return () => { broadcastRequestId.current += 1; };
  }, [refreshStreams]);

  const youtubeSettings: StreamServiceSettings = settings.service === 'youtube' ? settings : { ...settings, service: 'youtube' };
  const accountChannelId = account?.channelId ?? '';
  const details = detailsResult?.broadcastId === settings.youtube.broadcastId ? detailsResult.details : null;
  const validationMessage = validateStreamServiceSettings(youtubeSettings);
  const scheduledBroadcasts = broadcasts.filter((broadcast) => broadcast.status !== 'complete');
  const selectedBroadcast = scheduledBroadcasts.find((broadcast) => broadcast.id === settings.youtube.broadcastId);
  useEffect(() => {
    const latestSelectedBroadcast = broadcasts.find((broadcast) => broadcast.id === settings.youtube.broadcastId);
    if (latestSelectedBroadcast) knownBroadcastRef.current = latestSelectedBroadcast;
  }, [broadcasts, settings.youtube.broadcastId]);
  const cachedSelectedBroadcast = knownBroadcastRef.current?.id === settings.youtube.broadcastId ? knownBroadcastRef.current : null;
  const displayedBroadcast = selectedBroadcast ?? cachedSelectedBroadcast;
  const outputIsRunning = status.state === 'connecting' || status.state === 'live';
  const hasManagedSelection = Boolean(settings.youtube.broadcastId);
  const canUseManualOutput = !account && validationMessage === null;
  // Only this output locks its own selection: another channel running never does.
  const selectionLocked = Boolean(selectionLockedProp || outputIsRunning || outputActive);
  const hasStaleSelection = Boolean(settings.youtube.broadcastId && !selectedBroadcast);

  useEffect(() => {
    const broadcastId = accountChannelId && pageVisible ? settings.youtube.broadcastId : '';
    let active = true;
    let timer: number | undefined;

    if (!broadcastId) {
      setDetailsLoading(false);
      return;
    }

    setDetailsError('');
    setDetailsLoading(true);

    const poll = async () => {
      if (!active) return;
      if (detailsRequestInFlight.current) {
        timer = window.setTimeout(poll, 250);
        return;
      }
      detailsRequestInFlight.current = true;
      setDetailsLoading(true);
      try {
        const nextDetails = await api.getYouTubeLiveDetails(broadcastId);
        if (active) {
          setDetailsResult({ broadcastId, details: nextDetails, outputState: status.state });
          setDetailsError('');
        }
      } catch (error) {
        if (active) setDetailsError(providerErrorMessage('YouTube', error, 'Could not load YouTube live details.'));
      } finally {
        detailsRequestInFlight.current = false;
        if (active) {
          setDetailsLoading(false);
          timer = window.setTimeout(poll, outputIsRunning ? DETAILS_POLL_INTERVAL_MS : IDLE_DETAILS_POLL_INTERVAL_MS);
        }
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [accountChannelId, api, detailsReload, outputIsRunning, pageVisible, settings.youtube.broadcastId, status.state]);

  useEffect(() => {
    if (settings.youtube.broadcastId) return;
    knownBroadcastRef.current = null;
    setDetailsResult(null);
    setDetailsError('');
  }, [settings.youtube.broadcastId]);

  function updateYoutubeDraft(patch: Partial<StreamServiceSettings['youtube']>): void {
    const current = latestSettings.current;
    const next: StreamServiceSettings = { ...current, service: 'youtube', youtube: { ...current.youtube, ...patch } };
    latestSettings.current = next;
    onChange(next);
  }

  async function connectAccount(): Promise<void> {
    if (selectionLocked) return;
    const finishOperation = onOperationStart?.();
    setAccountBusy(true);
    setSettingsError('');
    try {
      const connectedAccount = await api.connectYouTubeAccount();
      setAccount(connectedAccount);
      setBroadcastsLoading(true);
      const nextBroadcasts = await api.listYouTubeBroadcasts();
      setBroadcasts(nextBroadcasts);
      setBroadcastsError('');
    } catch (error) {
      setSettingsError(providerErrorMessage('YouTube', error, 'Could not connect YouTube account.'));
    } finally {
      setAccountBusy(false);
      setAccountLoading(false);
      setBroadcastsLoading(false);
      finishOperation?.();
    }
  }

  async function disconnectAccount(): Promise<void> {
    if (selectionLocked) return;
    const finishOperation = onOperationStart?.();
    setAccountBusy(true);
    setSettingsError('');
    try {
      await api.disconnectYouTubeAccount();
      setAccount(null);
      setBroadcasts([]);
      setBroadcastsError('');
      updateYoutubeDraft({ broadcastId: '' });
    } catch (error) {
      setSettingsError(providerErrorMessage('YouTube', error, 'Could not disconnect YouTube account.'));
    } finally {
      setAccountBusy(false);
      finishOperation?.();
    }
  }

  async function createStream(draft: YouTubeBroadcastDraft): Promise<void> {
    if (selectionLocked) return;
    const finishOperation = onOperationStart?.();
    setCreateBusy(true);
    setCreateError('');
    try {
      const created = await api.createYouTubeBroadcast({ ...draft, broadcastId: '' });
      knownBroadcastRef.current = created;
      setBroadcasts((previous) => [created, ...previous.filter((broadcast) => broadcast.id !== created.id)]);
      updateYoutubeDraft({
        title: draft.title,
        description: draft.description,
        privacy: draft.privacy,
        scheduledStartTime: draft.scheduledStartTime,
        broadcastId: created.id,
      });
      setCreateOpen(false);
    } catch (error) {
      setCreateError(providerErrorMessage('YouTube', error, 'Could not create YouTube stream.'));
    } finally {
      setCreateBusy(false);
      finishOperation?.();
    }
  }

  function selectBroadcast(broadcast: YouTubeBroadcast): void {
    if (selectionLocked) return;
    knownBroadcastRef.current = broadcast;
    updateYoutubeDraft({
      broadcastId: broadcast.id,
      title: broadcast.title,
      description: broadcast.description,
      scheduledStartTime: broadcast.scheduledStartTime,
    });
  }

  function clearSelection(): void {
    if (selectionLocked || (status.state !== 'stopped' && status.state !== 'error')) return;
    updateYoutubeDraft({ broadcastId: '' });
  }

  function openCreate(): void {
    if (selectionLocked) return;
    setCreateError('');
    setCreateOpen(true);
  }

  return {
    account, accountLoading, accountBusy, broadcasts, scheduledBroadcasts, broadcastsLoading, broadcastsError,
    settingsError, createError, createBusy, createOpen, youtubeSettings, validationMessage,
    details, detailsResult, detailsLoading, detailsError, selectedBroadcast, displayedBroadcast,
    hasManagedSelection, hasStaleSelection, canUseManualOutput, outputIsRunning, selectionLocked,
    refreshBusy: accountLoading || broadcastsLoading || accountBusy,
    refreshStreams,
    refresh: () => { void refreshStreams(); setDetailsReload((current) => current + 1); },
    reloadDetails: () => setDetailsReload((current) => current + 1),
    connectAccount, disconnectAccount, createStream, selectBroadcast, clearSelection, updateYoutubeDraft,
    openCreate,
    closeCreate: () => setCreateOpen(false),
    resetSettingsError: () => setSettingsError(''),
  };
}
