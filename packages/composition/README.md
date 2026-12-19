# @lumacast/composition

Process-neutral visual document types, rich text, themes and resolved scenes.

## Ownership

Domain types describe persisted shapes. Decode untrusted input through
`@lumacast/protocol`. A scene contains the data needed for rendering without
database access.

Theme inheritance preserves authored text and explicit overrides when a theme
changes. Use the package's theme helpers to resolve and stamp inherited values.
