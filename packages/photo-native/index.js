'use strict';

const { existsSync } = require('node:fs');
const path = require('node:path');

// build.mjs puts the addon in `bin`; a packaged app has the one compiled for it in `build`.
const built = path.join(__dirname, 'bin', 'photo_native.node');
try {
  module.exports = require(existsSync(built) ? built : path.join(__dirname, 'build', 'Release', 'photo_native.node'));
} catch (error) {
  error.message = `The photo engine is not available. Build it with: npm run build:photo-native\n${error.message}`;
  throw error;
}
