import { Panel, ResizeHandle } from '@lumacast/ui';
import { AutoPopover } from '../dialogs/AutoPopover';
import { LibraryHeader } from '../photos/LibraryHeader';
import { LoupeBar } from '../photos/LoupeBar';
import { Tiles } from '../photos/Tiles';
import { Stage } from '../stage/Stage';
import { useSession } from '../state/context';
import { limits } from '../state/prefs';
import { useFlux } from '../state/store';
import { ShootsPanel } from './ShootsPanel';

/** For choosing: the shoots, and the photos of one as a grid or one at a time. */
export function Library() {
  const session = useSession(), prefs = useFlux((state) => state.prefs), grid = useFlux((state) => state.grid);
  const list = useFlux(({ shoot, filter, stars, sort }) => `${shoot}/${filter}/${stars?.how}${stars?.stars}/${sort}`);
  return <main className="flex min-h-0 flex-1">
    {prefs.shoots ? <>
      <div className="min-h-0 shrink-0" style={{ width: prefs.shootsWidth }}><ShootsPanel /></div>
      <ResizeHandle orientation="horizontal" variant="hairline" label="Shoots width" value={prefs.shootsWidth} min={limits.shootsWidth.min} max={limits.shootsWidth.max}
        onValueChange={(shootsWidth) => session.setPrefs({ shootsWidth })} onReset={() => session.setPrefs({ shootsWidth: limits.shootsWidth.fallback })} />
    </> : null}
    <Panel aria-label="Photos" className="flex-1">
      <LibraryHeader actions={<AutoPopover />} />
      {grid ? <Panel.Body><Tiles rows list={list} onOpen={() => session.showEdit()} /></Panel.Body> : <><Stage onOpen={() => session.showEdit()} /><LoupeBar /></>}
    </Panel>
  </main>;
}
