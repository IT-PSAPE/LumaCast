import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { useScrollAreaActiveItem } from '../../../../../../apps/cast/renderer/components/layout/use-scroll-active-item';

afterEach(cleanup);

function Item({ active }: { active: boolean }) {
  const ref = useScrollAreaActiveItem<HTMLDivElement>(active);
  return <div ref={ref} data-testid="item" />;
}

describe('useScrollAreaActiveItem', () => {
  it('scrolls the item into view (nearest) once it becomes active', () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const view = render(<Item active={false} />);
    expect(scrollIntoView).not.toHaveBeenCalled();
    view.rerender(<Item active />);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('does nothing for an inactive item or where scrollIntoView is unavailable', () => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    expect(() => render(<Item active />)).not.toThrow();
  });
});
