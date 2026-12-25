// Canvas, take/navigation, layer, transport, stage and automation-execution actions (renderer).
// Assembled with the other domains into `ACTION_METADATA` in `./action-registry`.
import { defineActions } from './actions';

export const CANVAS_ACTION_METADATA = defineActions('renderer', {
  // --- Canvas grouping/align, rich text, and slide rendering (renderer) ---
  'slide.render': {
    title: 'Render slide',
    description: 'Shows you one slide large, to check the fit and the details. The size is optional. Output and capture buffers are limited to 8192 pixels per axis and 16,777,216 pixels total. Read-only, with no change to live output.',
    risk: 'read',
    looks: true,
  },
  'slide.renderContactSheet': {
    title: 'Render slide contact sheet',
    description: 'Shows you slides in a grid: a whole presentation or lyric by itemRef, or the slides in slideIds. Give one of the two. Each tile has its number and the slide’s tag or first words under it, and the result says which slide id each number is. A grid holds up to 48 slides; page shows the next ones. Read-only, with no change to live output.',
    risk: 'read',
    looks: true,
  },
  'preview.render': {
    title: 'Look at designs and media',
    description: 'Shows you overlays, themes, stage layouts and media files as they will look: one large, several in a grid. For a video, second picks the frame; while a video is live, the library’s picture is shown instead, and videos says so. includeElements adds what the update of each design takes, which it replaces as a whole: elements, and for a theme themeType and background. An assetId that starts with gone: is a file that is no longer in the library; send it back as it is to keep it. Text that is filled in live, such as a timer, shows a placeholder here; output_getLive shows it filled in. Read-only, with no change to live output.',
    risk: 'read',
    looks: true,
  },
  'output.getLive': {
    title: 'Look at live output',
    description: 'Shows you what the audience sees now, or the stage screen with screen: stage. Also returns the live slide, overlays, media, video, audio, stage, running automations, and for every output whether it is on, where it goes and any error. The picture is drawn from the live state, not captured from a screen, so it cannot show that a projector works. Read-only, with no change to live output.',
    risk: 'read',
    looks: true,
  },
  'timer.list': {
    title: 'List timers',
    description: 'Returns every timer with its settings, whether it is running, and what it shows now. Read-only.',
    risk: 'read',
  },
  'element.setRichText': {
    title: 'Set element rich text',
    description: 'Replaces a text element’s rich-text content (formatted runs, not just plain text). The element must exist and be a text element; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'element.group': {
    title: 'Group elements',
    description: 'Combines a set of elements on the same slide into a single group so they move and resize together. Every referenced element must exist on the same slide; returns the snapshot patch with the new group.',
    risk: 'write',
  },
  'element.ungroup': {
    title: 'Ungroup elements',
    description: 'Dissolves an element group back into its independent members, preserving their current positions. The group must exist; returns the snapshot patch with the update.',
    risk: 'write',
  },
  'element.align': {
    title: 'Align elements',
    description: 'Aligns a set of elements on a shared edge or center (e.g. left, center, top). Every referenced element must exist on the same slide; returns the snapshot patch with their new positions.',
    risk: 'write',
  },
  'element.distribute': {
    title: 'Distribute elements',
    description: 'Spaces three or more elements evenly along an axis. Every referenced element must exist on the same slide; returns the snapshot patch with their new positions.',
    risk: 'write',
  },
  // --- Take/nav (renderer) ---
  'slide.take': {
    title: 'Take slide',
    description: 'Puts the currently selected slide live on the armed output. This changes what the audience sees right now. Requires a current playlist entry and an armed output; returns nothing on success.',
    risk: 'broadcast',
  },
  'slide.activate': {
    title: 'Activate slide',
    description: 'Selects a slide by index as current and, if an output is armed, immediately puts it live. Distinct from slide.select, which only changes editor selection without touching output. Requires slides to be loaded for the current item.',
    risk: 'broadcast',
  },
  'slide.next': {
    title: 'Go to next slide',
    description: 'Advances to the next slide. If an output is armed on the current selection this also takes it live; otherwise it only moves the editor’s current-slide pointer. No-op at the end of the slide list.',
    risk: 'broadcast',
  },
  'slide.previous': {
    title: 'Go to previous slide',
    description: 'Moves to the previous slide. If an output is armed on the current selection this also takes it live; otherwise it only moves the editor’s current-slide pointer. No-op at the start of the slide list.',
    risk: 'broadcast',
  },
  'slide.jumpTo': {
    title: 'Jump to slide',
    description: 'Jumps directly to a specific slide by id or index within the current item, taking it live if an output is armed. Requires the slide to belong to the currently loaded item.',
    risk: 'broadcast',
  },
  'slide.select': {
    title: 'Select slide',
    description: 'Changes which single slide is selected in the editor, without affecting what is live on any output. Requires the slide to belong to the currently loaded item.',
    risk: 'write',
  },
  'slide.selectRange': {
    title: 'Select slide range',
    description: 'Selects a contiguous range of slides in the editor (e.g. shift-click), without affecting what is live on any output.',
    risk: 'write',
  },
  // --- Layers (renderer) ---
  'overlay.activate': {
    title: 'Activate overlay',
    description: 'Shows an enabled overlay live on the armed output, running its enter animation. The overlay must be enabled (see overlay.setEnabled); this changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'overlay.clear': {
    title: 'Clear overlay',
    description: 'Hides one currently active overlay from the live output, running its exit animation. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'overlay.clearAll': {
    title: 'Clear all overlays',
    description: 'Hides every currently active overlay from the live output. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'overlay.setMode': {
    title: 'Set overlay mode',
    description: 'Changes the overlay editor’s local editing mode (e.g. selection vs. draw). Editor-only state; does not affect what is live.',
    risk: 'write',
  },
  'mediaLayer.set': {
    title: 'Set media layer',
    description: 'Puts a media asset live on the background media layer of the armed output. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'mediaLayer.clear': {
    title: 'Clear media layer',
    description: 'Removes whatever is currently showing on the background media layer of the armed output. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'layer.clearContent': {
    title: 'Clear layer content',
    description: 'Clears the content of one specific live-show layer (e.g. slide, or media) without affecting the others. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'layer.clearAll': {
    title: 'Clear all layers',
    description: 'Clears the live-show layers and stops audio, taking the output to black. This changes what the audience sees and hears right now.',
    risk: 'broadcast',
  },
  // --- Video transport (renderer) ---
  'video.arm': {
    title: 'Arm video',
    description: 'Loads a video asset onto the armed output’s video layer and starts playing it. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'video.clear': {
    title: 'Clear video',
    description: 'Removes the currently armed or playing video from the live output. This changes what the audience sees right now.',
    risk: 'broadcast',
  },
  'video.play': {
    title: 'Play video',
    description: 'Starts or resumes playback of the currently armed video on the live output. Requires a video already armed via video.arm.',
    risk: 'broadcast',
  },
  'video.pause': {
    title: 'Pause video',
    description: 'Pauses playback of the currently playing video on the live output, holding on the current frame.',
    risk: 'broadcast',
  },
  'video.seek': {
    title: 'Seek video',
    description: 'Moves the playhead of the currently armed video to a given timestamp on the live output.',
    risk: 'broadcast',
  },
  'video.setVolume': {
    title: 'Set video volume',
    description: 'Sets the playback volume of the currently armed video on the live output.',
    risk: 'broadcast',
  },
  'video.toggleMute': {
    title: 'Toggle video mute',
    description: 'Toggles whether the currently armed video’s audio is muted on the live output.',
    risk: 'broadcast',
  },
  'video.toggleLoop': {
    title: 'Toggle video loop',
    description: 'Toggles whether the currently armed video restarts automatically on the live output when it reaches the end.',
    risk: 'broadcast',
  },
  'video.next': {
    title: 'Play next video',
    description: 'Advances to and arms the next video in the current playback queue on the live output.',
    risk: 'broadcast',
  },
  'video.previous': {
    title: 'Play previous video',
    description: 'Moves to and arms the previous video in the current playback queue on the live output.',
    risk: 'broadcast',
  },
  // --- Audio transport (renderer) ---
  'audio.arm': {
    title: 'Arm audio',
    description: 'Loads an audio asset onto the armed output’s audio layer and starts playing it. This changes what the audience hears right now.',
    risk: 'broadcast',
  },
  'audio.clear': {
    title: 'Clear audio',
    description: 'Removes the currently armed or playing audio track from the live output. This changes what the audience hears right now.',
    risk: 'broadcast',
  },
  'audio.play': {
    title: 'Play audio',
    description: 'Starts or resumes playback of the currently armed audio track on the live output. Requires an audio track already armed via audio.arm.',
    risk: 'broadcast',
  },
  'audio.pause': {
    title: 'Pause audio',
    description: 'Pauses playback of the currently playing audio track on the live output.',
    risk: 'broadcast',
  },
  'audio.seek': {
    title: 'Seek audio',
    description: 'Moves the playhead of the currently armed audio track to a given timestamp on the live output.',
    risk: 'broadcast',
  },
  'audio.setVolume': {
    title: 'Set audio volume',
    description: 'Sets the playback volume of the currently armed audio track on the live output.',
    risk: 'broadcast',
  },
  'audio.toggleMute': {
    title: 'Toggle audio mute',
    description: 'Toggles whether the currently armed audio track is muted on the live output.',
    risk: 'broadcast',
  },
  'audio.toggleLoop': {
    title: 'Toggle audio loop',
    description: 'Toggles whether the currently armed audio track restarts automatically on the live output when it reaches the end.',
    risk: 'broadcast',
  },
  'audio.next': {
    title: 'Play next audio',
    description: 'Advances to and arms the next track in the current audio playback queue on the live output.',
    risk: 'broadcast',
  },
  'audio.previous': {
    title: 'Play previous audio',
    description: 'Moves to and arms the previous track in the current audio playback queue on the live output.',
    risk: 'broadcast',
  },
  'audioSync.resume': {
    title: 'Resume audio sync',
    description: 'Resumes an audio track’s playback position after it drifted out of sync with its driving slide/video on the live output.',
    risk: 'broadcast',
  },
  // --- Stage (renderer) ---
  'stage.arm': {
    title: 'Arm stage',
    description: 'Puts a stage-display layout live on the stage output. This changes what stage monitors show right now.',
    risk: 'broadcast',
  },
  'stage.clear': {
    title: 'Clear stage',
    description: 'Removes the currently armed stage-display layout from the stage output. This changes what stage monitors show right now.',
    risk: 'broadcast',
  },
  'timer.start': {
    title: 'Start timer',
    description: 'Starts or resumes a timer. Text elements linked to it update live wherever they are shown, including on air.',
    risk: 'broadcast',
  },
  'timer.stop': {
    title: 'Stop timer',
    description: 'Pauses a running timer. Text elements linked to it stop updating wherever they are shown, including on air.',
    risk: 'broadcast',
  },
  'timer.reset': {
    title: 'Reset timer',
    description: 'Resets a timer to its idle starting value. Text elements linked to it update live wherever they are shown, including on air.',
    risk: 'broadcast',
  },
  'timer.resetAll': {
    title: 'Reset all timers',
    description: 'Resets every timer to its idle starting value. Text elements linked to any of them update live wherever they are shown, including on air.',
    risk: 'broadcast',
  },
  // --- Automation exec (renderer) ---
  'automation.run': {
    title: 'Run automation',
    description: 'Runs an automation now. Its steps run in order: cues that apply live-show effects, waits that pause, branches that run in parallel and are all finished before the next step, and decisions that follow one path by the time of day. Cues can change what is live. The automation must exist; returns nothing on success.',
    risk: 'broadcast',
  },
  'automation.cancelAll': {
    title: 'Cancel all automations',
    description: 'Cancels every automation currently running or scheduled, stopping any further steps from executing. Use to stop an in-flight automation before it reaches a live-show step.',
    risk: 'broadcast',
  },
  'cue.run': {
    title: 'Run cue',
    description: 'Fires a cue immediately, running whatever it is configured to trigger. Can change what is live depending on the cue’s configuration. The cue must exist; returns nothing on success.',
    risk: 'broadcast',
  },
});
