import { ApplicationMenuButton, Button, ToggleGroup, WindowChrome } from '@lumacast/ui';
import { SidebarSimple, SquareHalfBottom } from '@phosphor-icons/react';
import { useSession } from '../state/context';
import { useFlux, useStore } from '../state/store';
import { shootPhotos } from '../state/view';

const PANELS = ['shoots', 'photos', 'inspector'] as const;

export function TitleBar() {
  const store = useStore(), session = useSession(), api = window.lumaflux;
  const prefs = useFlux((state) => state.prefs), any = useFlux(shootPhotos).length > 0;
  return <WindowChrome platform={api.platform === 'darwin' ? 'darwin' : api.platform === 'win32' ? 'win32' : 'linux'}>
    {api.platform === 'darwin' ? null : <WindowChrome.Start draggable><ApplicationMenuButton onOpen={(x, y) => api.showApplicationMenu(x, y)} /><WindowChrome.Title>LumaFlux</WindowChrome.Title></WindowChrome.Start>}
    <WindowChrome.Center />
    <WindowChrome.End>
      <ToggleGroup aria-label="Panels" value={PANELS.filter((panel) => prefs[panel])} onValueChange={(open) => session.setPrefs(Object.fromEntries(PANELS.map((panel) => [panel, open.includes(panel)])))}>
        <ToggleGroup.Icon value="shoots" size="md" label="Shoots" title="Shoots"><SidebarSimple /></ToggleGroup.Icon>
        <ToggleGroup.Icon value="photos" size="md" label="Photos" title="Photos"><SquareHalfBottom /></ToggleGroup.Icon>
        <ToggleGroup.Icon value="inspector" size="md" label="Property panel" title="Property panel"><SidebarSimple className="-scale-x-100" /></ToggleGroup.Icon>
      </ToggleGroup>
      <Button size="md" variant="primary" disabled={!any} onClick={() => store.set({ dialog: 'export' })}>Export</Button>
    </WindowChrome.End>
  </WindowChrome>;
}
