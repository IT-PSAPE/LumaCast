import { Button, EmptyState, Plus } from '@lumacast/ui';
import { FileArchive } from '@phosphor-icons/react';

export function EmptyScreen({ archive, onOpen }: { archive: boolean; onOpen: () => void }) {
  return <EmptyState.Root fill>
    <EmptyState.Icon className="*:size-6">{archive ? <FileArchive aria-hidden="true" /> : <Plus aria-hidden="true" />}</EmptyState.Icon>
    <EmptyState.Title className="max-w-none text-heading-md font-medium">{archive ? 'Drop files to archive' : 'Drop files to convert'}</EmptyState.Title>
    <EmptyState.Description>{archive ? 'Any type of file.' : 'Video, pictures, sound, PDFs or data. Everything stays on your computer.'}</EmptyState.Description>
    <EmptyState.Action><Button variant="primary" onClick={onOpen}>{archive ? 'Add Files' : 'Open Files'}</Button></EmptyState.Action>
  </EmptyState.Root>;
}
