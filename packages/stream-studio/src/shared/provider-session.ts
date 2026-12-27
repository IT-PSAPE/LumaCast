import { useSyncExternalStore } from 'react';
import type { StreamAPI, YouTubeAccount, YouTubeBroadcast, ZoomAccount, ZoomMeeting } from '@lumacast/stream-model';
import { toast } from '@lumacast/ui';
import { dismissProblem, showProblem } from './problem';
import { providerErrorMessage, type StreamProvider } from './provider-error';

/** Returning to a page within this time shows what is known and asks the provider nothing. */
const FRESH_MS = 5 * 60_000;

export interface ProviderState<Account, Item> {
  account: Account | null;
  /** The account's streams or meetings. */
  items: Item[];
  /** Why the last request failed, or ''. It stays until one succeeds. */
  error: string;
  /** The account is not known yet. */
  accountLoading: boolean;
  /** The first check, or one the operator asked for. A repeat in the background does not show. */
  loading: boolean;
  /** Signing in or out. */
  accountBusy: boolean;
}

interface ProviderCalls<Account, Item> {
  getAccount(): Promise<Account | null>;
  list(): Promise<Item[]>;
  connect(): Promise<Account>;
  disconnect(): Promise<void>;
  accountName(account: Account): string;
  openExternal(url: string): Promise<void>;
}

/**
 * A provider account and its list, kept while the app runs: the cards and Settings show the same one, and coming back
 * to them neither blanks it nor asks again. A problem found by itself is notified once, one the operator ran into always.
 */
export class ProviderSession<Account, Item> {
  private state: ProviderState<Account, Item> = { account: null, items: [], error: '', accountLoading: true, loading: false, accountBusy: false };
  private readonly listeners = new Set<() => void>();
  private readonly notified = new Set<string>();
  /** Only the latest request may change the state. */
  private request = 0;
  private checking = false;
  private checkedAt: number | null = null;
  private readonly notificationId: string;
  /** The notification of the provider's output, which can ask for a new sign-in too. */
  private readonly outputNotificationId: string;
  /** Whether the account may change now; says why not. The cards disable their buttons, a notification cannot. */
  mayChange: () => boolean = () => true;

