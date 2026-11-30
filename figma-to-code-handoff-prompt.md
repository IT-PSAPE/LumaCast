# Hand-off: bring `packages/ui` and LumaStream in line with the Luma Suite Figma file

You are taking over the **code side** of a design-system clean-up. The design side was done in Figma and is the
owner's source of design intent. **Your job is to change the code now** so `packages/ui` and the apps match that
intent — then review your own work repeatedly with sub-agents, and only when you're confident everything is applied,
report back with a list of what remains outside the design (see §7–§9).

Read this whole prompt before starting. Follow the repo's `AGENTS.md` (no branches, commits, pushes or PRs without
explicit permission; smallest relevant verification; report implemented / verified / deferred separately).

---

## 1. Why this exists (owner's context — keep it in mind for every decision)

- The owner pulled every UI element out of code into Figma because the codebase had become unmanageable: components
  looked universal but were only used in one place, so changing one meant hunting down near-duplicates everywhere.
  **The Figma file is the inventory where they decide what the design system should be; code then follows it.**
- The biggest failure mode to avoid is the **snowball**: creating new components instead of reusing or adapting the ones
  that exist. Every new component is maintenance debt.
- Earlier agents (including design agents) repeatedly:
  - recreated components instead of reusing them (e.g. a "Scene item", "Dock header", "Source select" — all deleted;
    they were really Tile, Panel and Select),
  - added a slot or boolean for every sub-part instead of one region slot,
  - used raw values instead of the design tokens,
  - copied code mechanically without questioning whether it was normal UI,
  - claimed work was done without verifying it.
  Do not repeat these.

## 2. Principles the owner expects you to apply

1. **Reuse before you create.** Before proposing any new component: find the existing one; if it almost fits, propose
   adapting it (a new variant, prop or part) so existing call sites keep working; consider a third-party/standard
   perspective (Radix / Base UI / shadcn naming and anatomy). Only if nothing can be adapted, propose a new component —
   with the reason — and never create it without approval. App-specific components are the exception, not the rule
   (today the only accepted Stream-specific component is the **Mixer channel**).
2. **Composition over booleans** ("composition is all you need"). A part that can be absent is composed in or left out —
   not toggled with a boolean prop. In Figma, "off = not rendered".
3. **Region slots, not part slots.** A composite exposes one slot per *layout region* (e.g. Panel: header content ·
   header actions · body · footer). Inside a region there are no further slots or per-part toggles; the content is
   composed from parts (text part, icon, badge, button). Whole-region toggles only where code renders a region
   optionally (Panel footer/subheader, Modal header, Field hint). Leaf controls (Button, Button.Icon, Link, Tab, Menu
   item, SegmentedControl item) keep a fixed anatomy.
4. **Text is a part.** Text inside composites uses the Typography parts (Title / Paragraph / Label) with `level`,
   `tone` (primary · secondary · muted · error) and, for Label, `weight` (regular · strong). Callers change text, not
   colours or font weights, so a change to the part propagates everywhere.
