#!/usr/bin/env node

// CI entry point: signs the release directory's assets with the Ed25519 key in
// the SUITE_MANIFEST_SIGNING_KEY environment variable (PKCS8 PEM).
//
//   SUITE_MANIFEST_SIGNING_KEY=... node tool/release/sign-manifest.mjs \
//     --app cast --version 0.12.0 --tag cast-v0.12.0 --dir artifacts
//
// A missing key is a warning, not a failure (owner decision): the release is
// published without a manifest. LumaCloud treats a manifest-less release as
// unsigned and, once a trusted key is embedded, refuses it.

import { pathToFileURL } from 'node:url';
import { writeSignedManifest } from './manifest.mjs';

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!flag?.startsWith('--') || value === undefined) throw new Error(`Unexpected argument ${flag ?? ''}.`);
    options[flag.slice(2)] = value;
  }
  for (const required of ['app', 'version', 'tag', 'dir']) {
    if (!options[required]) throw new Error(`Pass --${required}.`);
  }
  return options;
}

export function run(argv, env, log = console) {
  const options = parseArgs(argv);
  const privateKeyPem = env.SUITE_MANIFEST_SIGNING_KEY ?? '';
  if (privateKeyPem.trim() === '') {
    log.log('::warning title=Release manifest not signed::SUITE_MANIFEST_SIGNING_KEY is not set, so this release is published without suite-manifest.json. LumaCloud will refuse it once a trusted key is embedded. Run tool/release/generate-manifest-key.mjs and set the secret. The release still publishes by owner decision.');
    return { signed: false };
  }
  const result = writeSignedManifest({ app: options.app, version: options.version, tag: options.tag, directory: options.dir, privateKeyPem });
  log.log(`::notice::Signed ${options.tag} manifest (${result.assets} assets, key ${result.keyId}).`);
  return { signed: true, keyId: result.keyId };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    run(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
