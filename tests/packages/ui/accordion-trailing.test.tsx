// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Accordion, Checkbox } from '@lumacast/ui';

afterEach(cleanup);

function Row({ onTick }: { onTick: (checked: boolean) => void }) {
  return (
    <Accordion chevron="trailing" variant="bordered" inset="dialog">
      <Accordion.Item value="lyrics">
        <Accordion.Header>
          <Accordion.Leading>
            <Checkbox aria-label="Lyrics" checked={false} indeterminate onCheckedChange={onTick} />
          </Accordion.Leading>
          Lyrics
        </Accordion.Header>
        <Accordion.Panel>Song list</Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

describe('Accordion with a trailing chevron', () => {
  it('keeps the leading control outside the trigger, and ticking it does not open the row', () => {
    const onTick = vi.fn();
    render(<Row onTick={onTick} />);
    const trigger = screen.getByRole('button', { name: 'Lyrics' });
    const box = screen.getByRole('checkbox', { name: 'Lyrics' });
    expect(trigger.contains(box)).toBe(false);
    expect(box.getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(box);
    expect(onTick).toHaveBeenCalledWith(true, expect.anything());
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens from the title and from the caret at the end of the row', () => {
    render(<Row onTick={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Lyrics' });
    const row = trigger.closest('h3')!.parentElement!;
    expect(row.className).toContain('px-4');
    const caret = row.lastElementChild as HTMLElement;
    expect(caret.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(caret);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Song list')).toBeTruthy();
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Checkbox', () => {
  it('goes from a dash to ticked when clicked', () => {
    function Harness() {
      const [checked, setChecked] = useState(false);
      const [mixed, setMixed] = useState(true);
      return <Checkbox label="Lyrics" checked={checked} indeterminate={mixed} onCheckedChange={(next) => { setChecked(next); setMixed(false); }} />;
    }
    render(<Harness />);
    const box = screen.getByRole('checkbox', { name: 'Lyrics' });
    expect(box.getAttribute('aria-checked')).toBe('mixed');
    fireEvent.click(box);
    expect(box.getAttribute('aria-checked')).toBe('true');
  });
});
