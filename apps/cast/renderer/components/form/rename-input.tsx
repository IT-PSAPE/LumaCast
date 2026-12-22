import { useState } from 'react';
import { InlineRenameInput, type InlineRenameInputProps } from '@lumacast/ui';
import { isProjectOpen, useOpenProject, useUnsavedWork } from '../../contexts/use-project-switch';

/** The inline name field for things saved in the project. A name still being typed does not follow into another one. */
export function RenameInput({ onCommit, onCancel, ...props }: InlineRenameInputProps) {
  const [begunOn] = useState(useOpenProject());
  const [isChanged, setIsChanged] = useState(false);
  useUnsavedWork(isChanged);
  return (
    <span className="contents" onInput={() => setIsChanged(true)}>
      <InlineRenameInput {...props} onCancel={onCancel} onCommit={(name) => (isProjectOpen(begunOn) ? onCommit(name) : onCancel())} />
    </span>
  );
}
