import path from 'node:path';

// Libraries from before this app moved into this repository live under these
// two names, so they must stay as they are: `Lumaflux` for the installed app,
// lowercase for a developer's checkout. "LumaFlux", as the app is written
// today, would be another folder and leave every library behind.
const PACKAGED_DIRECTORY = 'Lumaflux';
const DEVELOPMENT_DIRECTORY = 'lumaflux';

/** Where the catalog, settings and connection file live. `override` is `LUMAFLUX_DATA_DIR`, for a separate library. */
export function resolveUserData({ packaged, appData, override }: { packaged: boolean; appData: string; override?: string | undefined }): string {
  return override ? path.resolve(override) : path.join(appData, packaged ? PACKAGED_DIRECTORY : DEVELOPMENT_DIRECTORY);
}
