# LumaCast suite glossary

The shared language of the repository: suite-wide terms first, then one section per app. Code, UI,
and discussion should use these words. Architecture is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md);
decisions are indexed in [docs/adr/README.md](docs/adr/README.md).

## Suite

**App**:
One of the six self-contained Electron applications under `apps/*`: Cast, Cloud, Flux, Chord,
Soundboard, Stream. An app owns its main process, preload, renderer, and the version in its
`package.json`. No app imports another.
_Avoid_: Module, plugin.

**Package**:
Headless shared code under `packages/*`, imported as `@lumacast/<name>`. A package never imports an
app, and its `src/index.ts` is its only public entry.
_Avoid_: Library (reserved for Flux's photo library and Cast's media library).

**Affected app**:
An app CI must validate for a change: the app's own tree, any package it imports directly or
transitively, or shared tooling selects it.

**Release app**:
An app that publishes versioned installers: Cast, Cloud, Flux, Chord. Each releases as
`<app>-v<version>` and updates through its own `<app>-feed` release.
_Avoid_: Channel.

**Feed**:
The permanent `<app>-feed` release. It holds updater metadata only; its installer URLs point at the
immutable version release.

**ADR**:
An architecture decision record in `docs/adr/`. Numbers are unique across apps, every record states a status, and the directory README indexes them grouped by app.

## Cast

LumaCast presents slides and renders them to NDI.

**Project**:
The user's whole Cast document, stored in SQLite and exportable as a project backup.

**Item**:
A Presentation or Lyric in a playlist, referenced by its `ItemRef`. Slides belong to an item.

**Theme**:
Reusable styling an item or slide inherits live until it is detached.

**Output**:
An audience or stage NDI sender fed by a sandboxed offscreen render of the shared scene.

### Automation (Automations & Cues)

The automation context drives presentation side-effects (overlays, media, stages, layers) from
triggers fired by slides or app startup. This glossary fixes the language around automations,
steps, cues, scope, and lifecycle so that code, UI, and discussion stay aligned.

#### Language

**Automation**:
A named list of **Steps**, started by a trigger. The unit of triggering, scope, looping, and
lifecycle (ADR-0001, ADR-0149).
_Avoid_: Macro (its name until migration 38), Cue Group, Action Group.

**Cue**:
One atomic side-effect (activate an overlay, set a media layer, arm a video, …). Cues are
content-deduped and shared across Automations, so a Cue is shared *identity*, not a per-use
instance. A Cue inherits its Automation's **Scope**.
_Avoid_: Action.

**Step**:
One thing in an Automation's list: a **Cue**, a **Wait**, a **Parallel** or a **Decision**. The
last two hold lists of their own.

**Wait**:
Pauses the list it is in, and nothing else. Other branches carry on.
_Avoid_: Delay — Cues carry no delays of their own.

**Parallel**:
Starts its **Branches** together and goes on when all of them have finished.
_Avoid_: "At the same time", Group.

**Branch**:
One of the lists in a Parallel: Branch 1, 2, 3. It has its own Steps and Waits.

**Decision**:
Checks the time of day when the Run reaches it, and follows exactly one **Path**.
_Avoid_: Condition, If.

**Path**:
One of the ways on from a Decision, with what it checks: before, after, between or at a time. Paths
are checked in order and the first match wins. **Otherwise** is always last.

**Scope**:
The context an Automation's lifetime is bound to. Levels: **global**, **item**, **slide**. The
*level* is authored on the Automation; the *concrete context* (which slide / item) is captured
from the trigger at run time.
_Avoid_: Context (overloaded), Boundary, "deck item" (there is no unified deck-item concept —
an item is a Presentation or Lyric, referenced by its `ItemRef`).

**Automation Run** (instance):
One triggered execution of an Automation, bound to a concrete Scope context, with its own run id.
Several Runs of the same Automation can be active at once — triggers **stack**, never dedupe.
_Avoid_: Execution, Invocation (use Run consistently).

**Scope exit**:
The moment a Run's bound context stops being live — advancing off the bound slide, or switching
to a different item. Global Runs never exit (until app close).

