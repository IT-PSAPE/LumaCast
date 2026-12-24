import type { SessionAccount } from '@lumacast/protocol';
import { castApi } from '@renderer/runtime/cast-gateway';

/** Leaves room for "’s Session" within the protocol's 80 characters. */
export const MAX_ACCOUNT_NAME = 60;
/** Where the name was kept before it became part of the account. */
const OLD_NAME_KEY = 'lumacast.session.operator-name';

/** This operator's name and ID. Asking also starts looking for sessions and people on the network. */
export async function loadSessionAccount(): Promise<SessionAccount> {
  const oldName = window.localStorage.getItem(OLD_NAME_KEY)?.trim();
  if (oldName) await castApi.sessionSetName({ name: oldName });
  window.localStorage.removeItem(OLD_NAME_KEY);
  return castApi.sessionDiscover();
}

export async function startSession(): Promise<void> {
  const { name } = await loadSessionAccount();
  await castApi.sessionStart({ name: `${name.slice(0, MAX_ACCOUNT_NAME)}’s Session` });
}
