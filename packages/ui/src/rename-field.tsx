import { forwardRef, useImperativeHandle, useState, type ComponentType } from 'react';
import { cn } from './cn';
import { InlineRenameInput, type InlineRenameInputProps } from './inline-rename-input';

export type RenameFieldProps = {
  value: string;
  onValueChange: (next: string) => void;
  enabled?: boolean;
  className?: string;
  label?: string;
  /** The text field shown while renaming, for an app that adds to it. */
  Input?: ComponentType<Pick<InlineRenameInputProps, 'value' | 'label' | 'onCommit' | 'onCancel'>>;
};

export type RenameFieldHandle = {
  startEditing: () => void;
  stopEditing: () => void;
};

export const RenameField = forwardRef<RenameFieldHandle, RenameFieldProps>(function RenameField(
  { value, onValueChange, enabled = true, className, label = 'Name', Input = InlineRenameInput },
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
