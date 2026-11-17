import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Badge, StatusDot } from '@lumacast/ui';

afterEach(cleanup);

const ring = (c: HTMLElement) => c.querySelector('span[aria-hidden="true"] > span[aria-hidden="true"]');

describe('Badge pulse', () => {
  it('renders no ring without pulse', () => {
    const { container } = render(<Badge><StatusDot />Live</Badge>);
    expect(ring(container)).toBeNull();
  });

  it('renders a composed pulsing dot', () => {
    const { container } = render(<Badge><StatusDot pulse />Live</Badge>);
    expect(ring(container)).not.toBeNull();
  });

  it('renders only the label when a dot is absent', () => {
    const { container } = render(<Badge>Live</Badge>);
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it.each(['soft', 'solid', 'outline'] as const)('ring inherits the dot colour on %s', (variant) => {
    const { container } = render(<Badge variant={variant} tone="success"><StatusDot pulse tone="success" />Live</Badge>);
    const r = ring(container);
    expect(r?.className).toContain('bg-inherit');
    expect(r?.className).not.toMatch(/bg-success/);
  });

  it('supports a contrasting dot for a solid badge', () => {
    const { container } = render(<Badge variant="solid" tone="error"><StatusDot pulse tone="on-solid" />Live</Badge>);
    const dot = container.querySelector('span[aria-hidden="true"]');
    expect(dot?.className).toContain('bg-on-solid');
    expect(dot?.className).not.toContain('bg-error');
  });

  it('animates only under motion-safe and keeps a static translucent ring otherwise', () => {
    const { container } = render(<Badge><StatusDot pulse />Live</Badge>);
    const cls = ring(container)?.className ?? '';
    expect(cls).toContain('motion-safe:animate-ping');
    expect(cls).not.toMatch(/(^|\s)animate-ping/);
    expect(cls).toContain('opacity-60');
  });
});
