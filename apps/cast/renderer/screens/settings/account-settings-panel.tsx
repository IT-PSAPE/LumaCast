import { useEffect, useState } from 'react';
import type { SessionAccount } from '@lumacast/protocol';
import { Body, Button, Field, Label, TextField } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { readableError } from '@renderer/runtime/readable-error';
import { loadSessionAccount, MAX_ACCOUNT_NAME } from '../../features/session';

/** Settings › Account. Who this operator is to everybody else in a session. */
export function AccountSettingsPanel() {
  const [account, setAccount] = useState<SessionAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let stale = false;
    loadSessionAccount().then(
      (loaded) => { if (!stale) setAccount(loaded); },
      (cause: unknown) => { if (!stale) setError(readableError(cause)); },
    );
    return () => { stale = true; };
  }, []);

  if (!account) return error ? <Body.sm tone="error" role="alert">{error}</Body.sm> : <Body.sm tone="muted">Loading…</Body.sm>;

  async function handleRename(next: string) {
    const name = next.trim();
    if (!account || name === account.name) return;
    setError(null);
    if (!name) { setError('Enter your name.'); return; }
    try {
      await castApi.sessionSetName({ name });
      setAccount({ ...account, name });
    } catch (cause) {
      setError(readableError(cause));
    }
  }

  async function handleCopy() {
    if (!account) return;
    await castApi.writeClipboardText(account.id);
    setCopied(true);
  }

  return (
    <section aria-labelledby="account-settings-title" className="flex flex-col gap-5">
      <h2 id="account-settings-title" className="text-label-sm font-semibold text-primary">Account</h2>
      <Field invalid={error !== null} className="max-w-100">
        <Field.Label>Name</Field.Label>
        <TextField value={account.name} onValueChange={(name) => void handleRename(name)} commitOn="blur" maxLength={MAX_ACCOUNT_NAME} autoComplete="off" spellCheck={false} />
        {error ? <Field.Error>{error}</Field.Error> : <Field.Hint>Shown to other people in a session.</Field.Hint>}
      </Field>
      <div role="group" aria-label="ID" className="flex flex-col gap-1">
        <Label.md tone="secondary">ID</Label.md>
        <div className="flex items-center gap-3">
          <output className="text-label-md tabular-nums text-primary select-text">{account.id}</output>
          <Button size="md" onClick={() => void handleCopy()} onBlur={() => setCopied(false)}>{copied ? 'Copied' : 'Copy'}</Button>
        </div>
        <Body.sm tone="muted">Others can use it to invite you.</Body.sm>
      </div>
    </section>
  );
}
