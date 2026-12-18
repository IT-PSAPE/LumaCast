import { describe, expect, it } from 'vitest';
import { ungroupElement, type GroupElementPayload, type SlideElement } from '@lumacast/composition';
import { createTestRepository } from '@lumacast/persistence-sqlite';

function text(id: string, slideId: string): SlideElement {
  return {
    id, slideId, type: 'text', x: 0, y: 0, width: 100, height: 50,
    rotation: 0, opacity: 1, zIndex: 0, layer: 'content', createdAt: '', updatedAt: '',
    payload: { text: id, fontFamily: 'Arial', fontSize: 20, color: '#fff', alignment: 'left' },
  };
}

function group(id: string, slideId: string): SlideElement {
  const nested: SlideElement = { ...text('nested', slideId), type: 'group', payload: { children: [text('inner-text', slideId)] } };
  return { ...text(id, slideId), type: 'group', payload: { children: [text('outer-text', slideId), nested] } };
}

function flatten(element: SlideElement): SlideElement[] {
  return [element, ...(element.type === 'group' ? (element.payload as GroupElementPayload).children.flatMap(flatten) : [])];
}

function expectIndependent(source: SlideElement, copy: SlideElement, copySlideId: string) {
  const originalRows = flatten(source);
  const copiedRows = flatten(copy);
  expect(copiedRows).toHaveLength(originalRows.length);
  expect(new Set([...originalRows, ...copiedRows].map((row) => row.id)).size).toBe(originalRows.length * 2);
  expect(copiedRows.every((row) => row.slideId === copySlideId)).toBe(true);
}

function flattenUngrouped(element: SlideElement): SlideElement[] {
  return element.type === 'group' ? ungroupElement(element).flatMap(flattenUngrouped) : [element];
}

describe('copying grouped elements', () => {
  it.each(['slide', 'item'] as const)('copies nested IDs when duplicating a %s', (kind) => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const { itemId } = repository.createItem({ type: 'presentation', title: 'Original' });
      const slideId = repository.getSnapshot().slides.find((slide) => slide.presentationId === itemId)!.id;
      const source = group('group', slideId);
      repository.createElement(source);
      let copySlideId: string;
      if (kind === 'slide') {
        const before = new Set(repository.getSnapshot().slides.map((slide) => slide.id));
        repository.duplicateSlide(slideId);
        copySlideId = repository.getSnapshot().slides.find((slide) => !before.has(slide.id))!.id;
      } else {
        const copyId = repository.duplicateItem({ type: 'presentation', id: itemId }).itemId;
        copySlideId = repository.getSnapshot().slides.find((slide) => slide.presentationId === copyId)!.id;
      }
      const copy = repository.getSnapshot().slideElements.find((row) => row.slideId === copySlideId && row.type === 'group')!;
      expectIndependent(source, copy, copySlideId);

      // Lift both copies into rows, exercising the database's global ID constraint.
      repository.deleteElement(source.id);
      repository.deleteElement(copy.id);
      expect(() => repository.createElementsBatch([...flattenUngrouped(source), ...flattenUngrouped(copy)])).not.toThrow();
    } finally {
      handle.close();
      handle.cleanup();
    }
  });

  it('rekeys nested children when creating stages, overlays and themes', () => {
    const handle = createTestRepository({ seed: false });
    const { repository } = handle;
    try {
      const source = group('group', 'old-slide');
      const stage = repository.createStage({ name: 'Stage', elements: [source] }).upserts.stages![0]!;
      const stageCopy = repository.duplicateStage(stage.id).upserts.stages![0]!;
      expectIndependent(source, stage.elements[0]!, stage.slideId);
      expectIndependent(stage.elements[0]!, stageCopy.elements[0]!, stageCopy.slideId);
      const overlay = repository.createOverlay({ name: 'Overlay', elements: [source] }).upserts.overlays![0]!;
      expectIndependent(source, overlay.elements[0]!, overlay.slideId);
      const theme = repository.createTheme({ name: 'Theme', themeType: 'presentation', elements: [source] }).upserts.presentationThemes![0]!;
      expectIndependent(source, theme.elements[0]!, theme.slideId);
    } finally {
      handle.close();
      handle.cleanup();
    }
  });
});
