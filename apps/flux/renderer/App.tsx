import { ResizeHandle, Toaster, useToast } from '@lumacast/ui';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AutoPopover } from './dialogs/AutoPopover';
import { Dialogs } from './dialogs/Dialogs';
import { Inspector } from './inspector/Inspector';
import { PhotosPanel } from './photos/PhotosPanel';
import { DropOverlay } from './shell/DropOverlay';
import { EmptyScreen } from './shell/EmptyScreen';
import { ShootsPanel } from './shell/ShootsPanel';
import { StatusBar } from './shell/StatusBar';
import { TitleBar } from './shell/TitleBar';
import { useCommands } from './shell/use-commands';
import { Stage } from './stage/Stage';
import { SessionContext, useSession } from './state/context';
import { limits, readPrefs } from './state/prefs';
import { createSession } from './state/session';
import { createStore, firstState, StoreContext, useStore } from './state/store';

export function App() {
  const { toast } = useToast();
  const [store] = useState(() => createStore(firstState(readPrefs())));
  const session = useMemo(() => createSession({
    store, api: window.lumaflux,
    notify: ({ title, description, tone, action }) => { toast({ title, description, tone, action, duration: action ? 10_000 : 6_000 }); },
  }), [store, toast]);
  useEffect(() => session.start(), [session]);
  return <StoreContext.Provider value={store}><SessionContext.Provider value={session}><Window /></SessionContext.Provider></StoreContext.Provider>;
}

function Window() {
  const store = useStore(), session = useSession();
  useCommands();
  const { ready, shoots, importing, prefs, grid } = useSyncExternalStore(store.subscribe, store.get);
  const empty = ready && !shoots.length && !importing;
  return <div className="flex h-screen min-h-0 flex-col overflow-hidden bg-primary text-primary">
    <TitleBar />
    {empty ? <EmptyScreen /> : <main className="flex min-h-0 flex-1">
      {prefs.shoots ? <>
        <div className="min-h-0 shrink-0" style={{ width: prefs.shootsWidth }}><ShootsPanel /></div>
        <ResizeHandle orientation="horizontal" variant="hairline" label="Shoots width" value={prefs.shootsWidth} min={limits.shootsWidth.min} max={limits.shootsWidth.max}
          onValueChange={(shootsWidth) => session.setPrefs({ shootsWidth })} onReset={() => session.setPrefs({ shootsWidth: limits.shootsWidth.fallback })} />
      </> : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {grid ? <PhotosPanel whole actions={<AutoPopover />} /> : <>
          <Stage />
          {prefs.photos ? <>
            <ResizeHandle orientation="vertical" variant="hairline" label="Photos height" reverse value={prefs.photosHeight} min={limits.photosHeight.min} max={limits.photosHeight.max}
              onValueChange={(photosHeight) => session.setPrefs({ photosHeight })} onReset={() => session.setPrefs({ photosHeight: limits.photosHeight.fallback })} />
            <div className="max-h-[60%] shrink-0" style={{ height: prefs.photosHeight }}><PhotosPanel whole={false} actions={<AutoPopover />} /></div>
          </> : null}
        </>}
      </div>
      {prefs.inspector ? <div className="min-h-0 w-75 shrink-0 border-l border-secondary"><Inspector /></div> : null}
    </main>}
    <StatusBar />
    <Dialogs />
    <Toaster position="bottom-right" className="bottom-10" />
    <DropOverlay />
  </div>;
}
