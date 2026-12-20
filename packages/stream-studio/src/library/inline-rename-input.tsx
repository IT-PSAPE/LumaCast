import { InlineRenameInput as NameInput, type InlineRenameInputProps } from '@lumacast/ui';

/** Scene and source names are limited to 120 characters by the project model. */
export function InlineRenameInput(props: InlineRenameInputProps) {
  return <NameInput maxLength={120} {...props} />;
}
