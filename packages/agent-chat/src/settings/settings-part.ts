/** The parts of the assistant's settings, for an app that gives each a page of its own. */
export type SettingsPart = 'providers' | 'chat' | 'permissions' | 'folders' | 'apps';

// Which part a button in the chat leads to. The settings load after the click,
// so it waits here until that part is on screen.

let asked: SettingsPart | null = null;

export function askForPart(part: SettingsPart | null): void {
  asked = part;
}

/** Whether the settings were opened for this part. True once. */
export function takeAskedPart(part: SettingsPart): boolean {
  if (asked !== part) return false;
  asked = null;
  return true;
}
