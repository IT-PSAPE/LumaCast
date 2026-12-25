import { forwardRef } from 'react';
import { RenameField as UiRenameField, type RenameFieldHandle, type RenameFieldProps as UiRenameFieldProps } from '@lumacast/ui';
import { RenameInput } from './rename-input';

export type { RenameFieldHandle } from '@lumacast/ui';

type RenameFieldProps = Omit<UiRenameFieldProps, 'Input'> & {
  /** False for names kept outside the project, such as outputs. */
  inProject?: boolean;
};

export const RenameField = forwardRef<RenameFieldHandle, RenameFieldProps>(function RenameField({ inProject = true, ...props }, ref) {
  return <UiRenameField ref={ref} {...props} {...(inProject ? { Input: RenameInput } : {})} />;
});
