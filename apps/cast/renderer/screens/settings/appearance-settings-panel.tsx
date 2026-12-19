import { Monitor, Moon, Sun } from '@phosphor-icons/react';
import { useTheme } from '../../contexts/app-context';
import { ThemeCard } from './theme-card';

const THEMES = [
  { mode: 'light', title: 'Light', description: 'Always light', Icon: Sun },
  { mode: 'dark', title: 'Dark', description: 'Always dark', Icon: Moon },
  { mode: 'system', title: 'System', description: 'Matches your computer', Icon: Monitor },
] as const;

export function AppearanceSettingsPanel() {
  const { state: { themeMode }, actions: { setThemeMode } } = useTheme();
  return (
    <div role="radiogroup" aria-labelledby="theme-settings-title" className="flex flex-col gap-3">
      <h2 id="theme-settings-title" className="text-label-sm font-semibold text-primary">Theme</h2>
      {THEMES.map((theme) => <ThemeCard key={theme.mode} {...theme} name="theme" selected={themeMode === theme.mode} onSelect={setThemeMode} />)}
    </div>
  );
}
