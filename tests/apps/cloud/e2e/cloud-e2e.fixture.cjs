// Electron main for the Cloud end-to-end smoke (cloud-e2e.mjs). It opens the
// BUILT renderer exactly as shipped but without the preload, so the renderer
// runs on its deterministic in-memory catalog fixture (renderer/mock-api.ts):
// no GitHub, no downloads, no installs, nothing outside the throwaway profile.
const { app, BrowserWindow, session } = require('electron');
app.setPath('userData', process.env.CLOUD_E2E_DATA);
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  await window.loadFile(process.env.CLOUD_E2E_RENDERER);
});
app.on('window-all-closed', () => app.quit());
