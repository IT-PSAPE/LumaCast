import type { Flag } from '@lumacast/photo-model';
import { Button, cn } from '@lumacast/ui';
import { Flag as FlagIcon, XCircle } from '@phosphor-icons/react';

/** Pick and reject. Pressing the one that is on takes it off. */
export function FlagButtons({
  flag,
  disabled,
  onFlag,
  small = false,
}: {
  flag: Flag | null;
  disabled?: boolean;
  onFlag: (flag: Flag | null) => void;
  /** Over a thumbnail; the keyboard uses P and X there. */ small?: boolean;
}) {
  const shared = { size: small ? 'sm' : 'lg', disabled, tabIndex: small ? -1 : 0 } as const;
  return (
    <div role="group" aria-label="Flag" className="flex items-center gap-1">
      <Button.Icon
        {...shared}
        label="Pick"
        title="Pick (P)"
        pressed={flag === 'pick'}
        className={cn(flag === 'pick' && 'bg-success-soft text-success hover:bg-success-soft')}
        onClick={() => onFlag(flag === 'pick' ? null : 'pick')}
      >
        <FlagIcon weight={flag === 'pick' ? 'fill' : undefined} />
      </Button.Icon>
      <Button.Icon
        {...shared}
        label="Reject"
        title="Reject (X)"
        pressed={flag === 'reject'}
        className={cn(flag === 'reject' && 'bg-error-soft text-error hover:bg-error-soft')}
        onClick={() => onFlag(flag === 'reject' ? null : 'reject')}
      >
        <XCircle weight={flag === 'reject' ? 'fill' : undefined} />
      </Button.Icon>
    </div>
  );
}
