# @lumacast/canvas

Konva rendering and editing for resolved scenes. Import from the package root.

## Rendering

The stage draws `RenderScene` values from `@lumacast/composition` and never reads
storage. Inline text editing and canvas text must share the layout logic.
Font availability changes invalidate measured text.

## Resources

Release retained image handles on unmount. Image and video caches own their
resource lifetimes, and image eviction can leave a placeholder until reloaded.
