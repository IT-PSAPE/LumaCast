/* global document, location */
// Runs before the first paint, so index.html shows its loading screen in the workbench window and never in an NDI output.
if (new URLSearchParams(location.search).get('view') !== 'ndi-output') document.documentElement.dataset.view = 'workbench';
