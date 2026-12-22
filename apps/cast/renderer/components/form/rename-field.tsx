import { forwardRef, useImperativeHandle, useState } from 'react';
import { cn, InlineRenameInput } from '@lumacast/ui';
import { RenameInput } from './rename-input';

type RenameFieldProps = {
  value: string;
  onValueChange: (next: string) => void;
  enabled?: boolean;
  className?: string;
  label?: string;
  /** False for names kept outside the project, such as outputs and chats. */
  inProject?: boolean;
};

export type RenameFieldHandle = {
  startEditing: () => void;
  stopEditing: () => void;
};

export const RenameField = forwardRef<RenameFieldHandle, RenameFieldProps>(function RenameField(
  { value, onValueChange, enabled = true, className, label = 'Name', inProject = true },
  forwardedRef,
) {
  const [isEditing, setIsEditing] = useState(false);
  const Input = inProject ? RenameInput : InlineRenameInput;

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
        <Input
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
