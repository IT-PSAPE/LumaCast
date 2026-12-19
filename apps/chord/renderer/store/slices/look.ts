// Theme, background, composition, audio and title actions.
import { scaleThemeToComposition, findPreset } from '../../../shared/theme-presets';
import type { ChordStoreImpl, SliceContext } from '../internal';

type LookSlice = Pick<ChordStoreImpl,
  | 'setTheme' | 'applyPreset' | 'setBackground' | 'setComposition' | 'setAudio' | 'setTitle' | 'markMediaMissing'>;

export function createLookSlice({ get, set, updateProject }: SliceContext): LookSlice {
  return {
    // ── Look ─────────────────────────────────────────────────────────
    setTheme: (patch) => {
      const keys = Object.keys(patch);
      const onlyPresetId = keys.length === 1 && keys[0] === 'presetId';
      get().updateProject('Edit theme', (draft) => {
        draft.theme = { ...draft.theme, ...patch, ...(onlyPresetId ? {} : { presetId: 'custom' }) };
      });
    },

    applyPreset: (presetId) => {
      const preset = findPreset(presetId);
      if (!preset) return;
      get().updateProject('Apply preset', (draft) => {
        draft.theme = { ...preset.theme, presetId: preset.id };
      });
    },

    setBackground: (background, url) => {
      updateProject('Edit background', (draft) => {
        draft.background = background;
      }, { backgroundUrl: url });
    },

    setComposition: (patch) => {
      const current = get().document.project.composition;
      const next = { ...current, ...patch };
      const sizeChanged = next.width !== current.width || next.height !== current.height;
      get().updateProject('Edit composition', (draft) => {
        if (sizeChanged) draft.theme = scaleThemeToComposition(draft.theme, current, next);
        draft.composition = next;
      });
    },

    setAudio: (audio, url) => {
      updateProject(audio ? 'Set audio' : 'Remove audio', (draft) => {
        draft.audio = audio;
      }, { audioUrl: url });
    },

    markMediaMissing: (channel) => {
      if (get().mediaMissing[channel]) return;
      set((state) => ({ mediaMissing: { ...state.mediaMissing, [channel]: true } }));
    },

    setTitle: (title) => {
      get().updateProject('Rename project', (draft) => {
        draft.title = title;
      });
    },
  };
}
