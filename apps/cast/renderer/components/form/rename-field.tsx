import { forwardRef, useImperativeHandle, useState } from 'react';
import { cn, InlineRenameInput } from '@lumacast/ui';

type RenameFieldProps = {
  value: string;
  onValueChange: (next: string) => void;
  enabled?: boolean;
  className?: string;
  label?: string;
};

export type RenameFieldHandle = {
  startEditing: () => void;
  stopEditing: () => void;
};

export const RenameField = forwardRef<RenameFieldHandle, RenameFieldProps>(function RenameField(
  { value, onValueChange, enabled = true, className, label = 'Name' },
  forwardedRef,
) {
  const [isEditing, setIsEditing] = useState(false);

  useImperativeHandle(forwardedRef, () => ({
    startEditing: () => { if (enabled) setIsEditing(true); },
    stopEditing: () => setIsEditing(false),
  }), [enabled]);

  return (
    <span
      data-rename-field={isEditing ? undefined : 'display'}
      title={isEditing ? undefined : value}
      className={cn('block w-full min-w-0 truncate text-left', enabled ? 'cursor-pointer' : 'cursor-default', className)}
      onDoubleClick={(event) => {
        if (!enabled || isEditing) return;
        event.stopPropagation();
        event.preventDefault();
        setIsEditing(true);
      }}
    >
      {isEditing ? (
        <InlineRenameInput
          value={value}
          label={label}
          onCommit={(next) => {
            setIsEditing(false);
            if (next && next !== value) onValueChange(next);
          }}
          onCancel={() => setIsEditing(false)}
        />
      ) : value}
    </span>
  );
});
