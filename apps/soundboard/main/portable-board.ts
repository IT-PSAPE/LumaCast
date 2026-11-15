import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, readdir, realpath, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AUDIO_EXTENSIONS,
  defaultPlaybackSettings,
  type Sound,
  type SoundBoard,
  type SoundPlaybackSettings,
} from '../shared/desktop-api';
import { parsePlayback, shortcutKey, validName } from './library-validation';

export const PORTABLE_BOARD_FORMAT = 'lumasoundboard-board' as const;
export const PORTABLE_BOARD_VERSION = 1 as const;
export const PORTABLE_BOARD_MANIFEST = 'board.json';
export const PORTABLE_BOARD_AUDIO_DIRECTORY = 'audio';
export const MAX_PORTABLE_BOARD_MANIFEST_BYTES = 1024 * 1024;
const PORTABLE_AUDIO_FILE_PATTERN = new RegExp(`^sound-(\\d{3,6})\\.(?:${AUDIO_EXTENSIONS.join('|')})$`, 'i');

interface PortableBoardSound {
  name: string;
  fileName: string;
  playback: SoundPlaybackSettings;
}

interface PortableBoardManifest {
  format: typeof PORTABLE_BOARD_FORMAT;
  version: typeof PORTABLE_BOARD_VERSION;
  board: { name: string; sounds: PortableBoardSound[] };
}

interface PortableFileSnapshot {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

export type CopyPortableAudio = (
  sourcePath: string,
  destinationPath: string,
  expected: PortableFileSnapshot,
  onOwned: () => void,
) => Promise<number>;

interface PortableBoardSource {
  manifest: PortableBoardManifest;
  files: Map<string, { path: string; snapshot: PortableFileSnapshot }>;
}

function snapshot(statResult: { dev: number; ino: number; size: number; mtimeMs: number }): PortableFileSnapshot {
  return { dev: statResult.dev, ino: statResult.ino, size: statResult.size, mtimeMs: statResult.mtimeMs };
}

function isSameFileSnapshot(actual: PortableFileSnapshot, expected: PortableFileSnapshot): boolean {
  return actual.dev === expected.dev && actual.ino === expected.ino && actual.size === expected.size && actual.mtimeMs === expected.mtimeMs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parsePortableBoardManifest(value: unknown): PortableBoardManifest {
  if (!isRecord(value) || value.format !== PORTABLE_BOARD_FORMAT || value.version !== PORTABLE_BOARD_VERSION ||
      Object.keys(value).some((key) => !['format', 'version', 'board'].includes(key)) || !isRecord(value.board) ||
      Object.keys(value.board).some((key) => !['name', 'sounds'].includes(key)) || !validName(value.board.name) || !Array.isArray(value.board.sounds)) {
    throw new Error('This is not a supported LumaSoundboard board folder.');
  }
  const fileNames = new Set<string>();
  const shortcuts = new Set<string>();
  const sounds: PortableBoardSound[] = value.board.sounds.map((entry) => {
    const fileNameMatch = isRecord(entry) && typeof entry.fileName === 'string'
      ? PORTABLE_AUDIO_FILE_PATTERN.exec(entry.fileName)
      : null;
    if (!isRecord(entry) || Object.keys(entry).some((key) => !['name', 'fileName', 'playback'].includes(key)) ||
        !validName(entry.name) || !fileNameMatch || Number(fileNameMatch[1]) < 1 || Number(fileNameMatch[1]) > 999_999) {
      throw new Error('The portable board contains an invalid sound.');
    }
    const fileName = entry.fileName as string;
    if (fileNames.has(fileName.toLowerCase())) throw new Error('The portable board contains duplicate audio files.');
    fileNames.add(fileName.toLowerCase());
    const playback = parsePlayback(entry.playback);
    if (playback.shortcut) {
      const key = shortcutKey(playback.shortcut);
      if (shortcuts.has(key)) throw new Error('The portable board contains duplicate shortcuts.');
      shortcuts.add(key);
    }
    return { name: entry.name.trim(), fileName, playback };
  });
  return { format: PORTABLE_BOARD_FORMAT, version: PORTABLE_BOARD_VERSION, board: { name: value.board.name.trim(), sounds } };
}

function foldedName(value: string): string { return value.normalize('NFC').toLowerCase(); }

function sanitizePortableFolderName(value: string): string {
  let safe = value.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!safe || safe === '.' || safe === '..') safe = 'Board';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:$|\.)/i.test(safe)) safe = `_${safe}`;
  let result = '';
  for (const character of safe) {
    if (result.length + character.length > 120 || Buffer.byteLength(result + character, 'utf8') > 180) break;
    result += character;
  }
  return result.replace(/[. ]+$/g, '') || 'Board';
}

