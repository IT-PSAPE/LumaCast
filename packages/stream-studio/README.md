# @lumacast/stream-studio

The reusable Stream renderer, including scenes, canvas composition, mixer,
docks and dialogs. The host app supplies the shell and `window.streamApi`.

## Integration

Import `@lumacast/stream-studio/styles.css` before the app's shell styles.
Include the package's `src` directory in Tailwind's source list. Bundle it with
Vite, including its worklets, SVG and WASM assets.

Keep the Zoom media-port listener reachable from the entry. Its module has an
import-time window listener.
