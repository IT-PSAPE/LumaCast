import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import type { Id } from '@lumacast/kernel';
import type { SlideElement } from '@lumacast/composition';
import type { AppSnapshot, SnapshotPatch } from '@lumacast/protocol';
import { createEmptyPatch } from '@lumacast/protocol';
import { useThemeEditor } from '../../../../../../apps/cast/renderer/contexts/asset-editor/asset-editor-context';
import { useNavigationActions } from '../../../../../../apps/cast/renderer/contexts/navigation-context';
import { mountThemeEditors, makePresentation, makeSnapshot, makeTextElement, makeTheme, setCastApi } from './theme-harness';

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

const renderThemeHarness = (initial: AppSnapshot) => mountThemeEditors(
  initial,
  () => ({ theme: useThemeEditor(), navigation: useNavigationActions() }),
  { withNavigation: true },
);

afterEach(() => {
  cleanup();
});

// ─── Theme resolution and application ───────────────────────────────

describe('resolveThemeIdForMutation / applyThemeToTarget', () => {
  it('persists an edited existing theme before applying it', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const updateTheme = vi.fn().mockImplementation(async (input: { name: string; elements: SlideElement[] }) => ({
      version: 1,
      upserts: { presentationThemes: [{ ...t1, name: input.name, elements: input.elements, updatedAt: 't+1' }] },
      deletes: {},
    }));
    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ updateTheme, applyThemeToItem: apply });

    const updated = [makeTextElement('E-a', 'First'), makeTextElement('E-b', 'Second')];
    await act(async () => {
      harness.current.theme.updateThemeDraft({ id: 'T1', elements: updated });
    });
    await act(async () => {
      await harness.current.theme.applyThemeToTarget('T1', { type: 'item', itemRef: { type: 'presentation', id: 'D1' } });
    });

    expect(updateTheme).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith('T1', { type: 'presentation', id: 'D1' });
  });

  it('resolves a newly created staged theme to its persisted id before applying', async () => {
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [] }));

    const persistedId = 'persisted-theme-1';
    const createTheme = vi.fn().mockImplementation(async (input: { name: string; elements?: SlideElement[] }) => ({
      version: 1,
      upserts: {
        presentationThemes: [{ ...makeTheme(persistedId, input.name), elements: input.elements ?? [] }],
      },
      deletes: {},
    }));
    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ createTheme, applyThemeToItem: apply });

    await act(async () => {
      harness.current.theme.createTheme('presentation');
    });
    const tempId = harness.current.theme.currentThemeId;
    expect(tempId).toBeTruthy();

    await act(async () => {
      await harness.current.theme.applyThemeToTarget(tempId as Id, { type: 'item', itemRef: { type: 'presentation', id: 'D1' } });
    });

    expect(createTheme).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(persistedId, { type: 'presentation', id: 'D1' });
    expect(apply.mock.calls[0][0]).not.toBe(tempId);
  });

  it('resolves a duplicated staged theme to its persisted id before applying', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const persistedId = 'persisted-theme-2';
    const createTheme = vi.fn().mockImplementation(async (input: { name: string; elements?: SlideElement[] }) => ({
      version: 1,
      upserts: {
        presentationThemes: [{ ...makeTheme(persistedId, input.name), elements: input.elements ?? [] }],
      },
      deletes: {},
    }));
    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ createTheme, applyThemeToItem: apply });

    await act(async () => {
      harness.current.theme.duplicateTheme('T1');
    });
    const tempId = harness.current.theme.currentThemeId;
    expect(tempId).not.toBe('T1');

    await act(async () => {
      await harness.current.theme.applyThemeToTarget(tempId as Id, { type: 'item', itemRef: { type: 'presentation', id: 'D1' } });
    });

    expect(createTheme).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(persistedId, { type: 'presentation', id: 'D1' });
  });

  it('does not run the apply when the theme push fails', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const updateTheme = vi.fn().mockRejectedValue(new Error('persist boom'));
    const apply = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ updateTheme, applyThemeToItem: apply });

    await act(async () => {
      harness.current.theme.updateThemeDraft({ id: 'T1', name: 'Renamed' });
    });

    let error: unknown = null;
    await act(async () => {
      try {
        await harness.current.theme.applyThemeToTarget('T1', { type: 'item', itemRef: { type: 'presentation', id: 'D1' } });
      } catch (caught) {
        error = caught;
      }
    });

    expect((error as Error)?.message).toContain('persist boom');
    expect(apply).not.toHaveBeenCalled();
  });

  it('serializes duplicate apply invocations while one is in flight', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    let releaseApply: (() => void) | null = null;
    const apply = vi.fn().mockImplementation(
      () => new Promise<SnapshotPatch>((resolve) => { releaseApply = () => resolve(createEmptyPatch(2)); }),
    );
    setCastApi({ applyThemeToItem: apply });

    await act(async () => {
      const itemRef = { type: 'presentation' as const, id: 'D1' };
      const first = harness.current.theme.applyThemeToTarget('T1', { type: 'item', itemRef });
      const second = harness.current.theme.applyThemeToTarget('T1', { type: 'item', itemRef });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(apply).toHaveBeenCalledTimes(1);
      releaseApply?.();
      await first;
      await second;
    });

    expect(apply).toHaveBeenCalledTimes(1);
  });
});

