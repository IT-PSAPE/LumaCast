import { describe, expect, it, vi } from 'vitest';
import { dockMenuEntries } from '../../../../packages/stream-studio/src/docks/dock-header';

describe('Stream dock menu entries', () => {
  it('adds Hide without a leading separator when no extra entries exist', () => {
    const entries = dockMenuEntries('Controls', [], vi.fn());
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: 'dock.hide', label: 'Hide Controls' });
  });

  it('separates Hide from custom actions', () => {
    const onHide = vi.fn();
    const entries = dockMenuEntries('Sources', [{ id: 'source.settings', label: 'Settings' }], onHide);
    expect(entries.map((entry) => 'separator' in entry ? 'separator' : 'label' in entry ? entry.label : entry.heading)).toEqual(['Settings', 'separator', 'Hide Sources']);
    const hideEntry = entries.at(-1);
    if (hideEntry && 'onSelect' in hideEntry) hideEntry.onSelect?.();
    expect(onHide).toHaveBeenCalledOnce();
  });
});
