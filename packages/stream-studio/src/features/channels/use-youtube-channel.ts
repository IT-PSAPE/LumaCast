import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  StreamAPI,
  StreamRuntimeStatus,
  StreamServiceSettings,
  YouTubeAccount,
  YouTubeBroadcast,
  YouTubeLiveDetails,
  YouTubeStreamDraft,
  YouTubeStreamPart,
} from '@lumacast/stream-model';
import { toWallTime, updateStreamServiceSettings, validateStreamServiceSettings } from '@lumacast/stream-model';
import { useToast } from '@lumacast/ui';
import { providerErrorMessage } from '../../shared/provider-error';
import { computerTimeZone, describeFailedParts, formatMoment } from './setup-text';

const DETAILS_POLL_INTERVAL_MS = 30_000;
const IDLE_DETAILS_POLL_INTERVAL_MS = 60_000;

/** The parts of a new stream that need a request of their own; a plain stream needs none. */
function partsToSet(draft: YouTubeStreamDraft): YouTubeStreamPart[] {
  const details = draft.categoryId || draft.tags.length > 0 || draft.language || draft.paidPromotion || draft.alteredContent;
  return [...(details ? ['details' as const] : []), ...(draft.thumbnailId ? ['thumbnail' as const] : []), ...(draft.playlistId ? ['playlist' as const] : [])];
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
  /** The open stream dialog. */
  dialog: 'create' | 'edit' | null;
  /** YouTube no longer accepts this sign-in. */
  needsReconnect: boolean;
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
  /** Creates and selects a stream. Rejects only when there is no stream; a part that failed is offered again in a notification. */
  createStream(draft: YouTubeStreamDraft): Promise<void>;
  updateStream(broadcastId: string, draft: YouTubeStreamDraft, parts: YouTubeStreamPart[], previousPlaylistId: string): Promise<void>;
  copyLink(): Promise<void>;
  selectBroadcast(broadcast: YouTubeBroadcast): void;
  /** Clears the selection so the list shows again; only while the output is idle. */
  clearSelection(): void;
  updateYoutubeDraft(patch: Partial<StreamServiceSettings['youtube']>): void;
  openCreate(): void;
  /** Also while live: YouTube takes most changes then. */
  openEdit(): void;
  closeDialog(): void;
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
  const [dialog, setDialog] = useState<'create' | 'edit' | null>(null);
  const { toast } = useToast();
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

  const youtubeSettings = updateStreamServiceSettings(settings, { service: 'youtube' });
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
  const selectionLockedRef = useRef(selectionLocked);
  selectionLockedRef.current = selectionLocked;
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
    const next = updateStreamServiceSettings(current, { service: 'youtube', youtube: { ...current.youtube, ...patch } });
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

  /** Sets the parts that go with a stream. What fails is named, with a button that repeats only that. */
  async function applyParts(done: 'created' | 'saved', broadcastId: string, draft: YouTubeStreamDraft, parts: YouTubeStreamPart[], previousPlaylistId: string): Promise<YouTubeStreamPart[]> {
    if (parts.length === 0) return [];
    const failed = await api.applyYouTubeStreamParts(broadcastId, draft, parts, previousPlaylistId).catch(() => parts);
    const id = `youtube-parts-${broadcastId}`;
    if (failed.length > 0) {
      toast({
        id, ...describeFailedParts(done, failed), tone: 'warning', duration: null,
        action: { label: 'Try Again', onClick: () => {
          void applyParts(done, broadcastId, draft, failed, previousPlaylistId).then((left) => {
            if (left.length > 0) return;
            toast({ id, title: 'Stream updated', description: `${draft.title} now has everything.`, tone: 'success' });
            void refreshStreams();
          });
        } },
      });
    }
    return failed;
  }

  async function createStream(draft: YouTubeStreamDraft): Promise<void> {
    const finishOperation = onOperationStart?.();
    try {
      const created = await api.createYouTubeStream(draft);
      const failed = await applyParts('created', created.id, draft, partsToSet(draft), '');
      setBroadcasts((previous) => [created, ...previous.filter((broadcast) => broadcast.id !== created.id)]);
      if (!selectionLockedRef.current) {
        knownBroadcastRef.current = created;
        updateYoutubeDraft({
          title: draft.title,
          description: draft.description,
          privacy: draft.privacy,
          scheduledStartTime: draft.scheduledStartTime,
          broadcastId: created.id,
          // The host keeps the uploaded picture under this name.
          lastStream: { ...draft, thumbnailId: draft.thumbnailId && !failed.includes('thumbnail') ? 'last' : '' },
        });
      }
      setDialog(null);
      if (failed.length === 0) {
        toast({
          title: 'Stream created', tone: 'success',
          description: `${draft.title} is set for ${formatMoment(toWallTime(Date.parse(draft.scheduledStartTime), computerTimeZone()))}.`,
          action: { label: 'Copy Link', onClick: () => void copyBroadcastLink(created.id) },
        });
      }
    } finally {
      finishOperation?.();
    }
  }

  async function updateStream(broadcastId: string, draft: YouTubeStreamDraft, parts: YouTubeStreamPart[], previousPlaylistId: string): Promise<void> {
    const updated = await api.updateYouTubeStream(broadcastId, draft);
    const failed = await applyParts('saved', broadcastId, draft, parts, previousPlaylistId);
    knownBroadcastRef.current = updated;
    setBroadcasts((previous) => previous.map((broadcast) => (broadcast.id === updated.id ? updated : broadcast)));
    if (!selectionLockedRef.current && latestSettings.current.youtube.broadcastId === broadcastId) {
      updateYoutubeDraft({ title: updated.title, description: updated.description, scheduledStartTime: updated.scheduledStartTime });
    }
    setDetailsReload((current) => current + 1);
    setDialog(null);
    if (failed.length === 0) toast({ title: 'Stream saved', description: `${draft.title} is up to date on YouTube.`, tone: 'success' });
  }

  async function copyBroadcastLink(broadcastId: string): Promise<void> {
    try {
      await api.writeClipboardText(`https://www.youtube.com/watch?v=${broadcastId}`);
      toast({ title: 'Link copied', tone: 'success' });
    } catch {
      toast({ title: 'The link could not be copied', tone: 'error' });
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
    if (!selectionLocked) setDialog('create');
  }

  return {
    account, accountLoading, accountBusy, broadcasts, scheduledBroadcasts, broadcastsLoading, broadcastsError,
    settingsError, dialog, needsReconnect: Boolean(account) && /\breconnect\b/i.test(broadcastsError), youtubeSettings, validationMessage,
    details, detailsResult, detailsLoading, detailsError, selectedBroadcast, displayedBroadcast,
    hasManagedSelection, hasStaleSelection, canUseManualOutput, outputIsRunning, selectionLocked,
    refreshBusy: accountLoading || broadcastsLoading || accountBusy,
    refreshStreams,
    refresh: () => { void refreshStreams(); setDetailsReload((current) => current + 1); },
    reloadDetails: () => setDetailsReload((current) => current + 1),
    connectAccount, disconnectAccount, createStream, updateStream, selectBroadcast, clearSelection, updateYoutubeDraft,
    openCreate,
    openEdit: () => { if (settings.youtube.broadcastId) setDialog('edit'); },
    closeDialog: () => setDialog(null),
    copyLink: () => copyBroadcastLink(settings.youtube.broadcastId),
    resetSettingsError: () => setSettingsError(''),
  };
}
