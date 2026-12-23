import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { SlideElement } from '@lumacast/composition';
import { createTestRepository, type CastRepository } from '@lumacast/persistence-sqlite';
import { validateBundleManifest } from '@lumacast/protocol';

function project() {
  const handle = createTestRepository({ seed: false });
  onTestFinished(() => {
    handle.close();
    handle.cleanup();
  });
  return { repo: handle.repository, root: handle.paths.root };
}

function textElement(id: string, text: string, slideId = 'x'): SlideElement {
  return {
    id, slideId, type: 'text', x: 0, y: 0, width: 200, height: 80, rotation: 0, opacity: 1, zIndex: 1,
    layer: 'content', createdAt: '2026-01-01', updatedAt: '2026-01-01',
    payload: { text, fontFamily: 'Arial', fontSize: 18, color: '#000000', alignment: 'left' },
  };
}

function imageElement(id: string, src: string): SlideElement {
  return { ...textElement(id, ''), type: 'image', payload: { src, fit: 'contain' } };
}

function presentation(repo: CastRepository, title: string, text: string) {
  const { itemId, patch } = repo.createItem({ type: 'presentation', title });
  const slideId = patch.upserts.slides![0].id;
  repo.createElement({ ...textElement('e', text), slideId });
  return { itemId, slideId };
}

/** An automation with one overlay cue, started from a slide of an item. */
function automationWithOverlayCue(repo: CastRepository, overlayId: string, name = 'Lower third on') {
  const { itemId, slideId } = presentation(repo, 'Sermon', 'Hello');
  const cue = repo.createCue({ kind: 'overlay.activate', payload: { overlayId } }).upserts.cues![0];
  const automation = repo.createAutomation({ name, steps: [{ kind: 'cue', cueId: cue.id }] }).upserts.automations![0];
  const trigger = repo.createTriggerBinding({
    triggerType: 'slide.take', sourceId: slideId, targetType: 'automation', targetId: automation.id,
  }).upserts.triggerBindings![0];
  return { itemId, slideId, cue, automation, trigger };
}

const noChoices = { decisions: [], connections: [] };

