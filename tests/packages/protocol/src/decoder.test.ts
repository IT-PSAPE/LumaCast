import type { Timer } from '@lumacast/composition';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  CodecError,
  decodeItemCreateInput,
  decodeSlideNotesUpdateInput,
  decodeSlideTagAssignInput,
  decodeTimer,
  decodeTriggerBindingCreateInput,
  decoders as d,
  type CodecContext,
  type Infer,
  type ItemCreateInput,
  type SlideNotesUpdateInput,
  type SlideTagAssignInput,
  type TriggerBindingCreateInput,
} from '@lumacast/protocol';

const ctx: CodecContext = { boundary: 'test', operation: 'decoder', path: '' };

describe('typed decoder combinators', () => {
  it('derives the static type from the decoder and builds the result field by field', () => {
    const decode = d.object({
      required: { id: d.string, kind: d.enumOf(['a', 'b'] as const) },
      optional: { count: d.finiteNumber, tags: d.arrayOf(d.string), parent: d.nullable(d.string) },
    });
    const result = decode({ id: 'x', kind: 'a', tags: ['t'], parent: null }, ctx);
    expect(result).toEqual({ id: 'x', kind: 'a', tags: ['t'], parent: null });
    expectTypeOf(result).toEqualTypeOf<{
      id: string;
      kind: 'a' | 'b';
      count?: number;
      tags?: string[];
      parent?: string | null;
    }>();
  });

  it('rejects unknown keys, bad fields and reports the field path', () => {
    const decode = d.object({ required: { id: d.string }, optional: { n: d.finiteNumber } });
    expect(() => decode({ id: 'x', extra: 1 }, ctx)).toThrow(/extra: unknown field/);
    expect(() => decode({ id: 1 }, ctx)).toThrow(/id: must be a string/);
    expect(() => decode({ id: 'x', n: Number.NaN }, ctx)).toThrow(/n: must be a finite number/);
    expect(() => decode([], ctx)).toThrow(/must be an object/);
    expect(() => decode({ id: 'x' }, ctx)).not.toThrow();
    try {
      d.arrayOf(d.string)(['a', 2], { ...ctx, path: 'ids' });
      throw new Error('expected a CodecError');
    } catch (error) {
      expect(error).toBeInstanceOf(CodecError);
      expect((error as CodecError).fieldPath).toBe('ids[1]');
    }
  });

  it('omits optional fields that are undefined and applies defaults to required ones', () => {
    const decode = d.object({ required: { to: d.defaulted(d.nullable(d.string), null) }, optional: { n: d.finiteNumber } });
    expect(decode({ n: undefined }, ctx)).toEqual({ to: null });
    expect('n' in decode({ n: undefined }, ctx)).toBe(false);
  });

  it('runs cross-field refinements', () => {
    const decode = d.object(
      { required: { lo: d.finiteNumber, hi: d.finiteNumber } },
      { refine: ({ lo, hi }, context) => { if (lo > hi) throw new CodecError(context, 'lo must be <= hi'); } },
    );
    expect(() => decode({ lo: 2, hi: 1 }, ctx)).toThrow(/lo must be <= hi/);
    expect(decode({ lo: 1, hi: 2 }, ctx)).toEqual({ lo: 1, hi: 2 });
  });
});

// Type-level drift guards: each migrated decoder's inferred type must equal the
// declared wire type in both directions. A field added to (or removed from) the
// type without the decoder, or vice versa, fails `npm run typecheck` here.
describe('decoder/type parity', () => {
  it('matches the declared RPC and persisted types', () => {
    expectTypeOf<Infer<typeof decodeSlideNotesUpdateInput>>().toEqualTypeOf<SlideNotesUpdateInput>();
    expectTypeOf<Infer<typeof decodeItemCreateInput>>().toEqualTypeOf<ItemCreateInput>();
    expectTypeOf<Infer<typeof decodeSlideTagAssignInput>>().toEqualTypeOf<SlideTagAssignInput>();
    expectTypeOf<Infer<typeof decodeTriggerBindingCreateInput>>().toEqualTypeOf<TriggerBindingCreateInput>();
    expectTypeOf<Infer<typeof decodeTimer>>().toEqualTypeOf<Timer>();
  });

  it('keeps the migrated decoders behaviourally strict', () => {
    expect(() => decodeSlideNotesUpdateInput({ slideId: 's', notes: 'n', extra: true }, ctx)).toThrow(/unknown field/);
    expect(decodeTriggerBindingCreateInput({ triggerType: 'slide.take', targetType: 'cue', targetId: 'c' }, ctx).sourceId).toBeNull();
    expect(() => decodeSlideTagAssignInput({ slideIds: ['a', 'a'], tagId: null }, ctx)).toThrow(/duplicate/);
    expect(() => decodeItemCreateInput({ type: 'presentation', blankSlideMode: 'start' }, ctx)).toThrow(/only supported for lyrics/);
  });
});
