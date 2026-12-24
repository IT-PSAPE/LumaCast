import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, realpath, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { youtubeTokenEndpoint } from '../../../tool/youtube-sign-in/endpoint.mjs';

const require = createRequire(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json'));
const yauzl = require('yauzl');

/** Validate all public configuration before accessing the release bundle. */
export function castReleaseConfiguration(env, platform, arch) {
  const supported = (platform === 'win32' && arch === 'x64')
    || (platform === 'darwin' && ['x64', 'arm64'].includes(arch))
    || (platform === 'linux' && arch === 'x64');
  if (!supported) throw new Error(`Cast release assets are not supported on ${platform}-${arch}.`);
  const required = ['CAST_RELEASE_BUNDLE_SHA256', 'LUMASTREAM_GOOGLE_CLIENT_ID'];
  if (platform !== 'linux') required.push('LUMASTREAM_ZOOM_PUBLIC_CLIENT_ID');
  for (const key of required) {
    if (!env[key]?.trim() || /\s/.test(env[key].trim())) throw new Error(`Set ${key} for the Cast release.`);
  }
  const endpoint = youtubeTokenEndpoint(env.LUMACAST_YOUTUBE_TOKEN_ORIGIN);
  if (env.GITHUB_ACTIONS === 'true' && !endpoint) {
    throw new Error('Set LUMACAST_YOUTUBE_TOKEN_ORIGIN before packaging Cast. The Google client ID alone cannot sign in.');
  }
  const localPath = env.CAST_RELEASE_BUNDLE_PATH?.trim();
  const remoteUrl = env.CAST_RELEASE_BUNDLE_URL?.trim();
  if (Boolean(localPath) === Boolean(remoteUrl)) {
    throw new Error('Set exactly one of CAST_RELEASE_BUNDLE_URL or CAST_RELEASE_BUNDLE_PATH.');
  }
  const url = remoteUrl ? new URL(remoteUrl) : null;
  if (url && (url.protocol !== 'https:' || url.username || url.password || url.hash)) {
    throw new Error('CAST_RELEASE_BUNDLE_URL must be an HTTPS URL without credentials or a fragment.');
  }
  const sha256 = env.CAST_RELEASE_BUNDLE_SHA256.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('CAST_RELEASE_BUNDLE_SHA256 must be a SHA-256 digest.');
  const token = env.CAST_RELEASE_BUNDLE_TOKEN?.trim();
  if (token && !(url?.origin === 'https://api.github.com'
    && /^\/repos\/[^/]+\/[^/]+\/releases\/assets\/\d+$/.test(url.pathname) && !url.search)) {
    throw new Error('CAST_RELEASE_BUNDLE_TOKEN may only be used with a GitHub release asset API URL.');
  }
  return { url: url?.href, localPath, sha256, token };
}

/** Fetch an approved bundle into scratch space and verify it before extraction. */
export async function fetchCastReleaseBundle(config, destination) {
  let input;
  if (config.localPath) {
    input = createReadStream(config.localPath);
  } else {
    const response = await fetch(config.url, {
      headers: {
        Accept: 'application/octet-stream',
        ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
      },
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    if (!response.ok || !response.body) throw new Error(`Could not retrieve the Cast release bundle (HTTP ${response.status}).`);
    input = Readable.fromWeb(response.body);
  }
  const hash = createHash('sha256');
  const hashing = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); } });
  await pipeline(input, hashing, createWriteStream(destination, { flags: 'wx' }));
  if (hash.digest('hex') !== config.sha256) throw new Error('The Cast release bundle SHA-256 did not match.');
}

function safeEntryName(name) {
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name;
  if (!trimmed || /[\\:\0]/.test(trimmed) || trimmed.startsWith('/')
    || trimmed.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('The Cast release bundle contains an unsafe path.');
  }
  return trimmed;
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function nextEntry(zip) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { zip.off('entry', entry); zip.off('end', end); zip.off('error', error); };
    const entry = (value) => { cleanup(); resolve(value); };
    const end = () => { cleanup(); resolve(null); };
    const error = (value) => { cleanup(); reject(value); };
    zip.once('entry', entry);
    zip.once('end', end);
    zip.once('error', error);
    zip.readEntry();
  });
}

/** Extract ZIP files first and symlinks last so archive paths cannot write through links. */
export async function extractCastReleaseBundle(archive, destination) {
  await mkdir(destination, { recursive: false });
  const zip = await new Promise((resolve, reject) => yauzl.open(archive, {
    lazyEntries: true, autoClose: false, strictFileNames: true,
  }, (error, value) => error ? reject(error) : resolve(value)));
  const names = new Set();
  const links = [];
  let bytes = 0;
  try {
    for (let entry; (entry = await nextEntry(zip));) {
      const name = safeEntryName(entry.fileName);
      const key = name.toLowerCase();
      if (names.has(key)) throw new Error('The Cast release bundle contains duplicate paths.');
      names.add(key);
      bytes += entry.uncompressedSize;
      if (names.size > 100000 || bytes > 8 * 1024 ** 3) throw new Error('The Cast release bundle exceeds the extraction limit.');
      const target = path.join(destination, ...name.split('/'));
      if (!isWithin(destination, target)) throw new Error('The Cast release bundle contains an unsafe path.');
      if (entry.fileName.endsWith('/')) {
        await mkdir(target, { recursive: true });
        continue;
      }
      const mode = entry.externalFileAttributes >>> 16;
      if ((mode & 0o170000) === 0o120000 && (entry.uncompressedSize > 4096 || process.platform === 'win32')) {
        throw new Error('Unsupported link in Cast release bundle.');
      }
      const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (error, value) => error ? reject(error) : resolve(value)));
      if ((mode & 0o170000) === 0o120000) {
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        const link = Buffer.concat(chunks).toString('utf8');
        if (!link || /[\\:\0]/.test(link) || path.posix.isAbsolute(link)
          || !isWithin(destination, path.resolve(path.dirname(target), link))) {
          throw new Error('The Cast release bundle contains an unsafe link.');
        }
        links.push({ target, link });
      } else {
        if ((mode & 0o170000) && (mode & 0o170000) !== 0o100000) throw new Error('Unsupported file type in Cast release bundle.');
        await mkdir(path.dirname(target), { recursive: true });
        await pipeline(stream, createWriteStream(target, { flags: 'wx', mode: mode & 0o111 ? 0o755 : 0o644 }));
      }
    }
    for (const { target } of links) await mkdir(path.dirname(target), { recursive: true });
    for (const { target, link } of links) await symlink(link, target);
    for (const { target } of links) {
      if (!isWithin(await realpath(destination), await realpath(target))) throw new Error('The Cast release bundle contains an unsafe link.');
    }
  } finally {
    zip.close();
  }
}