async function createUniquePortableDirectory(parent: string, boardName: string): Promise<string> {
  const baseName = `${sanitizePortableFolderName(boardName)} (Portable)`;
  const existing = new Set((await readdir(parent)).map(foldedName));
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const name = suffix === 1 ? baseName : `${baseName} (${suffix})`;
    const key = foldedName(name);
    if (existing.has(key)) continue;
    const candidate = path.join(parent, name);
    try {
      await mkdir(candidate, { recursive: false });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') { existing.add(key); continue; }
      throw error;
    }
    const names = await readdir(parent).catch(async (error) => {
      await rmdir(candidate).catch(() => undefined);
      throw error;
    });
    if (names.filter((entry) => foldedName(entry) === key).length === 1) return candidate;
    await rmdir(candidate);
    existing.add(key);
  }
  throw new Error('Could not find an unused folder name for this portable board.');
}

const NO_HARD_LINKS = new Set(['EACCES', 'EPERM', 'EXDEV', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EINVAL']);

async function publishNoReplace(source: string, destination: string): Promise<void> {
  try {
    await link(source, destination);
  } catch (error) {
    if (!NO_HARD_LINKS.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
  }
}

async function writePortableManifestExclusive(filePath: string, content: string, onPublished: () => void): Promise<void> {
  const temporaryPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.tmp-${randomUUID()}`);
  let temporaryCreated = false;
  let handle: FileHandle | null = null;
  let failure: unknown;
  try {
    handle = await open(temporaryPath, 'wx', 0o666);
    temporaryCreated = true;
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await publishNoReplace(temporaryPath, filePath);
    onPublished();
  } catch (error) {
    failure = error;
  }
  const cleanupErrors: unknown[] = [];
  if (handle) {
    try { await handle.close(); } catch (error) { cleanupErrors.push(error); }
  }
  if (temporaryCreated) {
    try { await unlink(temporaryPath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cleanupErrors.push(error);
    }
  }
  if (failure || cleanupErrors.length > 0) {
    const message = (error: unknown) => error instanceof Error ? error.message : String(error);
    throw new Error(`Could not publish the portable board manifest${failure ? `: ${message(failure)}` : '.'}${cleanupErrors.length ? ` Could not remove temporary data: ${cleanupErrors.map(message).join('; ')}` : ''}`, { cause: failure ?? cleanupErrors[0] });
  }
}

export const copyPortableAudio: CopyPortableAudio = async (sourcePath, destinationPath, expected, onOwned) => {
  const noFollow = process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW ?? 0);
  const source = await open(sourcePath, fsConstants.O_RDONLY | noFollow);
  let target: FileHandle | null = null;
  try {
    const beforeStats = await source.stat();
    const before = snapshot(beforeStats);
    if (!beforeStats.isFile() || !isSameFileSnapshot(before, expected)) throw new Error(`Audio changed before it could be copied: ${path.basename(sourcePath)}`);
    if (!Number.isSafeInteger(before.size) || before.size < 0) throw new Error(`Audio has an invalid size: ${path.basename(sourcePath)}`);
    target = await open(destinationPath, 'wx', 0o666);
    onOwned();
    let copied = 0;
    const tally = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        copied += chunk.byteLength;
        if (!Number.isSafeInteger(copied) || copied > before.size) {
          callback(new Error(`Audio changed while it was being copied: ${path.basename(sourcePath)}`));
          return;
        }
        callback(null, chunk);
      },
    });
    await pipeline(source.createReadStream({ autoClose: false, emitClose: false }), tally, target.createWriteStream());
    const after = snapshot(await source.stat());
    if (copied !== before.size || !isSameFileSnapshot(after, before)) throw new Error(`Audio changed while it was being copied: ${path.basename(sourcePath)}`);
    return copied;
  } finally {
    if (target) await target.close().catch(() => undefined);
    await source.close().catch(() => undefined);
  }
};

function isContainedPath(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

function isSameOrContainedPath(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

async function lstatOrMissingMessage(filePath: string, message: string) {
  try { return await lstat(filePath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(message, { cause: error });
    throw error;
  }
}

async function readPortableBoard(directory: string): Promise<PortableBoardSource> {
  if (!path.isAbsolute(directory)) throw new Error('Choose a folder on disk.');
  const directoryInfo = await lstatOrMissingMessage(directory, 'The selected portable board folder could not be found.');
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) throw new Error('The selected board folder must be a regular folder.');
  const root = await realpath(directory);

  const manifestPath = path.join(root, PORTABLE_BOARD_MANIFEST);
  const manifestInfo = await lstatOrMissingMessage(manifestPath, 'No portable board manifest was found in the selected folder.');
  if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw new Error('The portable board manifest must be a regular file.');
  if (!Number.isSafeInteger(manifestInfo.size) || manifestInfo.size > MAX_PORTABLE_BOARD_MANIFEST_BYTES) {
    throw new Error(`The portable board manifest exceeds ${MAX_PORTABLE_BOARD_MANIFEST_BYTES} bytes.`);
  }
  const noFollow = process.platform === 'win32' ? 0 : (fsConstants.O_NOFOLLOW ?? 0);
  const manifestHandle = await open(manifestPath, fsConstants.O_RDONLY | noFollow);
  let serialized: string;
  try {
    const before = await manifestHandle.stat();
    if (!before.isFile() || !isSameFileSnapshot(snapshot(before), snapshot(manifestInfo))) throw new Error('The portable board manifest changed while it was being opened.');
    const chunks: Buffer[] = [];
    let bytesRead = 0;
    for await (const chunk of manifestHandle.createReadStream({ autoClose: false, emitClose: false, start: 0, end: MAX_PORTABLE_BOARD_MANIFEST_BYTES })) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesRead += buffer.byteLength;
      if (bytesRead > MAX_PORTABLE_BOARD_MANIFEST_BYTES) throw new Error(`The portable board manifest exceeds ${MAX_PORTABLE_BOARD_MANIFEST_BYTES} bytes.`);
      chunks.push(buffer);
    }
    serialized = Buffer.concat(chunks, bytesRead).toString('utf8');
    const after = await manifestHandle.stat();
    if (!isSameFileSnapshot(snapshot(after), snapshot(before))) throw new Error('The portable board manifest changed while it was being read.');
  } finally {
    await manifestHandle.close();
  }
  let parsed: unknown;
  try { parsed = JSON.parse(serialized) as unknown; }
  catch (error) { throw new Error(`The portable board manifest is not valid JSON: ${(error as Error).message}`, { cause: error }); }
  const manifest = parsePortableBoardManifest(parsed);

  const audioDirectory = path.join(root, PORTABLE_BOARD_AUDIO_DIRECTORY);
  let audioInfo;
  try { audioInfo = await lstat(audioDirectory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    if (manifest.board.sounds.length === 0) return { manifest, files: new Map() };
    throw new Error('The portable board is missing its audio folder.', { cause: error });
  }
  if (!audioInfo.isDirectory() || audioInfo.isSymbolicLink()) throw new Error('The portable board audio folder must be a regular folder.');
  const realAudioDirectory = await realpath(audioDirectory);
  if (!isContainedPath(root, realAudioDirectory)) throw new Error('The portable board audio folder is outside the selected folder.');

  const files = new Map<string, { path: string; snapshot: PortableFileSnapshot }>();
  let totalBytes = 0;
  for (const sound of manifest.board.sounds) {
    const sourcePath = path.join(realAudioDirectory, sound.fileName);
    const fileInfo = await lstatOrMissingMessage(sourcePath, `A referenced sound file is missing from the portable board: ${sound.fileName}`);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) throw new Error(`Referenced audio must be a regular file: ${sound.fileName}`);
    const canonicalPath = await realpath(sourcePath);
    if (!isContainedPath(realAudioDirectory, canonicalPath)) throw new Error(`Referenced audio is outside the portable board audio folder: ${sound.fileName}`);
    if (!Number.isSafeInteger(fileInfo.size) || fileInfo.size < 0) throw new Error(`Referenced audio has an invalid size: ${sound.fileName}`);
    totalBytes += fileInfo.size;
    if (!Number.isSafeInteger(totalBytes)) throw new Error('Portable board audio size exceeds the supported range.');
    files.set(sound.fileName, { path: canonicalPath, snapshot: snapshot(fileInfo) });
  }
  return { manifest, files };
}

async function cleanupPortableExport(directory: string, ownedFiles: string[], audioDirectoryCreated: boolean): Promise<void> {
  const failures: string[] = [];
  for (const filePath of ownedFiles.reverse()) {
    try { await unlink(filePath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (audioDirectoryCreated) {
    try { await rmdir(path.join(directory, PORTABLE_BOARD_AUDIO_DIRECTORY)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(`${path.join(directory, PORTABLE_BOARD_AUDIO_DIRECTORY)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try { await rmdir(directory); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failures.push(`${directory}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (failures.length > 0) throw new Error(`Could not remove the incomplete portable board folder ${directory}. Remove the remaining files manually: ${failures.join('; ')}`);
}

function portableAudioFileName(index: number, managedFileName: string): string {
  return `sound-${String(index + 1).padStart(3, '0')}${path.extname(managedFileName).toLowerCase()}`;
}

export interface PortableBoardExportOptions {
  forbiddenDirectories?: readonly string[];
  copyAudio?: CopyPortableAudio;
}

export async function exportPortableBoard(
  board: SoundBoard,
  managedAudioDirectory: string,
  parentDirectory: string,
  options: PortableBoardExportOptions = {},
): Promise<{ directory: string; boardName: string }> {
  if (!path.isAbsolute(parentDirectory)) throw new Error('Choose a folder on disk.');

  const parent = await realpath(parentDirectory);
  const parentInfo = await lstat(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw new Error('Choose a regular destination folder.');
  for (const forbiddenDirectory of options.forbiddenDirectories ?? []) {
    try {
      const canonicalForbiddenDirectory = await realpath(forbiddenDirectory);
      if (isSameOrContainedPath(canonicalForbiddenDirectory, parent)) {
        throw new Error("Choose a folder outside Soundboard's managed audio and trash folders.");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
  }
  const copyAudio = options.copyAudio ?? copyPortableAudio;
  const audioInfo = await lstat(managedAudioDirectory);
  if (!audioInfo.isDirectory() || audioInfo.isSymbolicLink()) throw new Error('The managed audio folder is not a regular folder.');
  const managedAudio = await realpath(managedAudioDirectory);
  const manifest: PortableBoardManifest = {
    format: PORTABLE_BOARD_FORMAT,
    version: PORTABLE_BOARD_VERSION,
    board: {
      name: board.name,
      sounds: board.sounds.map((sound, index) => ({
        name: sound.name,
        fileName: portableAudioFileName(index, sound.fileName),
        playback: parsePlayback(sound.playback ?? defaultPlaybackSettings()),
      })),
    },
  };
  const manifestContents = JSON.stringify(manifest, null, 2);
  if (Buffer.byteLength(manifestContents, 'utf8') > MAX_PORTABLE_BOARD_MANIFEST_BYTES) {
    throw new Error(`The portable board manifest exceeds ${MAX_PORTABLE_BOARD_MANIFEST_BYTES} bytes.`);
  }

  const sources: Array<{ sound: Sound; path: string; snapshot: PortableFileSnapshot }> = [];
  let totalBytes = 0;
  for (const sound of board.sounds) {
    const sourcePath = path.join(managedAudio, sound.fileName);
    const fileInfo = await lstat(sourcePath);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) throw new Error(`Managed audio must be a regular file: ${sound.fileName}`);
    const canonicalPath = await realpath(sourcePath);
    if (!isContainedPath(managedAudio, canonicalPath)) throw new Error(`Managed audio is outside the library audio folder: ${sound.fileName}`);
    if (!Number.isSafeInteger(fileInfo.size) || fileInfo.size < 0) throw new Error(`Managed audio has an invalid size: ${sound.fileName}`);
    totalBytes += fileInfo.size;
    if (!Number.isSafeInteger(totalBytes)) throw new Error('Portable board audio size exceeds the supported range.');
    sources.push({ sound, path: canonicalPath, snapshot: snapshot(fileInfo) });
  }

  const directory = await createUniquePortableDirectory(parent, board.name);
  const audioDirectory = path.join(directory, PORTABLE_BOARD_AUDIO_DIRECTORY);
  const ownedFiles: string[] = [];
  let audioDirectoryCreated = false;
  let committed = false;
  try {
    await mkdir(audioDirectory, { recursive: false });
    audioDirectoryCreated = true;
    for (const [index, source] of sources.entries()) {
      const destination = path.join(audioDirectory, portableAudioFileName(index, source.sound.fileName));
      await copyAudio(source.path, destination, source.snapshot, () => ownedFiles.push(destination));
    }
    const manifestPath = path.join(directory, PORTABLE_BOARD_MANIFEST);
    await writePortableManifestExclusive(manifestPath, manifestContents, () => ownedFiles.push(manifestPath));
    committed = true;
    return { directory, boardName: board.name };
  } catch (error) {
    if (!committed) {
      try { await cleanupPortableExport(directory, ownedFiles, audioDirectoryCreated); }
      catch (cleanupError) {
        throw new AggregateError([error, cleanupError], `${error instanceof Error ? error.message : String(error)} ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`, { cause: cleanupError });
      }
    }
    throw error;
  }
}

export async function importPortableBoard(
  directory: string,
  managedAudioDirectory: string,
  createId: () => string,
  copyAudio: CopyPortableAudio = copyPortableAudio,
): Promise<SoundBoard> {
  const portable = await readPortableBoard(directory);
  const boardId = createId();
  const importedSounds: Sound[] = [];
  const copiedPaths: string[] = [];
  try {
    for (const sound of portable.manifest.board.sounds) {
      const source = portable.files.get(sound.fileName);
      if (!source) throw new Error(`The portable board is missing referenced audio: ${sound.fileName}`);
      const id = createId();
      const extension = path.extname(sound.fileName).slice(1).toLowerCase();
      const fileName = `${id}.${extension}`;
      const destination = path.join(managedAudioDirectory, fileName);
      await copyAudio(source.path, destination, source.snapshot, () => copiedPaths.push(destination));
      importedSounds.push({ id, name: sound.name, fileName, playback: parsePlayback(sound.playback) });
    }
    return { id: boardId, name: portable.manifest.board.name, sounds: importedSounds };
  } catch (error) {
    await Promise.all(copiedPaths.map((filePath) => unlink(filePath).catch(() => undefined)));
    throw error;
  }
}
