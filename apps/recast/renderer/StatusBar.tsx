import { Button, Tooltip } from '@lumacast/ui';
import { CheckCircle, FolderOpen, Info, WarningCircle } from '@phosphor-icons/react';
import { Bar, Space } from './Bar';
import type { Status, StatusAction } from './status';
import type { Run } from './store';
import { useWideWindow } from './use-media';

const icons = {
  done: <CheckCircle aria-hidden="true" weight="fill" className="size-icon-lg shrink-0 text-success" />,
  stopped: <Info aria-hidden="true" weight="fill" className="size-icon-lg shrink-0 text-tertiary" />,
  problem: <WarningCircle aria-hidden="true" weight="fill" className="size-icon-lg shrink-0 text-warning" />,
};

/** The bar from the start of an export until the person goes back to editing. */
export function StatusBar({ run, status, waiting, onAction }: { run: Run; status: Status; /** Files are being read, so no new export can start. */ waiting: boolean; onAction: (action: StatusAction) => void }) {
  const wide = useWideWindow();
  const ended = run.phase === 'ended';

  return <Bar label="Export">
    {ended ? null : <div role="progressbar" aria-label="Export" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(run.fraction * 100)}
      className="absolute inset-x-0 -top-px h-0.75 overflow-hidden">
      <div className="h-full origin-left bg-(--color-brand) transition-transform duration-300 ease-linear motion-reduce:transition-none"
        style={{ transform: `scaleX(${run.fraction})` }} />
    </div>}
    {status.icon ? icons[status.icon] : null}
    <div className={wide ? 'flex min-w-0 items-baseline gap-3' : 'flex min-w-0 flex-col'}>
      <span className="min-w-0 max-w-full truncate text-label-md" title={status.title}>{status.title}</span>
      <span className="min-w-0 max-w-full truncate text-body-md tabular-nums text-tertiary" title={status.text}>{status.text}</span>
    </div>
    <Space />
    {status.actions.map(({ action, label, disabled }, index) => {
      const primary = ended && index === status.actions.length - 1;
        const press = () => onAction(action);
      return action === 'show' && !wide
        ? <Tooltip key={action} content={label}><Button.Icon label={label} variant={primary ? 'primary' : 'default'} onClick={press}>
          <FolderOpen aria-hidden="true" />
        </Button.Icon></Tooltip>
        : <Button key={action} className="shrink-0" variant={primary ? 'primary' : 'default'} disabled={disabled || (waiting && (action === 'again' || action === 'folder' || action === 'rest'))} onClick={press}>{label}</Button>;
    })}
  </Bar>;
}
