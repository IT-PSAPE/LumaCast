import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { useEffect } from 'react';
import { Thumbnail } from '../../../../../../apps/cast/renderer/components/display/thumbnail';

afterEach(cleanup);

// `className.toContain('border-secondary')` also matches
// `hover:border-secondary`, so state assertions compare exact class tokens.
function classes(element: Element): string[] {
  return element.className.split(/\s+/).filter(Boolean);
}

describe('Thumbnail default appearance (deck bin, theme bin, theme editor, …)', () => {
  it('keeps the unselected quiet-border treatment and adds no ring', () => {
    const { getByTestId } = render(
      <Thumbnail.Tile data-testid="tile">
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Caption>caption</Thumbnail.Caption>
      </Thumbnail.Tile>,
    );
    const tile = getByTestId('tile');
    expect(classes(tile)).toContain('border-primary');
    expect(classes(tile)).toContain('hover:border-secondary');
    expect(classes(tile)).not.toContain('border-secondary');
    expect(tile.className).not.toContain('ring-');
  });

  it('keeps the selected tinted fill and brand border', () => {
    const { getByTestId } = render(
      <Thumbnail.Tile data-testid="tile" selected>
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Caption>caption</Thumbnail.Caption>
      </Thumbnail.Tile>,
    );
    const tile = getByTestId('tile');
    expect(tile.className).toContain('border-brand/70');
    expect(tile.className).toContain('bg-brand/15');
    expect(tile.className).not.toContain('ring-');
  });

  it('keeps the caption as a filled strip', () => {
    const { getByText } = render(
      <Thumbnail.Tile>
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Caption>caption</Thumbnail.Caption>
      </Thumbnail.Tile>,
    );
    const caption = getByText('caption');
    expect(caption.className).toContain('bg-tertiary');
    expect(caption.className).toContain('border-primary');
    expect(caption.className).toContain('py-1');
  });

  it('accepts an explicit aspect ratio instead of forcing aspect-video', () => {
    const { getByText } = render(
      <Thumbnail.Tile aspectRatio={4 / 3}>
        <Thumbnail.Body>body</Thumbnail.Body>
      </Thumbnail.Tile>,
    );

    const body = getByText('body');
    expect(body.className).not.toContain('aspect-video');
    expect(body.className).toContain('[aspect-ratio:var(--thumbnail-aspect-ratio)]');
  });
});

describe('Thumbnail slide variant (opt-in, only slide components)', () => {
  it('renders a lower-contrast border and a subtle hover ring when unselected', () => {
    const { getByTestId } = render(
      <Thumbnail.Tile data-testid="tile" variant="slide">
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Caption>caption</Thumbnail.Caption>
      </Thumbnail.Tile>,
    );
    const tile = getByTestId('tile');
    expect(classes(tile)).toContain('border-secondary');
    expect(classes(tile)).toContain('ring-1');
    expect(classes(tile)).toContain('hover:ring-(--border-color-secondary)');
    expect(classes(tile)).not.toContain('border-primary');
  });

  it('selects with a brand ring instead of a tinted fill', () => {
    const { getByTestId } = render(
      <Thumbnail.Tile data-testid="tile" variant="slide" selected>
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Caption>caption</Thumbnail.Caption>
      </Thumbnail.Tile>,
    );
    const tile = getByTestId('tile');
    expect(tile.className).toContain('ring-brand');
    expect(tile.className).toContain('border-transparent');
    expect(tile.className).toContain('bg-primary');
    expect(tile.className).not.toContain('bg-brand/15');
    expect(tile.className).not.toContain('border-brand/70');
  });

  it('applies the quiet caption override through the Caption className', () => {
    const { getByText } = render(
      <Thumbnail.Tile variant="slide">
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Caption className="border-secondary bg-transparent py-0.5">caption</Thumbnail.Caption>
      </Thumbnail.Tile>,
    );
    const caption = getByText('caption');
    expect(caption.className).toContain('border-secondary');
    expect(caption.className).toContain('bg-transparent');
    expect(caption.className).toContain('py-0.5');
    expect(caption.className).not.toContain('bg-tertiary');
    expect(caption.className).not.toContain('py-1');
  });

  it('applies ring selection and quiet border to Row', () => {
    const { getByTestId } = render(
      <Thumbnail.Row data-testid="row" variant="slide" selected>
        <Thumbnail.Preview>preview</Thumbnail.Preview>
        <Thumbnail.Body>body</Thumbnail.Body>
      </Thumbnail.Row>,
    );
    const row = getByTestId('row');
    expect(row.className).toContain('ring-brand');
    expect(row.className).toContain('border-transparent');
    expect(row.className).not.toContain('bg-brand/15');
  });

  it('forwards caption and row-body styles for tag coloring', () => {
    const { getByText } = render(
      <>
        <Thumbnail.Tile>
          <Thumbnail.Body>tile body</Thumbnail.Body>
          <Thumbnail.Caption style={{ backgroundColor: 'rgb(1, 2, 3)' }}>caption</Thumbnail.Caption>
        </Thumbnail.Tile>
        <Thumbnail.Row>
          <Thumbnail.Preview>preview</Thumbnail.Preview>
          <Thumbnail.Body style={{ backgroundColor: 'rgb(4, 5, 6)' }}>row body</Thumbnail.Body>
        </Thumbnail.Row>
      </>,
    );

    expect(getByText('caption').style.backgroundColor).toBe('rgb(1, 2, 3)');
    expect(getByText('row body').style.backgroundColor).toBe('rgb(4, 5, 6)');
  });
});

