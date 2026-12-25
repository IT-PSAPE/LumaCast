import { ResizeHandle } from '@lumacast/ui';
import { memo } from 'react';
import { Inspector } from '../inspector/Inspector';
import { Rail } from '../photos/Rail';
import { Stage } from '../stage/Stage';
import { StageHeader } from '../stage/StageHeader';
import { useSession } from '../state/context';
import { limits } from '../state/prefs';
import { useFlux } from '../state/store';
import { awayShoot } from '../state/view';
import { AwayShoot } from './AwayShoot';

/** For working on the chosen photos: one on the stage, the others in the rail. */
export const Edit = memo(function Edit() {
  const session = useSession();
  const prefs = useFlux((state) => state.prefs);
  const away = useFlux(awayShoot);
  return (
    <main className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <StageHeader />
        {away ? <AwayShoot {...away} /> : <Stage />}
        {prefs.photos && !away ? (
          <>
            <ResizeHandle
              orientation="vertical"
              variant="hairline"
              label="Photos height"
              reverse
              value={prefs.railHeight}
              min={limits.railHeight.min}
              max={limits.railHeight.max}
              onValueChange={(railHeight) => session.setPrefs({ railHeight })}
              onReset={() => session.setPrefs({ railHeight: limits.railHeight.fallback })}
            />
            <div className="max-h-[40%] shrink-0" style={{ height: prefs.railHeight }}>
              <Rail />
            </div>
          </>
        ) : null}
      </div>
      {prefs.inspector ? (
        <div className="min-h-0 w-80 shrink-0 border-l border-secondary">
          <Inspector />
        </div>
      ) : null}
    </main>
  );
});
