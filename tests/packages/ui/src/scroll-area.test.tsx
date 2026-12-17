import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScrollArea } from '@lumacast/ui';

const contentMinWidth = (orientation?: 'vertical' | 'horizontal' | 'both') => {
  render(<ScrollArea orientation={orientation}><p>Body</p></ScrollArea>);
  return screen.getByText('Body').parentElement?.style.minWidth;
};

describe('ScrollArea content width', () => {
  it('wraps to the viewport when there is no horizontal bar to reach the overflow', () => {
    expect(contentMinWidth()).toBe('0px');
  });

  it.each(['horizontal', 'both'] as const)('keeps its natural width when it scrolls %s', (orientation) => {
    expect(contentMinWidth(orientation)).toBe('fit-content');
  });
});
