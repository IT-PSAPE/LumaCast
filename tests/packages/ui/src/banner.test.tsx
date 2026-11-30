import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Banner, type BannerProps } from '@lumacast/ui';

function region(props: Partial<BannerProps>) {
  const { container } = render(<Banner {...props}>Body</Banner>);
  return container.firstElementChild as HTMLElement;
}

describe('Banner live region', () => {
  it.each(['info', 'success', 'warning'] as const)('%s is a polite status', (tone) => {
    const el = region({ tone });
    expect(el).toHaveAttribute('role', 'status');
    expect(el).toHaveAttribute('aria-live', 'polite');
    expect(el).toHaveAttribute('aria-atomic', 'true');
  });

  it('defaults to info semantics', () => {
    expect(region({})).toHaveAttribute('role', 'status');
  });

  it('error is an assertive alert', () => {
    const el = region({ tone: 'error' });
    expect(el).toHaveAttribute('role', 'alert');
    expect(el).toHaveAttribute('aria-live', 'assertive');
    expect(el).toHaveAttribute('aria-atomic', 'true');
  });

  it('live overrides the tone-derived politeness', () => {
    const assertive = region({ tone: 'info', live: 'assertive' });
    expect(assertive).toHaveAttribute('role', 'alert');
    expect(assertive).toHaveAttribute('aria-live', 'assertive');
    const polite = region({ tone: 'error', live: 'polite' });
    expect(polite).toHaveAttribute('role', 'status');
    expect(polite).toHaveAttribute('aria-live', 'polite');
  });

  it('live="off" renders no live role and no aria-atomic', () => {
    const el = region({ tone: 'error', live: 'off' });
    expect(el).not.toHaveAttribute('role');
    expect(el).toHaveAttribute('aria-live', 'off');
    expect(el).not.toHaveAttribute('aria-atomic');
  });

  it('places dismiss beside an implicit message with its own accessible name', () => {
    const onClick = vi.fn();
    render(<Banner>Body<Banner.Dismiss onClick={onClick} label="Close update notice" /></Banner>);
    const dismiss = screen.getByRole('button', { name: 'Close update notice' });
    expect(dismiss).toHaveClass('col-start-3', 'row-start-1');
    expect(dismiss.previousElementSibling).toHaveTextContent('Body');
    fireEvent.click(dismiss);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('puts composed actions below the icon, title, and description', () => {
    render(<Banner tone="warning" size="sm">
      <Banner.Icon />
      <Banner.Content>
        <Banner.Title>Could not refresh</Banner.Title>
        <Banner.Description>The account could not be reached.</Banner.Description>
      </Banner.Content>
      <Banner.Actions><button type="button">Retry</button></Banner.Actions>
    </Banner>);

    const content = screen.getByText('Could not refresh').parentElement;
    expect(content).toContainElement(screen.getByText('The account could not be reached.'));
    expect(content).toHaveClass('row-start-1');
    expect(content?.previousElementSibling).toHaveClass('row-start-1');
    expect(content?.nextElementSibling).toBe(screen.getByRole('button', { name: 'Retry' }).parentElement);
    expect(content?.nextElementSibling).toHaveClass('col-start-2', 'row-start-2', 'flex-wrap');
  });

  it('uses a default icon for simple content and lets composed content omit the icon', () => {
    const { unmount } = render(<Banner>Body</Banner>);
    expect(screen.getByText('Body').closest('[role="status"]')?.querySelector('svg')).toBeInTheDocument();
    unmount();
    render(<Banner><Banner.Content>Body</Banner.Content></Banner>);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Body').closest('[role="status"]')?.querySelector('svg')).toBeNull();
  });
});
