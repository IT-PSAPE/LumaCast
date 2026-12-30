// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { SegmentedControl } from '@lumacast/ui';

afterEach(cleanup);

// In a column, a flex or grid parent would stretch the track past its items.
it('is as wide as its items, or as its container with fill', () => {
  render(<>
    <SegmentedControl aria-label="Hug"><SegmentedControl.Label value="a">A</SegmentedControl.Label></SegmentedControl>
    <SegmentedControl aria-label="Fill" fill><SegmentedControl.Label value="a">A</SegmentedControl.Label></SegmentedControl>
    <SegmentedControl aria-label="Own" className="w-40"><SegmentedControl.Label value="a">A</SegmentedControl.Label></SegmentedControl>
  </>);
  const widths = (name: string) => [...screen.getByRole('group', { name }).classList].filter((item) => item.startsWith('w-'));
  expect(widths('Hug')).toEqual(['w-fit']);
  expect(widths('Fill')).toEqual(['w-full']);
  expect(widths('Own')).toEqual(['w-40']);
});
