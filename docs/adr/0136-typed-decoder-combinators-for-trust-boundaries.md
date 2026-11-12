# ADR-0136: Trust-boundary codecs derive their types from typed decoders

## Status

Accepted

## Context

`packages/protocol/src/codecs.ts` validated each wire shape field by field and
then returned `value as unknown as T`. Sixty such casts meant a field added to
`T` but forgotten in the validator compiled and passed review; the cast, not
the validator, defined the static type.

## Decision

- `packages/protocol/src/decoder.ts` adds a small combinator set
  (`object`, `arrayOf`, `nullable`, `enumOf`, `defaulted`, primitives) where a
  `Decoder<T>` returns a value built from its validated parts. `object`
  rejects unknown keys by default, supports cross-field `refine`, and builds a
  new result, so no field is returned unchecked.
- The strict, fully described shapes (RPC inputs, slide tags, timers, item
  references) are `Decoder<DeclaredType>` constants, so `tsc` rejects a decoder
  that can return something other than the declared type.
  `tests/packages/protocol/src/decoder.test.ts` additionally asserts
  `Infer<typeof decoder>` equals the declared type, which catches the reverse
  drift (a field added to the type only).
- The lenient structural codecs (slide element payloads, bundle manifests,
  legacy shapes, snapshot patches) validate some fields and trust the rest of a
  wide declared type. They promote through one named function,
  `promoteValidated<T>` in `codec-core.ts`, instead of scattered
  `as unknown as`, so every unchecked promotion is greppable.
- `theme-inheritance.ts` reads and writes elements as records through
  `Reflect` and a copying `fieldsOf` helper instead of casts.

## Consequences

- Migrated decoders return a rebuilt object; callers that relied on the input
  object's identity or on extra `undefined` keys must not. Error text keeps the
  `<path>: must be ...` form.
- `ElementCreateInput` and `ElementUpdateInput` stay lenient because their
  payload type depends on a sibling field the combinators cannot yet express.
