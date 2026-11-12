import { describe, expect, it } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import {
  clearDraftElementsSyncedWithBase,
  DRAFT_COMPARED_FIELDS,
} from '../../../../../../apps/cast/renderer/contexts/element/use-element-history';

// `Required<SlideElement>` makes this fixture fail to compile when a field is
// added to SlideElement, so the per-field assertions below cannot silently skip
// it (the production table has the same compile-time exhaustiveness).
const BASE: Required<SlideElement> = {
  id: 'e1',
  slideId: 's1',
  type: 'shape',
  x: 1,
  y: 2,
  width: 30,
  height: 40,
  rotation: 5,
  opacity: 0.5,
  zIndex: 3,
  layer: 'content',
  createdAt: '2020-01-01',
  updatedAt: '2020-01-02',
  payload: { fillColor: '#fff', borderColor: '#000', borderWidth: 1, borderRadius: 2 } as SlideElement['payload'],
  sourceThemeElementId: null,
  themeOverrideKeys: null,
};

const OTHER_VALUES: Partial<Record<keyof SlideElement, unknown>> = {
  x: 99, y: 99, width: 99, height: 99, rotation: 99, opacity: 0.9, zIndex: 99, layer: 'media',
  payload: { fillColor: '#123', borderColor: '#000', borderWidth: 1, borderRadius: 2 },
};

describe('clearDraftElementsSyncedWithBase', () => {
  it('compares every non-identity SlideElement field, and the list covers the whole field set', () => {
    const fields = Object.keys(BASE) as Array<keyof SlideElement>;
    const identity = ['id', 'slideId', 'type', 'createdAt', 'updatedAt', 'sourceThemeElementId', 'themeOverrideKeys'];
    expect([...DRAFT_COMPARED_FIELDS].sort()).toEqual(fields.filter((f) => !identity.includes(f)).sort());
  });

  for (const field of DRAFT_COMPARED_FIELDS) {
    it(`clears a draft ${field} that equals base and keeps one that differs`, () => {
      const same = { e1: { [field]: BASE[field] } } as Record<string, Partial<SlideElement>>;
      expect(clearDraftElementsSyncedWithBase(same, [BASE])).toEqual({});

      const differs = { e1: { [field]: OTHER_VALUES[field] } } as Record<string, Partial<SlideElement>>;
      expect(clearDraftElementsSyncedWithBase(differs, [BASE])).toBe(differs);
    });
  }

  it('drops drafts for elements that no longer exist and keeps unrelated drafted fields', () => {
    const drafts = { gone: { x: 1 }, e1: { x: 1, y: 77 } } as Record<string, Partial<SlideElement>>;
    expect(clearDraftElementsSyncedWithBase(drafts, [BASE])).toEqual({ e1: { y: 77 } });
  });
});
