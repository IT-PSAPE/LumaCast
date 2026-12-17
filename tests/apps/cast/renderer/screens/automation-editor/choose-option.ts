import { act, fireEvent, screen } from '@testing-library/react';

// Base UI's Select settles its popup asynchronously, so each step waits a tick.
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

/** Opens the select with this name and picks one of its options. */
export async function chooseOption(select: string, option: string): Promise<void> {
  const trigger = screen.getByRole('combobox', { name: select });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  await settle();
  const row = screen.getByRole('option', { name: option });
  fireEvent.pointerDown(row, { pointerType: 'mouse', button: 0 });
  fireEvent.pointerUp(row, { pointerType: 'mouse', button: 0 });
  fireEvent.click(row);
  await settle();
}
