import { ApplicationMenuButton, Button, SegmentedControl, ToggleGroup, WindowChrome } from '@lumacast/ui';
import { Gear, Images, PencilSimple, SidebarSimple, SquareHalfBottom, type Icon } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useSession } from '../state/context';
import { useFlux, useStore, type View } from '../state/store';
import { shootPhotos } from '../state/view';

const VIEWS: readonly { id: View; label: string; title: string; Icon: Icon }[] = [
  { id: 'library', label: 'Library', title: 'Library (G)', Icon: Images },
  { id: 'edit', label: 'Edit', title: 'Edit (E)', Icon: PencilSimple },
];
type Panel = 'shoots' | 'photos' | 'inspector';
const PANELS: Record<View, readonly { id: Panel; label: string; icon: ReactNode }[]> = {
  library: [{ id: 'shoots', label: 'shoots', icon: <SidebarSimple className="size-icon-md" /> }],
  edit: [
    { id: 'photos', label: 'photos', icon: <SquareHalfBottom className="size-icon-md" /> },
    { id: 'inspector', label: 'property panel', icon: <SidebarSimple className="size-icon-md" mirrored /> },
  ],
};

export function TitleBar() {
  const store = useStore();
  const session = useSession();
  const api = window.lumaflux;
  const view = useFlux((state) => state.view);
  const prefs = useFlux((state) => state.prefs);
  const any = useFlux(shootPhotos).length > 0;
  const panels = PANELS[view];
  return (
    <WindowChrome platform={api.platform === 'darwin' ? 'darwin' : api.platform === 'win32' ? 'win32' : 'linux'}>
      <WindowChrome.Start>
        {api.platform === 'darwin' ? null : <ApplicationMenuButton onOpen={(x, y) => api.showApplicationMenu(x, y)} />}
        <SegmentedControl
          label="Views"
          value={view}
          onValueChange={(next) => (next === 'edit' ? session.showEdit() : session.showLibrary())}
        >
          {VIEWS.map(({ id, label, title, Icon }) => (
            <SegmentedControl.Label key={id} value={id} title={title} disabled={id === 'edit' && !any} className="gap-1.5">
              <Icon className="size-icon-md" aria-hidden="true" />
              {label}
            </SegmentedControl.Label>
          ))}
        </SegmentedControl>
      </WindowChrome.Start>
      <WindowChrome.Center />
      <WindowChrome.End>
        <ToggleGroup
          aria-label="Panels"
          value={panels.filter(({ id }) => prefs[id]).map(({ id }) => id)}
          onValueChange={(open) => session.setPrefs(Object.fromEntries(panels.map(({ id }) => [id, open.includes(id)])))}
        >
          {panels.map(({ id, label, icon }) => {
            const words = `${prefs[id] ? 'Hide' : 'Show'} ${label}`;
            return (
              <ToggleGroup.Icon key={id} value={id} label={words} title={words}>
                {icon}
              </ToggleGroup.Icon>
            );
          })}
        </ToggleGroup>
        <Button variant="primary" disabled={!any} onClick={() => store.set({ dialog: 'export' })}>
          Export
        </Button>
        <Button.Icon label="Settings" title="Settings" onClick={() => session.openSettings()}>
          <Gear />
        </Button.Icon>
      </WindowChrome.End>
    </WindowChrome>
  );
}