**Cancel**:
Stop a Run's Waits, in every Branch, and its future loop iterations. Already-applied effects stay
on screen.

**Revert**:
**Cancel** plus undo the Run's applied effects, in the reverse of the order they were applied,
using each Cue's static inverse (e.g. `overlay.activate` → clear that overlay). Does **not**
restore whatever was on screen *before* the Automation ran.
_Avoid_: Clear — `*.clear` / `*.clearAll` are forward Cue kinds that put the screen into a clean
state; "Revert" is the lifecycle undo. Keep them distinct.

#### Relationships

- An **Automation** contains an ordered list of **Steps**; a **Parallel** or **Decision** contains
  further lists.
- A **Trigger Binding** fires an **Automation** (scoped/lifecycle-managed) or a bare **Cue** (always
  global fire-and-forget).
- An **Automation Run** belongs to exactly one **Scope** context, resolved from its trigger.
- **Scope exit** applies a Run's authored on-exit behavior: Cancel, Revert, or nothing.

#### Example dialogue

> **Dev:** "If a slide triggers a looping Automation and the operator advances, what happens?"
> **Domain expert:** "The Run exits scope. If the Automation's on-exit is Cancel, its Waits and
> the next loop iteration stop but the overlay it already showed stays up. If it's Revert, that
> overlay is also cleared via its inverse."
> **Dev:** "And if they re-take the same slide while it's still running?"
> **Domain expert:** "A second Run stacks alongside the first — triggers never dedupe."

#### Flagged ambiguities

- "Clear" meant both a forward Cue kind and the lifecycle undo — resolved: the lifecycle undo is
  **Revert**; "clear" refers only to the `*.clear` Cue kinds.
- "Group" implied a Cue Group entity — resolved: there is no Cue Group. Cues that run together are
  **Branches** of a **Parallel**, which has no name, scope, loop or trigger of its own.



### Rich Text

Text boxes whose styling can vary *within* the box rather than applying uniformly to the
whole box. This glossary fixes the language around the content structure, the two levels of
styling, and how dynamic text relates to formatting, so code, UI, and discussion stay aligned.

#### Language

**Rich Text**:
The capability of a text box to carry styling that varies within it (per word, phrase, or
character), as opposed to one uniform style for the whole box.
_Avoid_: Formatted text, styled text (too vague).

**Rich Body**:
The structured content of a text box — an ordered list of **Blocks**. The unit that replaces a
flat content string for authored (non-bound) text.
_Avoid_: Document, rich string, HTML.

**Block**:
One paragraph or one list item; the block-level unit of a **Rich Body**. A Block carries its own
list state (bullet vs. numbered, indent level) and contains one or more **Runs**.
_Avoid_: Line, node, paragraph node (a Block may wrap across several rendered lines).

**Run**:
A contiguous span of characters within a single **Block** that share the same **Run-level style**.
_Avoid_: Span, segment, fragment.

**Run-level style**:
Styling that may vary per character within a box: **color**, **weight**, **italic**, **underline**,
**strikethrough**, **font size**. A Run stores only the attributes it *overrides*; unset attributes inherit the
**Box-level style**. A Run's font size is an absolute px value in the same unit as the Box-level size.
_Avoid_: Inline style, character style.

**Box-level style**:
Styling that applies to the whole text box: **font family**, **font size**, alignment, vertical
alignment, line height, case transform, auto-fit, stroke, shadow. Box-level values are the defaults a
Run inherits when it does not override them. Everything here except **font size** is uniform across
the box and cannot vary per character.
_Avoid_: Global style, default style (reserve "default" for the inherited-fallback role only).

**Bound text**:
A text box whose displayed content is generated at run time from a **Binding** (clock, timer, slide
text, notes). Bound text is always rendered with a single **Box-level style** — **Runs** do not apply
to it, because the content does not exist at authoring time.
_Avoid_: Dynamic style (the binding is dynamic; its styling is plain/box-level).

#### Relationships

