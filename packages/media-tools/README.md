# media-tools

Converts, compresses, crops and trims media with FFmpeg and sharp, in Node. The
rules it shares with a window are in `packages/media-model`. The app supplies
the FFmpeg, so results depend on which encoders that build has.

## Not fully checked

The code for typed file sizes, frame timing and sound gaps was reworked after a
review, and the outside review of that rework was stopped before it finished
(24 December 2026). Focused tests for it pass. Still to check:

- **Typed sizes:** that a size at or above what the default takes never looks or
  sounds worse than the default, over more kinds of video. The LumaCast FFmpeg
  can end more than 10% under a typed size, because its hardware encoder has few
  levels.
- **Quality settings:** the measured quality for each setting was not measured
  again after the frame timing changed.
- **Frame timing and sound:** variable frame rates, speed changes and trims were
  tried on generated samples only, not on real phone, camera or HDR footage.
- **Temporary folders:** a `media-convert-*` folder was still there after a run
  that ended in `size-unreachable`. An earlier run also listed `media-measure-*`
  folders. The cause was not found.
- **Tests:** the package's tests last ran in full just before the final change
  to typed sizes; only `video.test.ts` ran after it. The whole suite's tests
  have not run on the finished code.
- **Windows:** not tried.

Known faults:

- Slowed sound can start up to 0.12 s late at quarter speed, and end up to
  0.07 s early.
- Trimming a video with less than one frame a second can give too long a result.