describe('Cast bundle import conflicts', () => {
  describe('same-name presentation', () => {
    function setup() {
      const { repo: source } = project();
      const { repo: target } = project();
      const { itemId } = presentation(source, 'Opening', 'From the file');
      source.createSlide({ presentationId: itemId });
      const local = presentation(target, ' opening ', 'Local');
      target.createTriggerBinding({
        triggerType: 'slide.take', sourceId: local.slideId, targetType: 'cue',
        targetId: target.createCue({ kind: 'overlay.clearAll', payload: {} }).upserts.cues![0].id,
      });
      const manifest = source.exportBundle({ itemIds: [itemId] });
      return { target, manifest, local };
    }

    it('lists the conflict by name, ignoring case and spacing', () => {
      const { target, manifest } = setup();
      const inspection = target.inspectImportBundle(manifest);
      expect(inspection.conflicts).toEqual([
        { key: `presentation:${manifest.items[0].id}`, kind: 'presentation', name: 'Opening' },
      ]);
      expect(inspection.contentCount).toBe(1);
      expect(inspection.connections).toEqual([]);
    });

    it('skips it when no decision is made', () => {
      const { target, manifest, local } = setup();
      const { snapshot } = target.finalizeImportBundle(manifest, noChoices);
      expect(snapshot.presentations).toHaveLength(1);
      expect(snapshot.slides.filter((slide) => slide.presentationId === local.itemId)).toHaveLength(1);
      const texts = snapshot.slideElements.map((element) => (element.payload as { text?: string }).text);
      expect(texts).toContain('Local');
      expect(texts).not.toContain('From the file');
    });

    it('adds a second row on keep-both', () => {
      const { target, manifest, local } = setup();
      const key = `presentation:${manifest.items[0].id}`;
      const { snapshot, pending } = target.finalizeImportBundle(manifest, { decisions: [{ key, action: 'keep-both' }], connections: [] });
      expect(pending).toEqual([]);
      expect(snapshot.presentations).toHaveLength(2);
      const added = snapshot.presentations.find((item) => item.id !== local.itemId)!;
      expect(added.title).toBe('Opening');
      expect(snapshot.slides.filter((slide) => slide.presentationId === added.id)).toHaveLength(2);
      expect(snapshot.slides.filter((slide) => slide.presentationId === local.itemId)).toHaveLength(1);
    });

    it('keeps the local id and swaps slides, dropping the old slide triggers, on replace', () => {
      const { target, manifest, local } = setup();
      expect(target.getSnapshot().triggerBindings).toHaveLength(1);
      const key = `presentation:${manifest.items[0].id}`;
      const { snapshot } = target.finalizeImportBundle(manifest, { decisions: [{ key, action: 'replace' }], connections: [] });
      expect(snapshot.presentations).toHaveLength(1);
      expect(snapshot.presentations[0]).toMatchObject({ id: local.itemId, title: 'Opening' });
      const slides = snapshot.slides.filter((slide) => slide.presentationId === local.itemId);
      expect(slides).toHaveLength(2);
      expect(slides.map((slide) => slide.id)).not.toContain(local.slideId);
      const texts = snapshot.slideElements.map((element) => (element.payload as { text?: string }).text);
      expect(texts).toContain('From the file');
      expect(texts).not.toContain('Local');
      expect(snapshot.triggerBindings).toEqual([]);
    });

    it('uses the local theme for items when the theme is skipped, and replaces a theme in place', () => {
      const { repo: source } = project();
      const { repo: target } = project();
      const sourceTheme = source.createTheme({ themeType: 'presentation', name: 'Main', elements: [textElement('t', 'File theme')] }).upserts.presentationThemes![0];
      const { itemId } = source.createItem({ type: 'presentation', title: 'Opening', themeId: sourceTheme.id });
      const localTheme = target.createTheme({ themeType: 'presentation', name: 'main' }).upserts.presentationThemes![0];
      const manifest = source.exportBundle({ itemIds: [itemId] });
      expect(target.inspectImportBundle(manifest).conflicts).toEqual([
        { key: `theme:${sourceTheme.id}`, kind: 'theme', name: 'Main' },
      ]);

      const skipped = target.finalizeImportBundle(manifest, noChoices).snapshot;
      expect(skipped.presentationThemes).toHaveLength(1);
      expect(skipped.presentations[0].themeId).toBe(localTheme.id);

      const replaced = target.finalizeImportBundle(manifest, {
        decisions: [{ key: `theme:${sourceTheme.id}`, action: 'replace' }], connections: [],
      }).snapshot;
      expect(replaced.presentationThemes).toHaveLength(1);
      expect(replaced.presentationThemes[0]).toMatchObject({ id: localTheme.id, name: 'Main' });
      expect(replaced.presentationThemes[0].elements).toMatchObject([{ payload: { text: 'File theme' } }]);
    });
  });

  it('round-trips an automation, its cue and its slide trigger into an empty project', () => {
    const { repo: source } = project();
    const { repo: target } = project();
    const overlay = source.createOverlay({ name: 'Lower third', elements: [textElement('o', 'Name')] }).upserts.overlays![0];
    const { itemId, slideId, cue, automation, trigger } = automationWithOverlayCue(source, overlay.id);
    const manifest = source.exportBundle({ itemIds: [itemId], overlayIds: [overlay.id], automationIds: [automation.id] });
    expect(manifest).toMatchObject({ version: 4, externalTargets: [] });
    expect(manifest.cues).toMatchObject([{ id: cue.id, kind: 'overlay.activate', payload: { overlayId: overlay.id } }]);
    expect(manifest.triggers).toMatchObject([{ id: trigger.id, sourceId: slideId, targetType: 'automation', targetId: automation.id }]);

    const inspection = target.inspectImportBundle(manifest);
    expect(inspection.conflicts).toEqual([]);
    expect(inspection.connections).toEqual([]);
    expect(inspection.contentCount).toBe(3);

    const { snapshot, pending } = target.finalizeImportBundle(manifest, noChoices);
    expect(pending).toEqual([]);
    const [newOverlay] = snapshot.overlays;
    const [newCue] = snapshot.cues;
    const [newAutomation] = snapshot.automations;
    const [newTrigger] = snapshot.triggerBindings;
    expect(newOverlay.id).not.toBe(overlay.id);
    expect(newCue.id).not.toBe(cue.id);
    expect(newAutomation.id).not.toBe(automation.id);
    expect(newCue.payload).toEqual({ overlayId: newOverlay.id });
    expect(newAutomation.steps).toMatchObject([{ kind: 'cue', cueId: newCue.id }]);
    expect(newTrigger).toMatchObject({
      triggerType: 'slide.take', targetType: 'automation', targetId: newAutomation.id,
      sourceId: snapshot.slides.find((slide) => slide.presentationId === snapshot.presentations[0].id)!.id,
    });
  });

  it('never exports playlists, app.startup triggers, or triggers for automations that stay behind', () => {
    const { repo } = project();
    const { itemId, slideId, automation } = automationWithOverlayCue(repo, repo.createOverlay({ name: 'Logo' }).upserts.overlays![0].id);
    repo.createTriggerBinding({ triggerType: 'app.startup', sourceId: null, targetType: 'automation', targetId: automation.id });
    repo.createPlaylist('Sunday');
    const manifest = repo.exportBundle({ itemIds: [itemId] });
    expect(manifest.triggers).toEqual([]);
    expect(manifest.automations).toEqual([]);
    expect(manifest).not.toHaveProperty('playlists');
    expect(manifest.items[0].slides[0].id).toBe(slideId);
  });

  it('points a slide cue at the imported slide, and leaves triggers that are not of a slide behind', () => {
    const { repo: source } = project();
    const { repo: target } = project();
    const { itemId, slideId } = presentation(source, 'Sermon', 'Hello');
    const otherSlideId = source.createItem({ type: 'presentation', title: 'Welcome' }).patch.upserts.slides![0].id;
    const [here, elsewhere] = [slideId, otherSlideId]
      .map((id) => source.createCue({ kind: 'slide.show', payload: { slideId: id } }).upserts.cues![0]);
    const automation = source.createAutomation({ name: 'Go', steps: [{ kind: 'cue', cueId: here.id }, { kind: 'cue', cueId: elsewhere.id }] }).upserts.automations![0];
    const start = { targetType: 'automation', targetId: automation.id } as const;
    source.createTriggerBinding({ ...start, triggerType: 'item.live', sourceId: itemId });
    source.createTriggerBinding({ ...start, triggerType: 'clock.time', sourceId: null, config: { time: '13:00', days: [0] } });
    const manifest = source.exportBundle({ itemIds: [itemId], automationIds: [automation.id] });
    expect(manifest.triggers).toEqual([]);
    const { snapshot } = target.finalizeImportBundle(manifest, noChoices);
    const payloads = snapshot.automations[0].steps.map((step) => snapshot.cues.find(({ id }) => step.kind === 'cue' && id === step.cueId)?.payload);
    expect(payloads).toEqual([{ slideId: snapshot.slides[0].id }, elsewhere.payload]);
  });

  describe('external cue targets', () => {
    function setup() {
      const { repo: source } = project();
      const overlay = source.createOverlay({ name: 'Lower third' }).upserts.overlays![0];
      const { automation, cue } = automationWithOverlayCue(source, overlay.id);
      const manifest = source.exportBundle({ itemIds: [], automationIds: [automation.id] });
      return { manifest, overlay, cue };
    }

    it('lists the overlay by name in the file', () => {
      const { manifest, overlay } = setup();
      expect(manifest.overlays).toEqual([]);
      expect(manifest.externalTargets).toEqual([{ kind: 'overlay', id: overlay.id, name: 'Lower third' }]);
    });

    it('connects to a local overlay with the same name without asking', () => {
      const { manifest } = setup();
      const { repo: target } = project();
      const local = target.createOverlay({ name: 'lower THIRD' }).upserts.overlays![0];
      expect(target.inspectImportBundle(manifest).connections).toEqual([]);
      const { snapshot, pending } = target.finalizeImportBundle(manifest, noChoices);
      expect(pending).toEqual([]);
      expect(snapshot.cues[0].payload).toEqual({ overlayId: local.id });
    });

    it('lists one connection and leaves the new cue pending when nothing matches', () => {
      const { manifest, overlay } = setup();
      const { repo: target } = project();
      const inspection = target.inspectImportBundle(manifest);
      expect(inspection.connections).toEqual([
        { key: `overlay:${overlay.id}`, kind: 'overlay', name: 'Lower third', usedIn: ['Lower third on'] },
      ]);
      const { snapshot, pending } = target.finalizeImportBundle(manifest, noChoices);
      expect(snapshot.cues).toHaveLength(1);
      expect(pending).toEqual([{
        key: `overlay:${overlay.id}`, kind: 'overlay', name: 'Lower third', usedIn: ['Lower third on'],
        cueIds: [snapshot.cues[0].id],
      }]);
      expect(snapshot.cues[0].payload).toEqual({ overlayId: overlay.id });
    });

    it('connects the cue to the overlay chosen in the dialog', () => {
      const { manifest, overlay } = setup();
      const { repo: target } = project();
      const other = target.createOverlay({ name: 'Something else' }).upserts.overlays![0];
      const { snapshot, pending } = target.finalizeImportBundle(manifest, {
        decisions: [], connections: [{ key: `overlay:${overlay.id}`, targetId: other.id }],
      });
      expect(pending).toEqual([]);
      expect(snapshot.cues[0].payload).toEqual({ overlayId: other.id });
    });
  });

  describe('missing media', () => {
    it('lists it at inspect, keeps the missing source, and reports it pending with its library row', () => {
      const { repo: source, root } = project();
      const { repo: target } = project();
      const missing = path.join(root, 'gone.png');
      const { itemId, slideId } = presentation(source, 'Photos', 'x');
      source.createElement({ ...imageElement('img', missing), slideId });
      const manifest = source.exportBundle({ itemIds: [itemId] });

      const inspection = target.inspectImportBundle(manifest);
      expect(inspection.connections).toEqual([
        { key: `media:${missing}`, kind: 'media', name: 'gone.png', usedIn: ['Photos'], mediaType: 'image' },
      ]);

      const { snapshot, pending } = target.finalizeImportBundle(manifest, noChoices);
      expect(snapshot.presentations).toHaveLength(1);
      const asset = snapshot.mediaAssets.find((row) => row.type === 'image')!;
      expect(asset.src).toBe(missing);
      expect(snapshot.slideElements.find((row) => row.type === 'image')?.payload).toMatchObject({ src: missing });
      expect(pending).toEqual([{
        key: `media:${missing}`, kind: 'media', name: 'gone.png', usedIn: ['Photos'], mediaType: 'image',
        cueIds: [], mediaAssetId: asset.id,
      }]);
    });
  });

  it('imports the items of a v3 file and ignores its playlists', () => {
    const { repo } = project();
    const manifest = validateBundleManifest({
      format: 'cast-deck-bundle', version: 3, exportedAt: '2026-01-01', mediaReferences: [],
      themes: [], items: [{
        id: 'item', type: 'presentation', title: 'Opening', themeId: null, order: 0,
        slides: [{ id: 'slide', width: 1280, height: 720, order: 0, notes: '', elements: [] }],
      }],
      playlists: [{
        id: 'playlist', name: 'Sunday', order: 0,
        rows: [{ id: 'row', kind: 'item', presentationId: 'item', lyricId: null, order: 0 }],
      }],
    });
    expect(repo.inspectImportBundle(manifest)).toMatchObject({ contentCount: 1, conflicts: [], connections: [] });
    const { snapshot, pending } = repo.finalizeImportBundle(manifest, noChoices);
    expect(pending).toEqual([]);
    expect(snapshot.presentations).toMatchObject([{ title: 'Opening' }]);
    expect(snapshot.playlists).toEqual([]);
  });
});
