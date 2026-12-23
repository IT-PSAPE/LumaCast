// The loading screen is static markup in index.html, painted before the app's code runs. These only move it on.

const ELEMENT_ID = 'loading-screen';

let markLeaving: () => void;
const leaving = new Promise<void>((resolve) => { markLeaving = resolve; });

/** Settles once nothing dark covers the window: as the loading screen starts to fade, or at once without one. */
export function loadingScreenLeaving(): Promise<void> {
  return document.getElementById(ELEMENT_ID) ? leaving : Promise.resolve();
}

/** The app's code is loaded; what is left is the project and the first screen. */
export function advanceLoadingScreen(): void {
  const screen = document.getElementById(ELEMENT_ID);
  if (screen && !screen.dataset.step) screen.dataset.step = 'project';
}

/** Fades the loading screen out. Clicks reach the app beneath it at once. */
export function dismissLoadingScreen(): void {
  const screen = document.getElementById(ELEMENT_ID);
  if (!screen || screen.dataset.step === 'done') return;
  screen.dataset.step = 'done';
  markLeaving();
  // The fade itself, not a timer: a busy first second would run a timer out before the fade is drawn.
  void Promise.allSettled(screen.getAnimations().map((fade) => fade.finished)).then(() => screen.remove());
}
