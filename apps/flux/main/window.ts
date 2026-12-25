import { app, type BrowserWindow } from 'electron';
import path from 'node:path';
import {
  createAppWindow,
  createNavigationPolicy,
  createSecureWebPreferences,
  describeUrlSchemeForLogging,
  isTrustedRendererUrl,
  resolveDevServerOrigin,
  windowChromeOptions,
} from '@lumacast/desktop';
import { PROVIDER_KEY_ORIGINS } from '@lumacast/agent-model';
import { APP_IDENTITY } from './app-identity';

// The editor's own preferred geometry: the adjustments panel, the viewer, and
// the filmstrip all have to fit side by side at once.
const WINDOW_WIDTH = 1440;
const WINDOW_HEIGHT = 960;
const WINDOW_MIN_WIDTH = 1060;
const WINDOW_MIN_HEIGHT = 700;

// Both paths are resolved from this bundle's own __dirname, so the main-process
// bundle and the preload bundle each derive the same files they are built
// beside in out/.
const PRELOAD_PATH = path.join(__dirname, '../preload/preload.js');
export const RENDERER_INDEX_PATH = path.join(__dirname, '../renderer/index.html');

// The only links out are to where a person gets a key for each AI provider.
export const navigationPolicy = createNavigationPolicy({ approvedExternalOrigins: PROVIDER_KEY_ORIGINS });

export function createMainWindow(): BrowserWindow {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  const devServerOrigin = resolveDevServerOrigin(devServerUrl);
  return createAppWindow({
    title: APP_IDENTITY.name,
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: WINDOW_MIN_HEIGHT,
    backgroundColor: '#171819',
    icon: path.join(app.getAppPath(), 'resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    // Custom title bar (renderer WindowChrome) replaces the native one; native
    // window controls stay (traffic lights / caption-button overlay).
    chrome: windowChromeOptions(process.platform),
    // Flux is dark only, so its window buttons stay dark whatever the OS uses.
    fixedTheme: 'dark',
    webPreferences: createSecureWebPreferences(PRELOAD_PATH),
    rendererIndexPath: RENDERER_INDEX_PATH,
    devServerUrl,
    isTrustedUrl: (url) => isTrustedRendererUrl(url, { packagedRendererFile: RENDERER_INDEX_PATH, devServerOrigin }),
    isApprovedExternalUrl: navigationPolicy.isApprovedExternalUrl,
    describeUrlScheme: describeUrlSchemeForLogging,
  });
}
