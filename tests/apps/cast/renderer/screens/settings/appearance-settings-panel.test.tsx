import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ setThemeMode: vi.fn() }));
vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', () => ({
  useTheme: () => ({ state: { themeMode: 'dark' }, actions: { setThemeMode: mocks.setThemeMode } }),
}));

import { AppearanceSettingsPanel } from '../../../../../../apps/cast/renderer/screens/settings/appearance-settings-panel';

afterEach(cleanup);

it('offers the three themes as one choice and saves the one picked', () => {
  render(<AppearanceSettingsPanel />);
  expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
  expect(screen.getAllByRole('radio').map((radio) => (radio as HTMLInputElement).checked)).toEqual([false, true, false]);
  expect(screen.getByRole('radio', { name: 'System' })).toHaveAccessibleDescription('Matches your computer');
  fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
  expect(mocks.setThemeMode).toHaveBeenCalledWith('light');
});
