// Preview the Cloud renderer with its mock API, without launching Electron.
import config from '../electron.vite.config';

const { renderer } = config as { renderer: Record<string, unknown> };
export default { ...renderer, server: { port: 5199, strictPort: true } };
