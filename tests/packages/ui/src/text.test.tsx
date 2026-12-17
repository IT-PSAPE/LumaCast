import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { Body, Heading, Label, TextBlock } from '@lumacast/ui';

// Covers #218: text parts must forward every prop (data-*, id) and className
// to the rendered element, not only children and className.

describe('text primitives', () => {
  it('applies semantic tone and label weight to text parts', () => {
    const { getByText } = render(<>
      <Heading.sm tone="secondary">Inspector</Heading.sm>
      <Body.sm tone="error" id="hint">Enter a valid name</Body.sm>
      <Label.sm tone="muted" weight="strong">Selected</Label.sm>
    </>);
    expect(getByText('Inspector')).toHaveClass('text-secondary');
    expect(getByText('Enter a valid name')).toHaveClass('text-error');
    expect(getByText('Enter a valid name')).toHaveAttribute('id', 'hint');
    expect(getByText('Selected')).toHaveClass('text-tertiary', 'font-semibold', 'truncate');
  });

  it('TextBlock forwards a data-* attribute and className to the rendered <span>', () => {
    render(<TextBlock data-ui-region="text-block" className="custom-block">content</TextBlock>);
    const node = document.querySelector('[data-ui-region="text-block"]');
    expect(node?.tagName).toBe('SPAN');
    expect(node).toHaveClass('custom-block');
  });

  it.each([
    ['lg', 'H4'],
    ['md', 'H5'],
    ['sm', 'H6'],
  ] as const)('Heading.%s renders text-heading-%s on a default <%s>', (size, tag) => {
    const Component = Heading[size];
    render(<Component data-testid="h" className="custom">content</Component>);
    const node = document.querySelector('[data-testid="h"]');
    expect(node?.tagName).toBe(tag);
    expect(node).toHaveClass(`text-heading-${size}`, 'custom');
  });

  it('Heading `as` sets the tag and leaves the size class', () => {
    render(<Heading.lg as="h1" data-testid="h">content</Heading.lg>);
    const node = document.querySelector('[data-testid="h"]');
    expect(node?.tagName).toBe('H1');
    expect(node).toHaveClass('text-heading-lg');
  });

  it.each(['lg', 'md', 'sm'] as const)('Body.%s renders a <p> with text-body-%s', (size) => {
    const Component = Body[size];
    render(<Component data-testid="b" className="custom">content</Component>);
    const node = document.querySelector('[data-testid="b"]');
    expect(node?.tagName).toBe('P');
    expect(node).toHaveClass(`text-body-${size}`, 'custom');
  });

  it.each(['md', 'sm'] as const)('Label.%s renders a truncating <span> with text-label-%s', (size) => {
    const Component = Label[size];
    render(<Component data-testid="l" className="custom">content</Component>);
    const node = document.querySelector('[data-testid="l"]');
    expect(node?.tagName).toBe('SPAN');
    expect(node).toHaveClass(`text-label-${size}`, 'truncate', 'custom');
    expect(node).not.toHaveClass('font-semibold');
  });
});
