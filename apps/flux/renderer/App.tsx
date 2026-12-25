import { Toaster, useToast } from '@lumacast/ui';
import { useEffect, useMemo, useState } from 'react';
import { AssistantChat, AssistantProvider, useAssistantOpen } from './assistant';
import { Dialogs } from './dialogs/Dialogs';
import { Edit } from './shell/Edit';
import { Library } from './shell/Library';
import { DropOverlay } from './shell/DropOverlay';
import { EmptyScreen } from './shell/EmptyScreen';
import { StatusBar } from './shell/StatusBar';
import { TitleBar } from './shell/TitleBar';
import { useCommands } from './shell/use-commands';
import { SessionContext } from './state/context';
import { readPrefs } from './state/prefs';
import { createSession } from './state/session';
import { createStore, firstState, StoreContext, useFlux } from './state/store';
import { importProgress } from './state/view';

export function App() {
  const { toast, dismiss } = useToast();
  const [store] = useState(() => createStore(firstState(readPrefs())));
  const session = useMemo(
    () =>
      createSession({
        store,
        api: window.lumaflux,
        notify: ({ id, title, description, tone, action }) => {
          toast({ id, title, description, tone, action, duration: action ? 10_000 : 6_000 });
        },
        dismiss,
      }),
    [store, toast, dismiss],
  );
  useEffect(() => session.start(), [session]);
  return (
    <StoreContext.Provider value={store}>
      <SessionContext.Provider value={session}>
        <AssistantProvider>
          <Window />
        </AssistantProvider>
      </SessionContext.Provider>
    </StoreContext.Provider>
  );
}

/** Short messages, beside the chat while that is open. */
function Messages() {
  const beside = useAssistantOpen();
  return (
    <Toaster
      position="bottom-right"
      className={beside ? 'right-[calc(var(--spacing-width-lg)+var(--spacing)*6)] bottom-10' : 'bottom-10'}
    />
  );
}

function Window() {
  useCommands();
  const view = useFlux((state) => state.view);
  const empty = useFlux((state) => state.ready && !state.shoots.length && !importProgress(state));
  return (
    <div className="group/window flex h-screen min-h-0 flex-col overflow-hidden bg-primary text-primary">
      <TitleBar />
      {empty ? <EmptyScreen /> : view === 'edit' ? <Edit /> : <Library />}
      <StatusBar />
      <Dialogs />
      <AssistantChat />
      <Messages />
      <DropOverlay />
    </div>
  );
}
