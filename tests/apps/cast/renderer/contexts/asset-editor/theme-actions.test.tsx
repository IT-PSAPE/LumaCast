import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import type { Id } from '@lumacast/kernel';
import type { SlideElement, ThemeOwnerType } from '@lumacast/composition';
import type { AppSnapshot } from '@lumacast/protocol';
import { createEmptyPatch } from '@lumacast/protocol';
import { useThemeEditor, useDeckEditor } from '../../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { mountThemeEditors, makePresentation, makeSnapshot, makeTextElement, makeTheme, setCastApi } from './theme-harness';

// Covers #144: Apply/Reset, Sync, and Detach are wired to three distinct
// `castApi` operations from the renderer, none of them reimplementing the
// provenance merge rules that live in packages/composition/src/themes.ts and
// the persistence store. This file only exercises the asset-editor-context
// command surface.

vi.mock('../../../../../../apps/cast/renderer/contexts/app-context', async () => {
  const { themeMocks } = await import('./theme-mocks');
  return {
    useCast: () => ({
      snapshot: themeMocks.cast.snapshot,
      mutatePatch: themeMocks.cast.mutatePatch,
      runOperation: themeMocks.cast.runOperation,
      setStatusText: themeMocks.cast.setStatusText,
    }),
  };
});

vi.mock('../../../../../../apps/cast/renderer/contexts/use-project-content', async (importOriginal) => {
  const { themeMocks } = await import('./theme-mocks');
  return {
    ...await importOriginal<typeof import('../../../../../../apps/cast/renderer/contexts/use-project-content')>(),
    useProjectContent: () => themeMocks.project.value,
  };
});

vi.mock('../../../../../../apps/cast/renderer/contexts/workbench-context', async () => {
  const { themeMocks } = await import('./theme-mocks');
  return { useWorkbench: () => themeMocks.workbench.state };
});

// ─── Fixtures ────────────────────────────────────────────────────────

function themeFieldName(themeType: ThemeOwnerType): 'presentationThemes' | 'lyricThemes' | 'overlayThemes' {
  if (themeType === 'lyric') return 'lyricThemes';
  if (themeType === 'overlay') return 'overlayThemes';
  return 'presentationThemes';
}

const renderThemeHarness = (initial: AppSnapshot) => mountThemeEditors(initial, () => ({ ...useThemeEditor(), ...useDeckEditor() }));

afterEach(() => {
  cleanup();
});

// ─── Detach: distinct from Apply/Reset and Sync ──────────────────────

describe('detachThemeFromItem', () => {
  it('calls the detach command with just the item ref, not the apply or sync commands', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const p1 = makePresentation('D1', 'Deck', 'T1');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1], presentations: [p1] }));

    const detach = vi.fn().mockResolvedValue(createEmptyPatch(2));
    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    const sync = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ detachThemeFromItem: detach, applyThemeToItem: apply, syncThemeToLinkedItems: sync });

    await act(async () => {
      await harness.current.detachThemeFromItem({ type: 'presentation', id: 'D1' });
    });

    expect(detach).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledWith({ type: 'presentation', id: 'D1' });
    expect(apply).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it('propagates a detach failure instead of reporting a false success', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const p1 = makePresentation('D1', 'Deck', 'T1');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1], presentations: [p1] }));

    const detach = vi.fn().mockRejectedValue(new Error('detach boom'));
    setCastApi({ detachThemeFromItem: detach });

    let error: unknown = null;
    await act(async () => {
      try {
        await harness.current.detachThemeFromItem({ type: 'presentation', id: 'D1' });
      } catch (caught) {
        error = caught;
      }
    });

    expect((error as Error)?.message).toContain('detach boom');
  });
});

// ─── Sync: distinct from Apply/Reset and Detach ──────────────────────