5. **Design system only.** No raw colours, spacing, radii or font sizes. Use the tokens in `theme.css` (names now
   match Figma's: `--space-*`, `--radius-hairline|control|container|surface|full`, colour vars). A missing token is
   a change-list item, not an inline value.
6. **Normal UI.** Prefer the patterns users already know. Example: our "Toggle" was a pressed button that most people
   read as a switch — it was retired. Name things by their standard role.
7. **Sizing.** Heights hug content unless the control defines its height (buttons, inputs, selects, tabs, toolbars,
   status bars). Widths hug or fill their container — no forced minimum widths on controls. Textareas use a minimum
   height, not a fixed one.
8. **Cohesion.** Neighbouring surfaces should feel like one family (e.g. Scenes tiles and Mixer channels are both cards
   with the same surface, border, radius and gaps — not cards next to flat rows).
9. **Density where it matters.** The audio mixer must show many channels; thin, OBS-style rows/strips.
10. **Verify, don't assert.** Evidence for every claim (file:line, test output, screenshot). Unverified = say so.

## 3. Where to read the design intent (read-only — do NOT edit the Figma file)

- Figma file **Luma Suite**, key `plhkgQi0U9oPrKLNnRoiea` (Figma MCP: `get_metadata`, `get_screenshot`, read-only
  `use_figma` scripts; create your own session).
- **Start with the `Changelog` page** (one column per day; newest on the right). It lists every change, with a code
  status badge per entry.
- Every component sits on a **doc card**: title, a status badge with the source path, and a description in the format
  *what · Use for · Composition · per-axis values (px) · Design-ahead code change*. Badge meanings:
  - **Synced** — Figma matches code.
  - **Design ahead** — Figma is the intended design; the card says what code must change. *This is your work list.*
  - **Code ahead** — code has behaviour Figma doesn't draw.
  - **Not in code** — Figma-only or app-layer.
- `Color` and `Typography` pages document the tokens and text styles (with CSS var names and known drift).
- `App patterns` page: app-specific parts that must leave the generic library (Tally, Trim bar).
- `Archive · retired` page: components that were merged/retired, each with "Retired: … Use X instead".
- `Luma Stream` page: Studio and Live screens, Add source dialog, Source properties dialog — composed from library
  parts only. Use them to see how the parts are meant to combine, not as pixel specs.
- `Icons` page: Phosphor icon set (`Icon/<name>`, regular | fill | duotone). Code still uses inline SVGs.

## 4. Decisions the owner has already made (implement these now; don't relitigate)

- **Toggle** retired → `Button` with a pressed state + a new **ToggleGroup**; **SegmentedControl** is single-select only
  (the multi-select call sites become ToggleGroup).
- **Field is the only labelling API**: TextField, NumberField, Textarea, Select, Slider, ColorField, Switch become bare
  controls; Field composes label + control + hint/error. (Checkbox keeps its own label — it's part of the click target.)
- **One Button**: Button + Button.Icon + a separate **Link**. Pill / Pressed / Availability are states/shape of Button.
  `PlainButton` and the `ReacstButton` alias retire. Button variants `take` and `link` are dropped (`take` is a Cast
  verb; link is a Link). Loading keeps the variant fill.
- **App-specific parts leave the library**: Tally (Stream), `take`, RangeSlider-with-playhead (Soundboard "Trim bar").
- **ButtonGroup** → Toolbar `variant="floating"`. **Tabs**: vertical tab = Tab with orientation; `pill` retired.
  **Accordion** `panel` variant retired. **Section** is static; a collapsible section = Accordion item containing a
  Section. **Banner and Toast share one Message body** (tone icon, content, action, dismiss). **PanelResize** merges into
  ResizeHandle. **ColorSlider** is internal to the colour picker (unexport). **Sidebar rows are ListRow**.
- **ListRow**: no 2px edge rail; selected = selected surface + strong label. Regions: leading · content · trailing ·
  actions.
- **Panel** header = header content (icon + title part, any badge composed in) + header actions; Subheader, Body,
  Footer regions. The Stream `DockHeader` (`apps/stream/renderer/docks/dock-header.tsx`) should become Panel.
- **Select / TextField / NumberField**: one content region (icons, status dots composed inside); value truncates.
- **Tile**: `orientation` vertical | horizontal; the picture is a **Tile media** part with ratio 1:1 | 16:9; hover border
  becomes visible (border-primary → stronger), focus ring kept.
- **Typography parts**: add `tone` (and `weight` for Label) to `text.tsx` (today callers pass text-* classes).
- **Meter** is renamed **Audio meter**, with `tickMarks` and `tickLabels` toggles (labels can hide while marks stay).
  New **Volume meter**: drag-to-set-gain on the meter itself (handle, post-fader range dimmed, peak hold that decays).
  Mixer channel offers fader = separate | on meter.
- **Tokens**: tints are real tokens (Soft 15%, Subtle 10%, Soft hover 25%, Border 40%, Surface/Floating 90%) instead of
  scattered `bg-*/NN` utilities; neutral hover tints consolidate to one hover token; `Border/Default` = border-primary;
  focus rings consolidate.
- **ColorPickerPanel** in Figma has a colour-mode dropdown (Hex · RGB · CSS · HSL · HSB) that code lacks — the owner
  will revisit this themselves; list it, don't implement it.

## 5. Not decided — don't decide these: leave the code as it is today and put them on the final list as open questions

- Colour drift: Figma brand/status colours are one ramp step darker than `theme.css`; focus ring is brand in Figma vs
  text-primary in code; scrim 56/72% vs 60%. Which side wins?
- Button has 350 Figma variants — fine for code (props), but confirm the prop surface.
- Typography: code has 20 sizes, Figma collapses to ~9 styles; line-height/tracking differ.
- **Source properties**: in code it's a panel inside the Sources dock that commits live; Figma drew it as a dialog.
  Dialog or panel?
- Empty optional regions (e.g. ListRow trailing/actions): in Figma an emptied slot keeps its size; decide whether code
  needs anything (code simply doesn't render it — likely nothing, but confirm).
- Anything a Figma card marks as an approximation (e.g. ContextMenu heading 10px semibold uppercase, Menubar 13px text,
  modal "full" width) — propose the token/scale change rather than copying the approximation.

## 6. Figma quirks that must NOT leak into code

Some things in Figma are workarounds for Figma's limits, not design intent. Don't reproduce them:
- Fixed sizes used because Figma can't lock aspect ratios (Tile media 16:9/1:1 — code should use `aspect-ratio`).
- Extra wrapper frames inside slots (Figma ignores some layout overrides on slots in instances).
- Duplicated text/colour overrides on icons (Figma's stand-in for `currentColor`).
- Preview widths on cards (240/320 etc.) — components should fill their containers in code.
If you're unsure whether something is intent or a Figma workaround, ask (list it).

## 7. Do the work — change the code now

1. Read the Changelog, then every **Design ahead / Code ahead / Not in code** card, then the matching code
   (`packages/ui/src/*.tsx`, `theme.css`, `apps/**`). Grep call sites across every app before changing an API.
2. Implement everything in §4 and every **Design ahead** card, in dependency order, in small coherent steps:
   tokens → Typography parts → primitives (Button, Link, inputs, Select…) → composites (Panel, ListRow, Tile, Field,
   Message, Section, Accordion, Modal…) → meters → retirements/merges → app call sites (Stream first, then the other
   apps that use the changed components).
3. Migrate every call site as you go. Retired components are deleted only after nothing uses them. Keep unrelated
   behaviour unchanged.
4. Keep the component count down: adapt existing components (a variant, a prop, a composed part) rather than adding new
   ones. If a new **base** component seems unavoidable, don't create it — put it on the final list with the reason.
5. Tokens only (no raw values), composition over boolean props, one region slot/part per region, text through the
   Typography parts.
6. Verify each step as you go: typecheck, the relevant tests (local CI parity is `tool/ci/run.mjs`; use Node 22.13.0 via
   nvm), and a visual check of the affected UI in the running app (for Stream: `npm run dev` with
   `ELECTRON_RUN_AS_NODE` unset).
7. No branches, commits, pushes or PRs without explicit permission (AGENTS.md) — work in the current working tree.

## 8. App-specific code: adapt it, don't bend the base components

When you find something in an app that the design system doesn't cover (an app-only widget, a one-off layout, a
component that only one app uses):
- **Do not change base components in `packages/ui` to fit app-specific needs.** No app-only props, variants or special
  cases in the library.
- **Adapt the app-specific code** so it works with the new base components and **matches the visual language**: tokens,
  Typography parts, the same surfaces/borders/radii/gaps as its neighbours, region composition. A light restyle is fine.
- **Don't try to merge or reuse it into the library** if that would need a base-component change — leave its structure,
  make it work for now, and record it for the final list (§9).
- The Stream **Mixer channel** is an accepted app-specific component (thin rows / vertical strips, card treatment
  matching Tiles, optional Volume meter). Tally and the Trim bar belong in their apps.

## 9. Review loop, then report back

1. When you believe the work is complete, run **several independent review rounds with your own sub-agents** (fresh
   context each time, read-only reviewers):
   - one compares every Figma card / Changelog entry with the code and lists anything not applied or applied wrongly;
   - one audits for raw values, boolean props that should be composition, per-part props that should be regions, new
     components that should have been adaptations, and unused/retired code left behind;
   - one checks the running apps visually (Stream at least) against the Luma Stream page.
   Fix what they find and repeat until a round comes back clean. Don't report "done" on your own say-so.
2. Then come back with **one list** (this is the only thing the owner reviews):
   - **App-specific components and code not in the design** — each with: where it is (file:line), what it does, what
     you did to it (e.g. "restyled to tokens and Panel visual language; structure unchanged"), and **why it couldn't be
     reused or merged** (which base component would have had to change, and how).
   - **Base-component changes you think are needed but didn't make** (§7.4, §8) — the proposed change, why, and the call
     sites it would affect.
   - **Open decisions** from §5, plus any new ones you found, each as a concrete question.
   - **Disagreements** — places where you think the Figma intent is wrong or incomplete, with evidence.
   - A short **verification summary**: what was checked (tests, typecheck, review rounds, visual checks) and anything you
     couldn't verify.
3. The owner will iterate on that list across several rounds; approved items come back to you to implement. The design
   agent (who has the full Figma context) will also review your changes against the file and move card statuses from
   **Design ahead** to **Synced**.