// ─── Item creation with a staged theme ──────────────────────────────

describe('createItem theme resolution', () => {
  it('uses the persisted id of a staged theme when creating an item', async () => {
    const harness = renderThemeHarness(makeSnapshot({ lyricThemes: [] }));

    const persistedId = 'persisted-theme-3';
    const createTheme = vi.fn().mockImplementation(async (input: { name: string; elements?: SlideElement[] }) => ({
      version: 1,
      upserts: {
        lyricThemes: [{ ...makeTheme(persistedId, input.name), elements: input.elements ?? [] }],
      },
      deletes: {},
    }));
    const createItem = vi.fn().mockImplementation(async (input: { type: string; title: string; themeId: Id | null }) => ({
      itemId: 'NEW-L-1',
      patch: {
        version: 2,
        upserts: { lyrics: [{ id: 'NEW-L-1', title: input.title, themeId: input.themeId, order: 0, createdAt: 't', updatedAt: 't' }] },
        deletes: {},
      },
    }));
    setCastApi({ createTheme, createItem });

    await act(async () => {
      harness.current.theme.setThemeType('lyric');
      harness.current.theme.createTheme('lyric');
    });
    const tempId = harness.current.theme.currentThemeId;
    expect(tempId).toBeTruthy();

    await act(async () => {
      await harness.current.navigation.createItem({ type: 'lyric', name: 'Song', themeId: tempId as Id });
    });

    expect(createTheme).toHaveBeenCalledTimes(1);
    expect(createItem).toHaveBeenCalledTimes(1);
    expect(createItem.mock.calls[0][0].themeId).toBe(persistedId);
    expect(createItem.mock.calls[0][0].themeId).not.toBe(tempId);
  });

  it('persists an edited existing theme before creating an item', async () => {
    const t1 = makeTheme('T1', 'Slide Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [t1] }));

    const updateTheme = vi.fn().mockImplementation(async (input: { name: string }) => ({
      version: 1,
      upserts: { presentationThemes: [{ ...t1, name: input.name, updatedAt: 't+1' }] },
      deletes: {},
    }));
    const createItem = vi.fn().mockImplementation(async (input: { type: string; title: string; themeId: Id | null }) => ({
      itemId: 'NEW-P-2',
      patch: {
        version: 2,
        upserts: { presentations: [makePresentation('NEW-P-2', input.title, input.themeId)] },
        deletes: {},
      },
    }));
    setCastApi({ updateTheme, createItem });

    await act(async () => {
      harness.current.theme.updateThemeDraft({ id: 'T1', name: 'Renamed Theme' });
    });

    await act(async () => {
      await harness.current.navigation.createItem({ type: 'presentation', name: 'Deck', themeId: 'T1' });
    });

    expect(updateTheme).toHaveBeenCalledTimes(1);
    expect(createItem).toHaveBeenCalledTimes(1);
    expect(createItem.mock.calls[0][0].themeId).toBe('T1');
  });

  it('does not create an item when the theme push fails', async () => {
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [] }));

    const createTheme = vi.fn().mockRejectedValue(new Error('persist boom'));
    const createItem = vi.fn().mockResolvedValue({ itemId: 'NEW-P-3', patch: createEmptyPatch(2) });
    setCastApi({ createTheme, createItem });

    await act(async () => {
      harness.current.theme.createTheme('presentation');
    });
    const tempId = harness.current.theme.currentThemeId;
    expect(tempId).toBeTruthy();

    let error: unknown = null;
    await act(async () => {
      try {
        await harness.current.navigation.createItem({ type: 'presentation', name: 'Deck', themeId: tempId as Id });
      } catch (caught) {
        error = caught;
      }
    });

    expect((error as Error)?.message).toContain('persist boom');
    expect(createItem).not.toHaveBeenCalled();
  });

  it('serializes duplicate item creations while one is in flight', async () => {
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [] }));

    let releaseCreate: ((value: { itemId: Id; patch: SnapshotPatch }) => void) | null = null;
    const createItem = vi.fn().mockImplementation(
      () => new Promise<{ itemId: Id; patch: SnapshotPatch }>((resolve) => { releaseCreate = resolve; }),
    );
    setCastApi({ createItem });

    await act(async () => {
      const first = harness.current.navigation.createItem({ type: 'presentation', name: 'Deck' });
      const second = harness.current.navigation.createItem({ type: 'presentation', name: 'Deck' });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(createItem).toHaveBeenCalledTimes(1);
      releaseCreate?.({ itemId: 'NEW-P-4', patch: createEmptyPatch(2) });
      await first;
      await second;
    });

    expect(createItem).toHaveBeenCalledTimes(1);
  });
});

// ─── Family-aware mutations (delete/rename/reorder resolve owner) ──

