import { Button, DotsThree, DropdownMenu, Label } from '@lumacast/ui';
import { SquareSplitHorizontal } from '@phosphor-icons/react';
import { editsMenu } from '../photos/menu';
import { UndoButtons } from '../photos/UndoButtons';
import { keys } from '../shortcuts';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { activePhoto } from '../state/view';

/** The photo on the stage in Edit, and what can be done with its edits. Flags and stars are for Library; their keys work here too. */
export function StageHeader() {
  const store = useStore();
  const session = useSession();
  const photo = useFlux(activePhoto);
  const zoom = useFlux((state) => state.zoom);
  const compare = useFlux((state) => state.compare);
  const tool = useFlux((state) => state.tool);
  const copied = useFlux((state) => state.copied);
  const scale = (value: number) => () =>
    store.set((state) => ({ zoom: { x: 0.5, y: 0.5, ...(state.zoom === 'fit' ? {} : state.zoom), scale: value } }));
  return (
    <header className="flex h-toolbar-sm shrink-0 items-center justify-between gap-3 border-b border-secondary px-3">
      <Label.sm tone="secondary" className="min-w-0 truncate" title={photo?.name}>
        {photo?.name}
      </Label.sm>
      <div className="flex items-center gap-1">
        <Button.Icon
          label="Compare with the original"
          title="Before (\)"
          pressed={compare}
          disabled={!photo}
          onClick={() => store.set({ compare: !compare })}
        >
          <SquareSplitHorizontal />
        </Button.Icon>
        <UndoButtons />
        <DropdownMenu
          align="end"
          label="Zoom"
          disabled={!photo || tool === 'crop'}
          trigger={
            <Button className="w-15 tabular-nums">{zoom === 'fit' || tool === 'crop' ? 'Fit' : `${Math.round(zoom.scale * 100)}%`}</Button>
          }
          entries={[
            { id: 'fit', label: 'Fit', shortcut: keys('mod+0'), checked: zoom === 'fit', onSelect: () => store.set({ zoom: 'fit' }) },
            { id: 'full', label: '100%', shortcut: 'Z', checked: zoom !== 'fit' && zoom.scale === 1, onSelect: scale(1) },
            { id: 'double', label: '200%', checked: zoom !== 'fit' && zoom.scale === 2, onSelect: scale(2) },
          ]}
        />
        <DropdownMenu
          align="end"
          label="Edits"
          disabled={!photo}
          trigger={
            <Button.Icon label="Edits" title="Copy, paste, reset">
              <DotsThree weight="bold" />
            </Button.Icon>
          }
          entries={editsMenu(copied, session)}
        />
      </div>
    </header>
  );
}
