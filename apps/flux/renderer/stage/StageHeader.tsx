import { ArrowUUpLeft, ArrowUUpRight, Button, DropdownMenu, Label, Rating } from '@lumacast/ui';
import { SquareSplitHorizontal } from '@phosphor-icons/react';
import { FlagButtons } from '../photos/Flags';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { activePhoto } from '../state/view';
import { keys } from '../shortcuts';

export function StageHeader() {
  const store = useStore(), session = useSession();
  const photo = useFlux(activePhoto), zoom = useFlux((state) => state.zoom), compare = useFlux((state) => state.compare), history = useFlux((state) => state.history), tool = useFlux((state) => state.tool);
  const scale = (value: number) => () => store.set((state) => ({ zoom: { x: 0.5, y: 0.5, ...(state.zoom === 'fit' ? {} : state.zoom), scale: value } }));
  return <header className="grid h-toolbar-sm shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-b border-secondary px-3">
    <Label.sm tone="secondary" className="min-w-0 truncate" title={photo?.name}>{photo?.name}</Label.sm>
    <div className="flex items-center gap-3">
      <FlagButtons flag={photo?.flag ?? null} disabled={!photo} onFlag={(flag) => void session.mark({ flag })} />
      <Rating label="Stars" className="*:size-7" value={photo?.rating ?? 0} disabled={!photo} tabbable={false} onValueChange={(rating) => void session.mark({ rating })} />
    </div>
    <div className="flex items-center justify-end gap-1">
      <Button.Icon label="Compare with the original" title="Before (\)" pressed={compare} disabled={!photo} onClick={() => store.set({ compare: !compare })}><SquareSplitHorizontal /></Button.Icon>
      <Button.Icon label="Undo" title={history.undo ? `Undo ${history.undo} (${keys('mod+Z')})` : 'Undo'} disabled={!history.undo} onClick={() => void session.travel('undo')}><ArrowUUpLeft /></Button.Icon>
      <Button.Icon label="Redo" title={history.redo ? `Redo ${history.redo} (${keys('mod+shift+Z')})` : 'Redo'} disabled={!history.redo} onClick={() => void session.travel('redo')}><ArrowUUpRight /></Button.Icon>
      <DropdownMenu align="end" label="Zoom" disabled={!photo || tool === 'crop'}
        trigger={<Button className="w-15 tabular-nums">{zoom === 'fit' || tool === 'crop' ? 'Fit' : `${Math.round(zoom.scale * 100)}%`}</Button>}
        entries={[
          { id: 'fit', label: 'Fit', checked: zoom === 'fit', onSelect: () => store.set({ zoom: 'fit' }) },
          { id: 'full', label: '100%', shortcut: 'Z', checked: zoom !== 'fit' && zoom.scale === 1, onSelect: scale(1) },
          { id: 'double', label: '200%', checked: zoom !== 'fit' && zoom.scale === 2, onSelect: scale(2) },
        ]} />
    </div>
  </header>;
}
