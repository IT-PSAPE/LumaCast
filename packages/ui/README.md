# @lumacast/ui

Shared, domain-agnostic UI primitives for every LumaCast app, built on Base UI and Tailwind v4, plus the design-token contract in `theme.css` (colours, radius/spacing scales, and shadow, z-index and motion tokens).

- Entry: `src/index.ts`; styles: `@lumacast/ui/theme.css`
- Depends on: `@lumacast/kernel`; peers `@base-ui/react`, `react`
- Used by: all six apps

Rules: use tokens, not raw hex/radius values; new exports are additive (`Button` replaces the deprecated `ReacstButton` alias); every primitive has a test under `tests/packages/ui/src` (accessibility helper: `a11y.ts`).

## Component inventory

| Area | Components |
| --- | --- |
| Actions | `Button` (`ReacstButton` deprecated alias), `ReacstButtonGroup`, `PlainButton`, `Toggle` (pressed button), `SegmentedControl` |
| Form | `Field`, `TextField`, `Input` (bare input), `Textarea`, `NumberField` (committed or `raw` text mode), `Select`, `Checkbox`, `Switch` (`native`, `inlineLabel`), `Slider`, `RangeSlider`, `ColorSlider` (hue/alpha), `ColorField`, `Rating` |
| Overlays | `Modal` (`hideHeader`, `placement="top"`), `ConfirmProvider`/`useConfirm`, `Popover`, `Tooltip`, `Toaster`/`useToast`, `DropdownMenu` (`Item`/`Separator`/`Submenu`/`Row`, `matchTriggerWidth`), `ContextMenu`, `Menubar` |
| Layout | `Panel`, `Section`, `Sidebar`, `Toolbar`, `StatusBar`, `Split`, `PanelResize`, `ResizeHandle`, `WindowChrome`, `ScrollArea`, `Separator`, `Tabs`, `Accordion` (`Trigger`/`Content`, `useAccordionItem`) |
| Collections | `ListRow` (single-line), `Tile` (selectable card with `Media`/`Caption`/`Overlay`) |
| Status | `Badge`, `StatusDot`, `Tally` (red = on air), `Banner`, `Progress`, `Meter`, `Spinner`, `EmptyState` |
| Text and utilities | `Title`, `Paragraph`, `Label`, `TextBlock`, `cn`, `clsx`, `cv` |
