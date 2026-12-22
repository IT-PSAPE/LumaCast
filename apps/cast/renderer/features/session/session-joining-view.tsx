import type { SessionState } from '@lumacast/protocol';
import { Button, Modal, Spinner } from '@lumacast/ui';
import { castApi } from '@renderer/runtime/cast-gateway';
import { NamedLine, SessionError } from './session-parts';
import { formatSessionCode } from './session-text';
import { useSessionAction } from './use-session-action';

export function SessionJoiningView({ session }: { session: Extract<SessionState, { phase: 'joining' }> }) {
  const { pending, error, run } = useSessionAction();
  const { code, hostName, stage } = session;
  const progress = stage === 'copying' ? 'Copying the project…' : code ? 'Waiting for the host…' : 'Connecting to the host…';
  return (
    <>
      <Modal.Body className="overflow-y-auto">
        <div className="flex flex-col items-center gap-4 px-4 py-8 text-center">
          {code && stage === 'waiting' ? (
            <>
              <output aria-label="Join code" className="text-heading-lg tabular-nums text-primary">{formatSessionCode(code)}</output>
              <p className="max-w-full text-body-md text-secondary"><NamedLine name={hostName} after=" should see the same code." /></p>
            </>
          ) : null}
          <p role="status" className="flex items-center gap-2 text-body-sm text-secondary"><Spinner size="sm" />{progress}</p>
        </div>
        <SessionError message={error} />
      </Modal.Body>
      <Modal.Footer>
        <Button disabled={pending !== null} onClick={() => run('cancel', () => castApi.sessionLeave())}>
          {pending ? 'Cancelling…' : 'Cancel'}
        </Button>
      </Modal.Footer>
    </>
  );
}
