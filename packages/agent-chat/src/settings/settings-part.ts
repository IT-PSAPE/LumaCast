// Which part of the settings a button in the chat leads to. The settings load
// after the click, so the part waits here until it is on screen.

export type SettingsPart = 'folders';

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