describe('syncLinkedItems', () => {
  it('calls the sync command with the resolved theme id and item type, not apply or detach', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const sync = vi.fn().mockResolvedValue(createEmptyPatch(2));
    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    const detach = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ syncThemeToLinkedItems: sync, applyThemeToItem: apply, detachThemeFromItem: detach });

    await act(async () => {
      await harness.current.syncLinkedItems('T1', 'presentation');
    });

    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith('T1', 'presentation');
    expect(apply).not.toHaveBeenCalled();
    expect(detach).not.toHaveBeenCalled();
  });

  it('resolves a staged theme to its persisted id before syncing', async () => {
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [] }));

    const persistedId = 'persisted-theme-1';
    const createTheme = vi.fn().mockImplementation(async (input: { name: string; themeType: ThemeOwnerType; elements?: SlideElement[] }) => ({
      version: 1,
      upserts: {
        [themeFieldName(input.themeType)]: [{ ...makeTheme(persistedId, input.name), elements: input.elements ?? [] }],
      },
      deletes: {},
    }));
    const sync = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ createTheme, syncThemeToLinkedItems: sync });

    await act(async () => {
      harness.current.createTheme('presentation');
    });
    const tempId = harness.current.currentThemeId as Id;
    expect(tempId).toBeTruthy();

    await act(async () => {
      await harness.current.syncLinkedItems(tempId, 'presentation');
    });

    expect(createTheme).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith(persistedId, 'presentation');
    expect(sync.mock.calls[0][0]).not.toBe(tempId);
  });

  it('propagates a sync failure instead of reporting a false success', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const sync = vi.fn().mockRejectedValue(new Error('sync boom: owner 2 of 3 failed'));
    setCastApi({ syncThemeToLinkedItems: sync });

    let error: unknown = null;
    await act(async () => {
      try {
        await harness.current.syncLinkedItems('T1', 'presentation');
      } catch (caught) {
        error = caught;
      }
    });

    expect((error as Error)?.message).toContain('sync boom: owner 2 of 3 failed');
  });

  it('does not resolve or sync when persisting the staged theme fails', async () => {
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [] }));

    const createTheme = vi.fn().mockRejectedValue(new Error('persist boom'));
    const sync = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ createTheme, syncThemeToLinkedItems: sync });

    await act(async () => {
      harness.current.createTheme('presentation');
    });
    const tempId = harness.current.currentThemeId as Id;

    let error: unknown = null;
    await act(async () => {
      try {
        await harness.current.syncLinkedItems(tempId, 'presentation');
      } catch (caught) {
        error = caught;
      }
    });

    expect((error as Error)?.message).toContain('persist boom');
    expect(sync).not.toHaveBeenCalled();
  });
});

// ─── Apply/Reset: the renderer's "Reset to Theme" is the same destructive
//     command as "Apply", per #104's fixed decision that both are the
//     destructive rebuild — never the Sync merge. ─────────────────────

describe('applyThemeToTarget ("Apply" and "Reset to Theme")', () => {
  it('calls only the apply command, never sync or detach', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    const sync = vi.fn().mockResolvedValue(createEmptyPatch(2));
    const detach = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ applyThemeToItem: apply, syncThemeToLinkedItems: sync, detachThemeFromItem: detach });

    // "Reset to Theme" and "Apply" are both this same call in the renderer —
    // the destructive rebuild is one operation regardless of which UI entry
    // point triggered it.
    await act(async () => {
      await harness.current.applyThemeToTarget('T1', { type: 'item', itemRef: { type: 'presentation', id: 'D1' } });
    });

    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('T1', { type: 'presentation', id: 'D1' });
    expect(sync).not.toHaveBeenCalled();
    expect(detach).not.toHaveBeenCalled();
  });
});

// ─── themesByType: every family's themes visible at once ────────────

describe('themesByType', () => {
  it('exposes every family through themesByType while themes stays active-family only', () => {
    const pTheme = makeTheme('P1', 'Pres Theme');
    const lTheme = makeTheme('L1', 'Lyric Theme');
    const oTheme = makeTheme('O1', 'Overlay Theme');
    const harness = renderThemeHarness(makeSnapshot({
      presentationThemes: [pTheme],
      lyricThemes: [lTheme],
      overlayThemes: [oTheme],
    }));

    expect(harness.current.themesByType.presentation).toHaveLength(1);
    expect(harness.current.themesByType.lyric).toHaveLength(1);
    expect(harness.current.themesByType.overlay).toHaveLength(1);
    // themes still means the active family'sthemes
    expect(harness.current.themes).toHaveLength(1);
    expect(harness.current.themes[0].id).toBe('P1');
  });

  it('reflects a staged create in the correct family in themesByType', async () => {
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [], lyricThemes: [] }));
    await act(async () => {
      harness.current.createTheme('lyric');
    });
    expect(harness.current.themesByType.lyric).toHaveLength(1);
    expect(harness.current.themesByType.presentation).toHaveLength(0);
    // creating a lyric theme makes lyric the active family
    expect(harness.current.themeType).toBe('lyric');
  });
});

// ─── Family-aware mutations (resolve owning family from id) ────────

