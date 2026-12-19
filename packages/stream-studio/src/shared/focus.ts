/**
 * Stable callback ref that focuses and selects an input as it mounts. Replaces
 * `autoFocus` (jsx-a11y/no-autofocus) for inline rename fields, which only
 * mount in response to an explicit user action.
 */
export function focusAndSelectOnMount(element: HTMLInputElement | null): void {
  if (!element) return;
  element.focus();
  element.select();
}
