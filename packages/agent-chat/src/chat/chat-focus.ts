/** Puts the caret back in the chat's text field from anywhere inside the pop-up. */
export function focusComposer(from: Element | null | undefined): void {
  from?.closest('[data-agent-chat]')?.querySelector('textarea')?.focus();
}
