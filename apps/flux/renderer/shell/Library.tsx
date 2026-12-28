import { Panel, ResizeHandle } from '@lumacast/ui';
import { memo, useCallback } from 'react';
import { AutoPopover } from '../dialogs/AutoPopover';
import { LibraryHeader } from '../photos/LibraryHeader';
import { LoupeBar } from '../photos/LoupeBar';
import { Tiles } from '../photos/Tiles';
import { Stage, StageAhead } from '../stage/Stage';
import { useSession } from '../state/context';
import { limits } from '../state/prefs';
import { useFlux } from '../state/store';
import { awayShoot } from '../state/view';
import { AwayShoot } from './AwayShoot';
import { ShootsPanel } from './ShootsPanel';

/** For choosing: the shoots, and the photos of one as a grid or one at a time. */
export const Library = memo(function Library() {
  const session = useSession();
  const prefs = useFlux((state) => state.prefs);
  const grid = useFlux((state) => state.grid);
  const list = useFlux(({ shoot, filter, least, sort }) => `${shoot}/${filter}${filter === 'starred' ? least : ''}/${sort}`);
  const away = useFlux(awayShoot);
  const edit = useCallback(() => session.showEdit(), [session]);
  return (
    <main className="flex min-h-0 flex-1">
      {prefs.shoots ? (
        <>
          <div className="min-h-0 shrink-0" style={{ width: prefs.shootsWidth }}>
            <ShootsPanel />
          </div>
          <ResizeHandle
            orientation="horizontal"
            variant="hairline"
            label="Shoots width"
            value={prefs.shootsWidth}
            min={limits.shootsWidth.min}
            max={limits.shootsWidth.max}
            onValueChange={(shootsWidth) => session.setPrefs({ shootsWidth })}
            onReset={() => session.setPrefs({ shootsWidth: limits.shootsWidth.fallback })}
          />
        </>
      ) : null}
      <Panel aria-label="Photos" className="flex-1">
        <LibraryHeader actions={<AutoPopover />} />
        {away ? (
          <AwayShoot {...away} />
        ) : grid ? (
          <Panel.Body>
            <Tiles rows list={list} onOpen={edit} />
            <StageAhead />
          </Panel.Body>
        ) : (
          <>
            <Stage onOpen={edit} />
            <LoupeBar />
          </>
        )}
      </Panel>
    </main>
  );
});