- A **Rich Body** contains one or more ordered **Blocks**.
- A **Block** contains one or more **Runs**, and carries its own list state.
- A **Run** carries only **Run-level style** overrides; anything unset resolves to the **Box-level style**.
- A box is either **Rich** (has a Rich Body) or plain/**Bound** (renders one Box-level style over a string).
- **Font family** is always **Box-level** and is managed at the component level, never per **Run**.
- **Font size** is **Box-level** by default and may be overridden per **Run**. Under **auto-fit** an
  overridden size shrinks in proportion with the Box-level size rather than staying fixed.
- A line's advance and baseline follow the largest size resolved on that line, so an enlarged **Run**
  opens up the line it sits on rather than overlapping its neighbours.

#### Example dialogue

> **Dev:** "If a Run only sets color, where does its weight come from?"
> **Domain expert:** "The Box-level style. A Run stores overrides only — unset attributes inherit the box."
> **Dev:** "And a text box bound to the clock — can the operator make the seconds bold?"
> **Domain expert:** "No. Bound text has no Runs; it renders one Box-level style over the resolved string."
> **Dev:** "If one word is sized to 96 and auto-fit shrinks the box, does that word stay 96?"
> **Domain expert:** "No — it scales with the box. Auto-fit shrinks the whole box's text together, so
> the word stays proportionally larger than the rest instead of staying at a fixed size."

#### Flagged ambiguities

- "Bold" was used to mean both the per-Run weight toggle and a fixed heavy weight — resolved: a Run's
  **weight** is a true numeric value; the editor exposes a regular↔bold toggle over it for v1.
- "Style" was overloaded across the box and the character span — resolved: **Box-level style** vs.
  **Run-level style** are distinct, and **font family** belongs only to the former.
- **Font size** was originally scoped as Box-level only — resolved: it is Box-level *and* per-**Run**
  overridable, so it is the one attribute that appears at both levels.

## Cloud

LumaCloud installs, updates, downgrades, removes, and launches the other apps.

**Managed app**:
An app in the suite registry (`@lumacast/suite`) that Cloud can install and supervise.

**Catalog**:
The installable versions of each managed app, derived from GitHub release tags. Feeds, drafts, and
releases without updater metadata are never installable.

**Grant**:
The per-app permission a user gives Cloud before it may install, update, downgrade, or remove that app.
Background checks only notify; they never download or install.

## Flux

LumaFlux is the photo editor.

**Library**:
The indexed catalog of photos Flux manages. **Remove from library** drops catalog references and
never touches original files.

**Recipe**:
A photo's non-destructive adjustments (exposure, tone, crop, and so on) applied at render time.

**Batch**:
A selection of photos fixed when an operation (rating, adjustment, export) opens; later selection
changes do not alter it.

## Chord

LumaChord turns an audio track and timed lyric cues into a video.

**Cue** (lyric cue):
A timed line of lyric text with a start and an optional end. Unlike a Cast **Cue**, it has no
side-effect: it only displays text. The `@lumacast/markers` package imports and exports cue lists
as CSV, LRC, and SRT.

**Theme**:
The one universal text style, box, and transition every cue inherits unless it carries an override.

**Project** (`.lumachord`):
A JSON document: composition size and frame rate, audio and background media, one theme, and cues.

## Soundboard

LumaSoundboard plays named sets of audio.

**Board**:
A named set of sounds. Playbacks may overlap within a board; switching boards stops the previous one.

**Sound**:
An imported audio copy with a saved start and end, loop toggle, and optional shortcut. Removing a sound
deletes the managed copy, never the original file.

## Stream

LumaStream is the live-production app: scenes, capture, mixing, recording, and streaming.

**Scene**:
A composition of **Sources** on a canvas. Scenes are saved in a **Scene collection**.

**Source**:
Anything placed in a scene: display, window, or camera capture, an image or slideshow, media, a browser
page, a presentation, or an NDI input.

**Preview** and **Program**:
In Studio Mode, edits stay in Preview until **Transition** commits them to Program, which is what is
on air.

**Scene collection**:
A named, portable set of scenes and their referenced media.

**Output profile**:
Shared video, recording, streaming, and hotkey settings that can be imported and exported.

**Output**:
A destination for Program: a recording, an RTMP/RTMPS, SRT, or RIST stream, or NDI. Each stops
independently.
