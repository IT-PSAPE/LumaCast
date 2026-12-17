# @lumacast/ui

Shared, domain-agnostic UI primitives for every LumaCast app, built on Base UI and Tailwind v4, plus the design-token contract in `theme.css` (colours, radius/spacing scales, and shadow, z-index and motion tokens).

- Entry: `src/index.ts`; styles: `@lumacast/ui/theme.css`
- Depends on: `@lumacast/kernel`; peers `@base-ui/react`, `react`
- Used by: all six apps

Use semantic tokens from `theme.css`. Compose content inside regions with `Heading`, `Body`, and `Label`. Component tests live under `tests/packages/ui/src`.

Compose form labels, hints, and errors with `Field.Label`, `Field.Hint`, and `Field.Error` around a bare control. A standalone control with no field label needs an accessible name. Checkbox keeps its own label as part of its click target.

## Component inventory

| Area | Components |
| --- | --- |
| Actions | `Button` and `Button.Icon` (`primary` for the main action of an area, `default`, `ghost`, `danger`), `Link` for navigation, `ToggleGroup` for independent pressed actions, and single-select `SegmentedControl` |
| Form | `Field`, `TextField`, `NumberField` (committed or `raw` text mode), `Input` (`chrome="none"` for a box supplied by the caller), `Textarea`, `Select`, `Checkbox`, `Switch`, `Slider` (a bar with its `label` and `Slider.Value` inside; up to 20 steps show as dots), `RangeSlider`, `ColorField`, and `Rating` |
| Overlays | `Modal` with `Header`/`Body`/`Footer`, `ConfirmProvider`/`useConfirm`, `Popover.Root`/`Trigger`/`Content`, `Tooltip`, `Toaster`/`useToast`, `DropdownMenu`, `ContextMenu`, and `Menubar` |
| Layout | `Panel`, `Section`, `Sidebar`, `Toolbar` (`Button` for roving actions, `Group`, `Start`/`Center`/`End`, `Separator`, `Spacer`, `floating`), `StatusBar`, `StatusFigures` (network, dropped frames, CPU, memory, disk, FPS for `StatusBar.End`; unknown figures are left out), `Split`, `ResizeHandle` (`panel` variant), `WindowChrome`, `ScrollArea`, `Separator`, `Tabs`, `Accordion` (`Trigger`/`Content`, `keepMounted`, `useAccordionItem`) |
| Collections | `ListRow` with leading/content/trailing/actions regions and `Tile` with vertical or horizontal orientation and `Media`/`Caption`/`Overlay` parts |
| Status | `Badge`, `StatusDot`, `Banner`, `Progress`, `AudioMeter`, `VolumeMeter`, `Spinner`, `EmptyState` |
| Text and utilities | `Heading`, `Body`, `Label`, `TextBlock`, `cn`, `clsx`, `cv` |

Banners and toasts place dismiss at the trailing edge of the message row. Compose `Banner.Dismiss` beside `Banner.Content`; put recovery or follow-up buttons in `Banner.Actions` below the copy. Action rows wrap when space is limited.

Set `distribution="equal"` to give a toolbar's direct buttons equal width. Set `iconTone="brand"` to use the brand color for enabled toolbar icons.

Use `<EmptyState.Root fill>` when the empty state occupies an entire bounded pane. Section-level placeholders retain their default sizing.

Audio meters retain the dim zone bands at silence. Use `inactive` for a channel that is not going out (muted, or not on Program): the same bands in greys. `VolumeMeter` takes a level for each side measured after the gain, and its handle shares the meter's scale, so a level never shows past it.
