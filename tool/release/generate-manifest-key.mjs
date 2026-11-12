#!/usr/bin/env node

// Creates the Ed25519 keypair that signs release manifests (ADR-0137).
//
//   node tool/release/generate-manifest-key.mjs <path-for-private-key.pem>
//
// With no path, prints these instructions and writes nothing. The private key
// is written (mode 0600) to the path you choose and is never committed: the
// repository .gitignore refuses *.pem, and this script refuses a path inside
// the repository unless it is ignored by git. Store the key offline, set the
// GitHub secret from it, and paste the printed entry into
// apps/cloud/main/trust-keys.ts.

import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keyIdFor, publicKeyBase64 } from './manifest.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function instructions() {
  return [
    'Usage: node tool/release/generate-manifest-key.mjs <path-for-private-key.pem>',
    '',
    'Writes a new Ed25519 private key (PKCS8 PEM, mode 0600) to the path you choose',
    'and prints the entry for apps/cloud/main/trust-keys.ts plus the secret command.',
    'Keep the key outside the repository (or in an ignored *.pem file) and back it up:',
    'a lost key means releases can no longer be signed for the embedded public key.',
  ].join('\n');
}

function isInsideRepository(target) {
  const relative = path.relative(ROOT, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function isGitIgnored(target) {
  try {
    execFileSync('git', ['check-ignore', '--quiet', target], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Generates a keypair and writes the private key. Returns what the owner pastes. */
export function generateManifestKey(outputPath, { generate = generateKeyPairSync, ignored = isGitIgnored } = {}) {
  const target = path.resolve(outputPath);
  if (fs.existsSync(target)) throw new Error(`${target} already exists; refusing to overwrite a key.`);
  if (isInsideRepository(target) && !ignored(target)) {
    throw new Error(`${target} is inside the repository and not git-ignored. Use a *.pem path or a location outside the repository.`);
  }
  const { privateKey } = generate('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, pem, { mode: 0o600, flag: 'wx' });
  const keyId = keyIdFor(pem);
  const publicKey = publicKeyBase64(pem);
  return {
    target,
    keyId,
    publicKey,
    trustKeyEntry: `  { id: '${keyId}', publicKey: '${publicKey}' },`,
    secretCommand: `gh secret set SUITE_MANIFEST_SIGNING_KEY < ${target}`,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outputPath = process.argv[2];
  if (!outputPath) {
    console.log(instructions());
  } else {
    try {
      const result = generateManifestKey(outputPath);
      console.log(`Wrote the private key to ${result.target} (key id ${result.keyId}).`);
      console.log('\n1. Add this entry to TRUSTED_MANIFEST_KEYS in apps/cloud/main/trust-keys.ts:\n');
      console.log(result.trustKeyEntry);
      console.log('\n2. Store the private key as the repository secret:\n');
      console.log(`   ${result.secretCommand}`);
      console.log('\n3. Release every managed app once so each has a signed manifest, then ship Cloud with the key.');
      console.log('   Cloud enforces signatures as soon as it is built with a non-empty key list.');
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
