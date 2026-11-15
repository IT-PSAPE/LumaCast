# ADR-0142: LumaChord collects referenced media into a portable project copy

## Status

Implemented

## Context

LumaChord v2 projects can store media paths relative to the project file.
Projects created from external audio and background files normally retain
absolute references to those files. Moving such a project alone can leave
its media unresolved. A copied project needs an independent recovery identity
and a folder containing its referenced media.

## Decision

`File > Collect Media…` creates a new, uniquely named folder under a
user-selected parent directory. It snapshots the current in-memory project,
assigns the copy a new project ID, copies each distinct referenced audio or
background file into `Media/`, and writes the `.lumachord` file last. The v2
project writer stores the copied media references as forward-slash relative
paths. The resulting folder is the unit the user moves.

Only media already admitted by main for the matching media kind can be
collected. Main revalidates each source as a regular file with an allowed type
and an admitted size before copying. It streams bytes and checks that the
file remains stable. Main sanitizes names and handles filename collisions for
case-insensitive Windows and macOS filesystems. The operation reports actual
copied bytes, can be cancelled, and drains on window retirement. A caught
failure or cancellation cleans up paths owned by the operation.

The project is published only after the media copies. On filesystems with
hard-link support, the fully written project file is published atomically and
without replacement. Removable or network volumes that reject hard links use
an exclusive copy fallback. An abrupt process or system failure can therefore
leave an incomplete folder, including a partial `.lumachord` file during that
fallback. The project becomes usable after the copy completes. Users can
remove an incomplete folder. Text keeps its font-family reference and uses
fonts installed on the destination system.

## Consequences

- A moved folder reads media from its own `Media/` directory when reopened.
- The copied snapshot contains current edits and has a distinct project ID
  for recovery.
- Collection requires temporary space for a complete copy and may be
  cancelled before publication.
