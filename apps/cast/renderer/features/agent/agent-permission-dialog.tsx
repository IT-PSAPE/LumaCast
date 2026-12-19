// The consent surface for an agent action the permission matrix marked `ask`,
// and the only place the show-safety interlock becomes visible.
//
// Prompts are driven by a module-level queue rather than component state:
// requests arrive from the dispatcher's async loop, not from a React event, and
// more than one can be outstanding while the user is still reading the first.
// The queue shows them one at a time in arrival order.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { ActionRiskClass } from '@lumacast/commands';
import { describeAgentPrincipal } from '@lumacast/protocol';
import { getQueue, popAgentPermission, subscribe, type AgentPermissionAnswer } from './permission-queue';
import { Modal, Button, cn } from '@lumacast/ui';
import { isPlainAgentKey, useAgentButtonKeys } from './agent-keyboard';

export { denyAllAgentPermissionPrompts, requestAgentPermission, type AgentPermissionAnswer, type AgentPermissionPrompt } from './permission-queue';

const RISK_LABELS: Record<ActionRiskClass, string> = {
  read: 'Read',
  write: 'Write',
  destructive: 'Destructive',
  broadcast: 'Broadcast',
  filesystem: 'Filesystem',
};

function isSevere(risk: ActionRiskClass): boolean {
  return risk === 'destructive' || risk === 'broadcast';
}

const MAX_PARAM_LENGTH = 160;

interface ParamField {
  key: string;
  /** Clipped for the row; the untruncated text stays on the row's `title`. */
  display: string;
  full: string;
}

function paramEntries(params: unknown): ParamField[] {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return [];
  return Object.entries(params as Record<string, unknown>).map(([key, value]) => {
    const full = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
    return { key, full, display: full.length > MAX_PARAM_LENGTH ? `${full.slice(0, MAX_PARAM_LENGTH)}…` : full };
  });
}

export function AgentPermissionDialog() {
  const entries = useSyncExternalStore(subscribe, getQueue, getQueue);
  const current = entries[0] ?? null;
  const denyRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const buttonKeys = useAgentButtonKeys(current?.prompt);

  const answer = useCallback((value: AgentPermissionAnswer) => {
    if (current) popAgentPermission(value, current.prompt);
  }, [current]);

  const hasPrompt = current !== null;
  // Each prompt starts on Deny. A permission requires a fresh activation of
  // the focused Allow button, including when another prompt is already queued.
  useEffect(() => { if (current) denyRef.current?.focus(); }, [current]);

  useEffect(() => {
    if (!hasPrompt) return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape' || !isPlainAgentKey(event)) return;
      const owner = event.target instanceof Element ? event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') : null;
      if (owner && !owner.contains(contentRef.current)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) answer('deny');
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [answer, hasPrompt, current]);

  if (!current) return null;

  const { prompt } = current;
  const fields = paramEntries(prompt.params);

  return (
    <Modal open onClose={() => answer('deny')} dismissible={false} size="sm" initialFocus={denyRef}><Modal.Header><Modal.Title>{prompt.title}</Modal.Title></Modal.Header>
      <div ref={contentRef} data-shortcut-id={prompt.requestId} data-ui-region="agent-permission-dialog" className="flex min-h-0 flex-1 flex-col" {...buttonKeys}>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
          <span
            className={cn(
              'inline-block rounded-control bg-tertiary px-2 py-0.5 text-label-sm',
              isSevere(prompt.risk) ? 'text-error' : 'text-secondary',
            )}
          >
            {RISK_LABELS[prompt.risk]}
          </span>
          <div className="text-body-sm text-secondary">{describeAgentPrincipal(prompt.principal)}</div>
          {prompt.interlock ? <div role="alert" className="text-body-sm text-error">An output is live.</div> : null}
          {fields.length > 0 ? (
            <dl className="m-0 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-body-sm">
              {fields.map((field) => (
                <div key={field.key} className="contents">
                  <dt className="truncate text-tertiary">{field.key}</dt>
                  <dd className="m-0 truncate text-primary" title={field.full}>{field.display}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-primary px-4 py-3">
          <Button ref={denyRef} variant="ghost" onClick={() => answer('deny')}>Deny</Button>
          {prompt.interlock || prompt.allowAlways === false ? null : (
            <Button variant="default" onClick={() => answer('always-allow')}>
              {`Always allow ${prompt.risk}`}
            </Button>
          )}
          <Button
            variant={isSevere(prompt.risk) ? 'danger' : 'primary'}
            onClick={() => answer('allow-once')}
          >
            Allow once
          </Button>
        </div>
      </div>
    </Modal>
  );
}
