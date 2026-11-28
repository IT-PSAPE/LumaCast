import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EmptyState } from '@lumacast/ui';

describe('EmptyState', () => {
  it('centers across both dimensions when the empty state fills a pane', () => {
    render(
      <EmptyState.Root fill aria-label="Empty pane">
        <EmptyState.Title>No items yet</EmptyState.Title>
      </EmptyState.Root>,
    );

    expect(screen.getByLabelText('Empty pane')).toHaveClass('size-full', 'items-center', 'justify-center-safe', 'overflow-y-auto', '*:shrink-0');
    expect(screen.getByText('No items yet')).toBeVisible();
  });

  it('requires an explicit fill option to take up the entire pane', () => {
    render(<EmptyState.Root aria-label="Empty section"><EmptyState.Title>No results</EmptyState.Title></EmptyState.Root>);
    expect(screen.getByLabelText('Empty section')).not.toHaveClass('size-full');
  });
});
