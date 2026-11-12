# ADR-0135: The SQLite repository is composed from per-aggregate modules

## Status

Accepted

## Context

`packages/persistence-sqlite/src/store.ts` was one 7.7k-line `CastRepository`
class: about 100 public methods, 135 private helpers and 380 inline SQL
statements covering every aggregate (playlists, items, slides, themes, media,
automation, backups). Reading, reviewing or testing one aggregate meant
navigating the whole file, and the SQL was untraceable from the call sites.

The methods call each other freely across aggregates (a theme delete rewrites
slides, a slide delete cascades to playlists), so a linear class-inheritance
chain or isolated per-aggregate classes would have required restructuring
behaviour, which this change must not do.

## Decision

- `store.ts` keeps the connection owner (`db`, `patchVersion`, `dbPath`,
  `close`) and the public name `CastRepository`. Behaviour lives in
  `repositories/<aggregate>.ts` modules, each exporting a public `*Api` group
  and a `*Internals` group built with `defineMethods`, whose `this` is the
  composed `RepositoryContext`. Groups are installed on the prototype, so the
  runtime surface is the same as the single class had.
- Each module declares its method signatures once, as an interface (`*Api`,
  `*Internals`). The interfaces, not `typeof` of the implementations, feed
  `RepositoryContext`, which avoids a circular type inference between modules.
  `CastRepository`'s public type is the core class plus the `*Api`
  interfaces only; internals are never on it.
- SQL is a named `SQL` constant per module (for example
  `SQL.selectTimersById`). Statements with interpolated table or column names
  stay inline at the call site, because they are built from validated
  identifiers.
- `tests/packages/persistence-sqlite/src/facade-surface.test.ts` pins the
  public method set at runtime and in the type (`keyof CastRepository`).

## Consequences

- The only cast is the constructor re-typing in `store.ts`; TypeScript cannot
  see `Object.assign` onto a prototype. Declaration merging (`interface` plus
  `class`) would remove it but is banned by `no-unsafe-declaration-merging`.
- Adding a method means adding it to a module's object and its interface; the
  compiler fails if the two disagree or if a caller uses an undeclared method.
- Alternatives rejected: per-aggregate classes with injected collaborators
  (a behavioural redesign of cross-aggregate transactions), and a linear
  inheritance chain (breaks on the cyclic calls above).
