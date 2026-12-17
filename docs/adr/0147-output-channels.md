# ADR-0147: LumaCast outputs are channels with an input and a destination

## Status

Accepted.

## Context

LumaCast had two outputs, Audience and Stage, each tied to one feed and to NDI.
Stream mode (ADR-0146) added two more feeds, and operators also need a feed full
screen on a connected display, a second NDI feed, a feed without some layers,
and Show's picture inside a Stream scene. A toggle per case would not scale.

## Decision

An output is a channel: a name, one input, one destination, the parts of Show's
Program it leaves out, and whether it turns on when LumaCast opens.

| Input | Can go to |
| --- | --- |
| Show: Program, Preview, Stage | NDI, a display, Stream as a source |
| Stream: Program | NDI, a display |
| Stream: Preview | A display |

A new installation has two channels, Audience and Stage. There is always at
least one output, so Audience, the first, can be reassigned and renamed but not
removed. It is also the only one with its own toolbar button: most operators
switch one output, and every other is one click away in the Outputs panel.

- **NDI.** Show's feeds use main's native senders. There are four fixed senders
  (`audience`, `stage`, `aux-1`, `aux-2`), so at most two added channels send
  Show over NDI. Stream's Program uses Stream's own single sender.
- **Display.** The renderer opens a child window and fills it with a captured
  canvas stream. Main alone decides where the window goes, reads the display
  from the window's name, and closes it when that display is unplugged. The
  channel stays on and returns with the display. Escape turns it off. Displays
  carry no sound.
- **Stream.** The channel appears in Add Source as a `host-feed` source, keeps
  its transparency, and carries Show's Program sound. The studio knows only that
  its host offers feeds; LumaStream offers none.

Channels are stored in the renderer's local storage, not in the project: they
describe this computer's displays and network, not the content. NDI names and
alpha stay in main's NDI configuration.

## Alternatives considered

- **Keep NDI outputs and add a separate display setting.** Less to change, but
  leaves two places that answer "what does the audience see".
- **Reuse Stream's channels.** Those are services Stream's Program is encoded
  for. Show would need Stream running to reach a projector.
- **Save channels in the project.** A project opened on another computer would
  point at displays it does not have.

## Consequences

A channel fed by Stream starts the Stream runtime, at launch if it turns on
then. A display output draws in the workbench renderer, so it stops if that
renderer does. After renderer recovery, Show and Stream NDI outputs remain
off until the operator turns them on again. Other window-drawn channels
restore their previous on state. A fresh launch still follows each channel's
auto-start setting.

Route changes wait for the previous native sender to switch off before
moving an active channel. If the stop cannot be confirmed, the channel keeps
its previous route so the operator can check it. The assistant
and the application menu can turn only Audience and Stage on and off, and Stage
only until it is removed.
