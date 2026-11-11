import { kernel } from '@lumacast/kernel';
import { composition } from '@lumacast/composition';
import { protocol } from '@lumacast/protocol';
import type { engine as self } from '@lumacast/engine';
// ndi-native is runtime-loaded and governed by the engine-session rule.
import { ndinative } from '@lumacast/ndi-native';
export const engine = [kernel, composition, protocol, ndinative];
export type Self = typeof self;