  constructor(private readonly provider: StreamProvider, private readonly listLabel: string, private readonly calls: ProviderCalls<Account, Item>) {
    this.notificationId = `${provider.toLowerCase()}-account`;
    this.outputNotificationId = `${provider.toLowerCase()}-output`;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  readonly getState = (): ProviderState<Account, Item> => this.state;

  /** Checks the account and its list. A visit asks only when what is known is old; `asked` is the operator's own request. */
  async check(asked = false): Promise<boolean> {
    if (this.state.accountBusy) return false;
    if (!asked && (this.checking || (this.checkedAt !== null && Date.now() - this.checkedAt < FRESH_MS))) return false;
    return this.load(asked, async (request) => {
      const account = await this.calls.getAccount();
      if (request === this.request) this.set({ account, accountLoading: false });
      return account ? this.calls.list() : [];
    });
  }

  readonly retry = async (): Promise<void> => {
    dismissProblem(this.notificationId);
    if (await this.check(true)) toast({ id: this.notificationId, title: `${this.provider} is ready`, tone: 'success' });
  };

  /** Signs in. Resolves with the account, or null when the sign-in did not finish. */
  readonly connect = async (): Promise<Account | null> => {
    const request = this.begin({ accountBusy: true, loading: false });
    try {
      const account = await this.calls.connect();
      if (request !== this.request) return null;
      this.set({ account, accountBusy: false, accountLoading: false, error: '' });
      dismissProblem(this.outputNotificationId);
      await this.load(true, () => this.calls.list());
      return account;
    } catch (error) {
      if (request === this.request) {
        this.set({ accountBusy: false });
        this.fail(providerErrorMessage(this.provider, error, `Could not connect ${this.provider}. Try again.`), this.reconnect);
      }
      return null;
    }
  };

  /** Signing in from a notification says so when it is done; there may be no card on screen to show it. */
  readonly reconnect = async (): Promise<void> => {
    if (!this.mayChange()) return;
    dismissProblem(this.notificationId);
    dismissProblem(this.outputNotificationId);
    const account = await this.connect();
    if (account && !this.state.error) toast({ id: this.notificationId, title: `${this.provider} connected`, description: this.calls.accountName(account), tone: 'success' });
  };

  /** `again` repeats the whole action of the card that asked, which has more to clear than the account. */
  async disconnect(again: () => void): Promise<boolean> {
    const request = this.begin({ accountBusy: true, loading: false });
    try {
      await this.calls.disconnect();
      if (request !== this.request) return false;
      this.set({ account: null, items: [], accountBusy: false });
      this.succeed();
      return true;
    } catch (error) {
      if (request === this.request) {
        this.set({ accountBusy: false });
        this.fail(providerErrorMessage(this.provider, error, `Could not disconnect ${this.provider}. Try again.`), () => {
          if (!this.mayChange()) return;
          dismissProblem(this.notificationId);
          again();
        });
      }
      return false;
    }
  }

  setItems(update: (items: Item[]) => Item[]): void {
    this.set({ items: update(this.state.items) });
  }

  /** An output learned that the sign-in is over, so the card can offer a new one. */
  signInExpired(message: string): void {
    this.set({ error: message });
  }

  private async load(asked: boolean, read: (request: number) => Promise<Item[]>): Promise<boolean> {
    const request = this.begin({ loading: asked || this.checkedAt === null });
    this.checking = true;
    try {
      const items = await read(request);
      if (request !== this.request) return false;
      this.set({ items });
      this.succeed();
      return true;
    } catch (error) {
      if (request !== this.request) return false;
      const message = providerErrorMessage(this.provider, error, `Could not load ${this.listLabel}. Try again.`);
      this.fail(message, this.retry, !asked);
      return false;
    }
  }

  private begin(patch: Partial<ProviderState<Account, Item>>): number {
    this.checking = false;
    this.set(patch);
    return ++this.request;
  }

  private settle(error: string): void {
    this.checking = false;
    this.checkedAt = Date.now();
    this.set({ error, loading: false, accountLoading: false });
  }

  private succeed(): void {
    this.settle('');
    this.notified.clear();
    dismissProblem(this.notificationId);
  }

  private fail(message: string, onRetry: () => void, background = false): void {
    this.settle(message);
    // Closing the sign-in page is an answer, not a failure.
    if ((background && this.notified.has(message)) || /sign-in was cancelled/.test(message)) return;
    this.notified.add(message);
    showProblem(this.notificationId, message, { openExternal: this.calls.openExternal, onRetry, onReconnect: () => void this.reconnect(), passing: background });
  }

  private set(patch: Partial<ProviderState<Account, Item>>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

export interface ProviderSessions {
  youtube: ProviderSession<YouTubeAccount, YouTubeBroadcast>;
  zoom: ProviderSession<ZoomAccount, ZoomMeeting>;
}

const sessions = new WeakMap<StreamAPI, ProviderSessions>();

export function providerSessions(api: StreamAPI): ProviderSessions {
  let found = sessions.get(api);
  if (!found) {
    const openExternal = (url: string) => api.openExternal(url);
    found = {
      youtube: new ProviderSession('YouTube', 'YouTube streams', {
        getAccount: () => api.getYouTubeAccount(), list: () => api.listYouTubeBroadcasts(), connect: () => api.connectYouTubeAccount(),
        disconnect: () => api.disconnectYouTubeAccount(), accountName: (account) => account.channelTitle, openExternal,
      }),
      zoom: new ProviderSession('Zoom', 'Zoom meetings', {
        getAccount: () => api.getZoomAccount(), list: () => api.listZoomMeetings(), connect: () => api.connectZoomAccount(),
        disconnect: () => api.disconnectZoomAccount(), accountName: (account) => account.displayName, openExternal,
      }),
    };
    sessions.set(api, found);
  }
  return found;
}

export function useProviderState<Account, Item>(session: ProviderSession<Account, Item>): ProviderState<Account, Item> {
  return useSyncExternalStore(session.subscribe, session.getState);
}
