import { hasPrimaryModifier } from '@lumacast/commands';
import { castApi } from '@renderer/runtime/cast-gateway';

type Modifiers = Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Match the platform's primary modifier without accepting extra modifiers. */
export function isEditorMod(event: Modifiers, shift = false): boolean {
  return hasPrimaryModifier(event, castApi?.platform === 'darwin' ? 'darwin' : 'other')
    && !event.altKey && event.shiftKey === shift;
}

export function isEditorComposition(event: KeyboardEvent): boolean {
  return event.isComposing || event.key === 'Dead' || event.getModifierState?.('AltGraph') === true;
}
