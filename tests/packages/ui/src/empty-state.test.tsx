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

  it('keeps a section drop zone at its default size', () => {
    render(
      <EmptyState.Root variant="dropzone" aria-label="Drop zone">
        <EmptyState.Title>Drop files here</EmptyState.Title>
      </EmptyState.Root>,
    );

    const dropZone = screen.getByLabelText('Drop zone');
    expect(dropZone).toHaveClass('border-dashed');
    expect(dropZone).not.toHaveClass('size-full');
  });
});
