import { EmptyState } from '@lumacast/ui';
import { Folder } from '@phosphor-icons/react';
import { plural } from '../../shared/text';
import type { Away } from '../state/view';

/** In place of the photos when a whole shoot is out of reach. The photos come back by themselves. */
export function AwayShoot({ count, folder }: Away) {
  return (
    <EmptyState.Root fill>
      <EmptyState.Icon>
        <Folder className="size-10" />
      </EmptyState.Icon>
      <EmptyState.Title>{plural(count)} can’t be found</EmptyState.Title>
      <EmptyState.Description className="max-w-2xl select-text">{folder}</EmptyState.Description>
      <EmptyState.Description className="max-w-none">Connect the drive or put the folder back.</EmptyState.Description>
    </EmptyState.Root>
  );
}
