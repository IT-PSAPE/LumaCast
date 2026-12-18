// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BrokenReferenceRow } from '../../../apps/cast/renderer/features/items/broken-reference-row';

afterEach(cleanup);

it('shows overlay and page layout names when reviewing a missing deck source', () => {
  const onActionChange = vi.fn();
  const row = render(
    <BrokenReferenceRow
      reference={{
        source: 'missing.png', elementTypes: ['image'], occurrenceCount: 2,
        itemTitles: [], themeNames: [], overlayNames: ['Logo'], stageNames: ['Confidence'],
      }}
      action={null}
      replacementPath={null}
      onActionChange={onActionChange}
      onChooseReplacement={vi.fn()}
    />,
  );
  expect(row.getByText('2 uses in Logo, Confidence')).toBeTruthy();
  fireEvent.click(row.getByText('Remove'));
  expect(onActionChange).toHaveBeenCalledWith('missing.png', 'remove');
});