describe('Thumbnail overlays', () => {
  it('keeps overlay identity stable when overlays reorder between the same positions', () => {
    const mounts: string[] = [];

    function Marker({ id }: { id: string }) {
      useEffect(() => {
        mounts.push(id);
      }, [id]);

      return <span>{id}</span>;
    }

    const { rerender } = render(
      <Thumbnail.Tile>
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Overlay position="top-right" className="status">
          <Marker id="first" />
        </Thumbnail.Overlay>
        <Thumbnail.Overlay position="top-right" className="actions">
          <Marker id="second" />
        </Thumbnail.Overlay>
      </Thumbnail.Tile>,
    );

    expect(mounts).toEqual(['first', 'second']);

    rerender(
      <Thumbnail.Tile>
        <Thumbnail.Body>body</Thumbnail.Body>
        <Thumbnail.Overlay position="top-right" className="actions">
          <Marker id="second" />
        </Thumbnail.Overlay>
        <Thumbnail.Overlay position="top-right" className="status">
          <Marker id="first" />
        </Thumbnail.Overlay>
      </Thumbnail.Tile>,
    );

    expect(mounts).toEqual(['first', 'second']);
  });
});

describe('Thumbnail keyboard operation', () => {
  it('is a focusable button when it opens or selects on click, and Enter/Space activate it', () => {
    const onClick = vi.fn();
    const { getByTestId } = render(
      <Thumbnail.Tile data-testid="tile" onClick={onClick}>
        <Thumbnail.Body>body</Thumbnail.Body>
      </Thumbnail.Tile>,
    );
    const tile = getByTestId('tile');
    expect(tile.getAttribute('role')).toBe('button');
    expect(tile.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(tile, { key: 'Enter' });
    fireEvent.keyDown(tile, { key: ' ', shiftKey: true });
    fireEvent.keyDown(tile, { key: 'a' });
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onClick.mock.calls[1][0].shiftKey).toBe(true);
  });

  it('is not a tab stop or button without a click handler', () => {
    const { getByTestId } = render(
      <Thumbnail.Tile data-testid="tile"><Thumbnail.Body>body</Thumbnail.Body></Thumbnail.Tile>,
    );
    const tile = getByTestId('tile');
    expect(tile.getAttribute('role')).toBeNull();
    expect(tile.getAttribute('tabindex')).toBeNull();
  });

  it('ignores keys typed in a nested field and keys the caller already handled', () => {
    const onClick = vi.fn();
    const { getByTestId, getByLabelText } = render(
      <Thumbnail.Tile data-testid="tile" onClick={onClick} onKeyDown={(event) => { if (event.key === ' ') event.preventDefault(); }}>
        <Thumbnail.Body><input aria-label="inner" /></Thumbnail.Body>
      </Thumbnail.Tile>,
    );
    fireEvent.keyDown(getByLabelText('inner'), { key: 'Enter' });
    fireEvent.keyDown(getByTestId('tile'), { key: ' ' });
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps a caller-supplied role and tabIndex (sortable tiles spread dnd-kit attributes)', () => {
    const { getByTestId } = render(
      <Thumbnail.Row data-testid="row" role="option" tabIndex={-1} onClick={() => undefined}>
        <Thumbnail.Body>body</Thumbnail.Body>
      </Thumbnail.Row>,
    );
    const row = getByTestId('row');
    expect(row.getAttribute('role')).toBe('option');
    expect(row.getAttribute('tabindex')).toBe('-1');
  });
});
