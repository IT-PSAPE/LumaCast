import type { MenubarMenu } from '@lumacast/ui';
import { useNativeMenu } from '../features/chrome';
import { useStreamStudio } from './stream-studio-context';

/**
 * Installs the studio's application menu as the window's native menu (macOS) and routes its actions, while the
 * calling component is mounted and `enabled`. Only a whole-window app calls this; the menu model itself is always
 * available as `appMenus` from the studio context for a hamburger menu. Returns that model.
 */
export function useStreamApplicationMenu({ enabled = true }: { enabled?: boolean } = {}): MenubarMenu[] {
  const { api, platform, appMenus } = useStreamStudio();
  useNativeMenu({ api, platform, menus: appMenus, enabled });
  return appMenus;
}