describe('family-aware theme mutations', () => {
  function makeThemeForFamily(id: string, name: string) {
    return makeTheme(id, name);
  }

  it('deleteTheme resolves owning family even when active differs', () => {
    const p = makeThemeForFamily('P1', 'Pres Theme');
    const l = makeThemeForFamily('L1', 'Lyric Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [p], lyricThemes: [l] }));
    // active is presentation
    act(() => harness.current.theme.deleteTheme('L1'));
    expect(harness.current.theme.themesByType.lyric).toHaveLength(0);
    expect(harness.current.theme.themesByType.presentation).toHaveLength(1);
  });

  it('reorderTheme resolves owning family and passes correct themeType', async () => {
    const o1 = makeThemeForFamily('O1', 'Overlay One');
    const o2 = makeThemeForFamily('O2', 'Overlay Two');
    const harness = renderThemeHarness(makeSnapshot({ overlayThemes: [o1, o2] }));
    const setOrder = vi.fn().mockResolvedValue(createEmptyPatch(2));
    setCastApi({ setThemeOrder: setOrder });
    await act(async () => {
      await harness.current.theme.reorderTheme('O1', 1);
    });
    expect(setOrder).toHaveBeenCalledWith('O1', 'overlay', 1);
  });

  it('openThemeEditor switches active family so staged draft follows selection', () => {
    const p = makeThemeForFamily('P1', 'Pres Theme');
    const l = makeThemeForFamily('L1', 'Lyric Theme');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [p], lyricThemes: [l] }));
    expect(harness.current.theme.themeType).toBe('presentation');
    act(() => harness.current.theme.openThemeEditor('lyric', 'L1'));
    expect(harness.current.theme.themeType).toBe('lyric');
    expect(harness.current.theme.currentThemeId).toBe('L1');
  });

  it('themesByType contains all remaining families', () => {
    const p = makeThemeForFamily('P1', 'Pres');
    const l = makeThemeForFamily('L1', 'Lyric');
    const harness = renderThemeHarness(makeSnapshot({ presentationThemes: [p], lyricThemes: [l], overlayThemes: [] }));
    expect(harness.current.theme.themesByType.presentation).toHaveLength(1);
    expect(harness.current.theme.themesByType.lyric).toHaveLength(1);
    expect(harness.current.theme.themesByType.overlay).toHaveLength(0);
  });
});

// ─── Regression: no direct IPC outside the authoritative command ─────

describe('applyThemeToItem call-site boundary', () => {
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

  it('keeps direct applyThemeToItem calls confined to the authoritative command', () => {
    const rendererRoot = path.resolve(__dirname, '../../../../../../apps/cast/renderer');
    const authoritative = path.resolve(rendererRoot, 'contexts/asset-editor/use-theme-editor.ts');
    const files = walkFiles(rendererRoot);

    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      const occurrences = (source.match(/\bcastApi\.applyThemeToItem/g) ?? []).length;
      const resolved = path.resolve(file);
      if (resolved === authoritative) {
        expect(occurrences).toBe(1);
      } else {
        expect(occurrences).toBe(0);
      }
    }
  });
});

// ─── Lyric saving with a staged theme ───────────────────────────────

describe('saveLyric theme resolution', () => {
  const savedPatch = { version: 2, upserts: {}, deletes: {} };

  it('uses the persisted id of a staged theme and applies the returned patch', async () => {
    const harness = renderThemeHarness(makeSnapshot({ lyricThemes: [] }));

    const persistedId = 'persisted-theme-4';
    const createTheme = vi.fn().mockImplementation(async (input: { name: string; elements?: SlideElement[] }) => ({
      version: 1,
      upserts: { lyricThemes: [{ ...makeTheme(persistedId, input.name), elements: input.elements ?? [] }] },
      deletes: {},
    }));
    const saveLyric = vi.fn().mockResolvedValue({ itemId: 'NEW-L-2', patch: savedPatch });
    setCastApi({ createTheme, saveLyric });

    await act(async () => {
      harness.current.theme.setThemeType('lyric');
      harness.current.theme.createTheme('lyric');
    });
    const tempId = harness.current.theme.currentThemeId;

    await act(async () => {
      await harness.current.navigation.saveLyric({
        title: 'Song', themeId: tempId as Id, blankSlideMode: 'none', slides: [{ text: 'One' }],
      });
    });

    expect(saveLyric).toHaveBeenCalledTimes(1);
    expect(saveLyric.mock.calls[0][0]).toEqual({ title: 'Song', themeId: persistedId, blankSlideMode: 'none', slides: [{ text: 'One' }] });
  });

  it('sends no theme as null and lets a failed save reach the caller', async () => {
    const harness = renderThemeHarness(makeSnapshot());
    const saveLyric = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue({ itemId: 'L-1', patch: savedPatch });
    setCastApi({ saveLyric });
    const input = { lyricId: 'L-1', title: 'Song', themeId: null, blankSlideMode: 'none' as const, slides: [{ id: 's1', text: 'One' }] };

    await act(async () => {
      await expect(harness.current.navigation.saveLyric(input)).rejects.toThrow('disk full');
    });
    await act(async () => {
      await harness.current.navigation.saveLyric(input);
    });

    expect(saveLyric).toHaveBeenCalledTimes(2);
    expect(saveLyric.mock.calls[1][0]).toEqual(input);
  });
});
