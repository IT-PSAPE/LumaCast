import { SESSION_ROLES, type SessionRole } from '@lumacast/protocol';
import { Button, CaretDown, DropdownMenu, cn } from '@lumacast/ui';
import { sessionRoleLabel } from '../../contexts/session/session-store';
import { accessText } from './session-text';

/** Which live controls somebody has: none, some or all of them. */
export function SessionAccess({ label, value, onChange, isRoleDisabled, disabled, className }: {
  label: string;
  value: readonly SessionRole[];
  onChange: (value: SessionRole[]) => void;
  isRoleDisabled?: (role: SessionRole) => boolean;
  disabled?: boolean;
  className?: string;
}) {
  const text = accessText(value);
  return (
    <DropdownMenu
      label={label}
      matchTriggerWidth
      disabled={disabled}
      trigger={(
        <Button size="md" label={`${label}: ${text}`} className={cn('min-w-0 justify-between gap-2', className)}>
          <span className="truncate">{text}</span>
          <CaretDown aria-hidden="true" className="size-icon-sm shrink-0 text-tertiary" />
        </Button>
      )}
      entries={SESSION_ROLES.map((role) => ({
        id: role,
        label: sessionRoleLabel(role),
        checked: value.includes(role),
        closeOnSelect: false,
        disabled: isRoleDisabled?.(role),
        onSelect: () => onChange(SESSION_ROLES.filter((entry) => (entry === role ? !value.includes(role) : value.includes(entry)))),
      }))}
    />
  );
}
