/** Return an independent builder config without the optional Zoom SDK assets. */
export function withoutZoomResources(config) {
  const localConfig = structuredClone(config);
  const isZoomStage = (resource) => typeof resource === 'object'
    && resource !== null
    && typeof resource.from === 'string'
    && /(^|\/)native\/zoom\/stage\//.test(resource.from.replaceAll('\\', '/'));

  for (const platform of ['win', 'mac']) {
    for (const key of ['extraResources', 'extraFiles']) {
      const resources = localConfig[platform]?.[key];
      if (Array.isArray(resources)) localConfig[platform][key] = resources.filter((resource) => !isZoomStage(resource));
    }
  }

  if (Array.isArray(localConfig.mac?.binaries)) {
    localConfig.mac.binaries = localConfig.mac.binaries.filter((binary) => !binary.startsWith('Contents/Resources/zoom-sdk/'));
  }

  return localConfig;
}