describe('family-aware theme mutations', () => {
  it('deleteTheme resolves the owning family, not the active one', () => {
    const pTheme = makeTheme('P1', 'Pres Theme');
    const lTheme = makeTheme('L1', 'Lyric Theme');
    const harness = renderThemeHarness(makeSnapshot({
      presentationThemes: [pTheme],
      lyricThemes: [lTheme],
    }));
    // active is presentation by default
    expect(harness.current.themeType).toBe('presentation');
    act(() => harness.current.deleteTheme('L1'));
    expect(harness.current.themesByType.lyric).toHaveLength(0);
    expect(harness.current.themesByType.presentation).toHaveLength(1);
  });

  it('duplicateTheme resolves the owning family, not the active one', () => {
    const lTheme = makeTheme('L1', 'Lyric Theme');
    const harness = renderThemeHarness(makeSnapshot({ lyricThemes: [lTheme], presentationThemes: [] }));
    // active is presentation, but duplicate a lyric theme
    expect(harness.current.themeType).toBe('presentation');
    act(() => harness.current.duplicateTheme('L1'));
    expect(harness.current.themesByType.lyric).toHaveLength(2);
    expect(harness.current.themesByType.presentation).toHaveLength(0);
  });

  it('renameTheme resolves the owning family, not the active one', async () => {
    const lTheme = makeTheme('L1', 'Lyric Theme');
    const harness = renderThemeHarness(makeSnapshot({ lyricThemes: [lTheme] }));
    act(() => harness.current.renameTheme('L1', 'Renamed Lyric'));
    expect(harness.current.themesByType.lyric[0].name).toBe('Renamed Lyric');
  });

  it('reorderTheme writes to the owning family, not the active one', async () => {
    const l1 = makeTheme('L1', 'Lyric One', { order: 0 });
    const l2 = makeTheme('L2', 'Lyric Two', { order: 1 });
    const harness = renderThemeHarness(makeSnapshot({ lyricThemes: [l1, l2] }));
    const setOrder = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ setThemeOrder: setOrder });
    await act(async () => {
      await harness.current.reorderTheme('L1', 1);
    });
    expect(setOrder).toHaveBeenCalledWith('L1', 'lyric', 1);
  });

  it('is a no-op for unknown id without mutating any family', () => {
    const pTheme = makeTheme('P1', 'Pres Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [pTheme] }));
    act(() => harness.current.deleteTheme('does-not-exist'));
    expect(harness.current.themesByType.presentation).toHaveLength(1);
  });
});

// ─── Regression: no direct IPC outside the authoritative command ─────

describe('call-site boundary — no UI module reimplements or bypasses the provenance commands', () => {
  function walkFiles(dir: string): string[] {
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...walkFiles(full));
      } else if ((entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) && !entry.name.includes('.test.')) {
        results.push(full);
      }
    }
    return results;
  }

  it.each([
    'castApi.detachThemeFromItem',
    'castApi.syncThemeToLinkedItems',
  ])('keeps direct %s calls confined to the authoritative command', (callSite) => {
    const rendererRoot = path.resolve(__dirname, '../../../../../../apps/cast/renderer');
    const authoritative = path.resolve(rendererRoot, 'contexts/asset-editor/use-theme-editor.ts');
    const files = walkFiles(rendererRoot);

    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const occurrences = (source.match(new RegExp(`\\b${callSite.replace(/\./g, '\\.')}`, 'g')) ?? []).length;
      const resolved = path.resolve(file);
      if (resolved === authoritative) {
        expect(occurrences).toBe(1);
      } else {
        expect(occurrences).toBe(0);
      }
    }
  });
});


describe('live linked slide editing', () => {
  it('uses the current theme as the edit baseline and pins only the changed property', () => {
    const source = makeTextElement('source', 'Theme');
    const theme = makeTheme('T1', 'Theme', { elements: [{ ...source, x: 400, y: 500 }] });
    const row = { ...source, id: 'row', slideId: 'slide', sourceThemeElementId: source.id, themeOverrideKeys: null };
    const harness = renderThemeHarness(makeSnapshot({
      presentationThemes: [theme], presentations: [makePresentation('D1', 'Deck', 'T1')],
      slides: [{ id: 'slide', presentationId: 'D1', lyricId: null, presentationThemeId: null, lyricThemeId: null, overlayThemeId: null, overlayId: null, stageId: null, kind: 'presentation', notes: '', order: 0, width: 1920, height: 1080, background: null, backgroundSource: 'theme', createdAt: source.createdAt, updatedAt: source.updatedAt }],
      slideElements: [row],
    }));
    expect(harness.current.getSlideElements('slide')[0]).toMatchObject({ x: 400, y: 500 });
    act(() => harness.current.replaceSlideElements('slide', [{ ...harness.current.getSlideElements('slide')[0]!, x: 123 }]));
    expect(harness.current.getSlideElements('slide')[0]).toMatchObject({ x: 123, y: 500, themeOverrideKeys: ['x'] });
  });
});
