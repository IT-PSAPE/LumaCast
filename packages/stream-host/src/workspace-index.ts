import { migrateDocument } from './schema-migration';
import { type StreamPlatform, createDefaultProject, MAX_STREAM_PROFILES, type SceneCollectionSummary, type StreamProfile, type StreamProfileDocument } from '@lumacast/stream-model';
import { COLLECTION_ID_PATTERN, MAX_COLLECTIONS, PROFILE_DOCUMENT_MIGRATIONS, isRecord } from './project-validation';
import { decodeProject } from './project-decoder';

export interface CollectionIndex {
  version: 1;
  activeCollectionId: string;
  collections: SceneCollectionSummary[];
}

export interface ProfileIndex {
  version: 1;
  activeProfileId: string;
  profiles: StreamProfile[];
}

export function validateCollectionName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a collection name.');
  const name = value.trim();
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Collection names must be 1–80 characters.');
  return name;
}

export function decodeCollectionIndex(value: unknown): CollectionIndex {
  if (!isRecord(value) || value.version !== 1 || typeof value.activeCollectionId !== 'string'
    || !Array.isArray(value.collections) || value.collections.length === 0 || value.collections.length > MAX_COLLECTIONS) {
    throw new Error('Stream contains an invalid scene-collection index.');
  }
  const collections = value.collections.map((entry): SceneCollectionSummary => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !COLLECTION_ID_PATTERN.test(entry.id)) {
      throw new Error('Stream contains an invalid scene collection.');
    }
    return { id: entry.id, name: validateCollectionName(entry.name) };
  });
  const ids = new Set(collections.map((entry) => entry.id));
  const names = new Set(collections.map((entry) => entry.name.toLocaleLowerCase('en-US')));
  if (ids.size !== collections.length || names.size !== collections.length || !ids.has(value.activeCollectionId)) {
    throw new Error('Stream contains duplicate collections or an invalid active collection.');
  }
  return { version: 1, activeCollectionId: value.activeCollectionId, collections };
}

export function validateProfileName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Profile name must be text.');
  const name = value.trim();
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Profile names must be 1–80 characters.');
  return name;
}

export function decodeProfileIndex(value: unknown, platform: StreamPlatform): ProfileIndex {
  if (!isRecord(value) || value.version !== 1 || typeof value.activeProfileId !== 'string'
    || !Array.isArray(value.profiles) || value.profiles.length === 0 || value.profiles.length > MAX_STREAM_PROFILES) {
    throw new Error('Stream contains an invalid profile index.');
  }
  const profiles = value.profiles.map((entry): StreamProfile => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !COLLECTION_ID_PATTERN.test(entry.id)) {
      throw new Error('Stream contains an invalid profile.');
    }
    const name = validateProfileName(entry.name);
    const decoded = decodeProject({ ...createDefaultProject(platform), output: entry.output, hotkeys: entry.hotkeys }, platform);
    return { id: entry.id, name, output: decoded.output, hotkeys: decoded.hotkeys };
  });
  const ids = new Set(profiles.map((profile) => profile.id));
  const names = new Set(profiles.map((profile) => profile.name.toLocaleLowerCase('en-US')));
  if (ids.size !== profiles.length || names.size !== profiles.length || !ids.has(value.activeProfileId)) {
    throw new Error('Stream contains duplicate profiles or an invalid active profile.');
  }
  return { version: 1, activeProfileId: value.activeProfileId, profiles };
}

/** Profiles exported by earlier versions carry another Luma prefix. */
const READABLE_PROFILE_FORMAT = /^luma[a-z]+-profile$/;

export function decodeProfileDocument(value: unknown, platform: StreamPlatform): StreamProfileDocument {
  if (!isRecord(value) || typeof value.format !== 'string' || !READABLE_PROFILE_FORMAT.test(value.format)) {
    throw new Error('This file is not a supported profile.');
  }
  const document = migrateDocument(value, PROFILE_DOCUMENT_MIGRATIONS).document;
  const name = validateProfileName(document.name);
  const decoded = decodeProject({ ...createDefaultProject(platform), output: document.output, hotkeys: document.hotkeys }, platform);
  return { format: 'lumacast-profile', version: 1, name, output: decoded.output, hotkeys: decoded.hotkeys };
}

export function assertUniqueName(index: CollectionIndex, name: string, exceptId?: string): void {
  if (index.collections.some((collection) => collection.id !== exceptId && collection.name.toLocaleLowerCase('en-US') === name.toLocaleLowerCase('en-US'))) {
    throw new Error('A scene collection with that name already exists.');
  }
}

export function uniqueImportedCollectionName(index: CollectionIndex, originalName: string): string {
  const names = new Set(index.collections.map((collection) => collection.name.toLocaleLowerCase('en-US')));
  if (!names.has(originalName.toLocaleLowerCase('en-US'))) return originalName;
  for (let suffix = 2; suffix <= MAX_COLLECTIONS + 1; suffix++) {
    const marker = ` (${suffix})`;
    const candidate = `${originalName.slice(0, 80 - marker.length)}${marker}`;
    if (!names.has(candidate.toLocaleLowerCase('en-US'))) return candidate;
  }
  throw new Error('A unique imported collection name could not be created.');
}

export function assertUniqueProfileName(index: ProfileIndex, name: string, exceptId?: string): void {
  if (index.profiles.some((profile) => profile.id !== exceptId && profile.name.toLocaleLowerCase('en-US') === name.toLocaleLowerCase('en-US'))) {
    throw new Error('A profile with that name already exists.');
  }
}

export function uniqueImportedProfileName(index: ProfileIndex, originalName: string): string {
  const names = new Set(index.profiles.map((profile) => profile.name.toLocaleLowerCase('en-US')));
  if (!names.has(originalName.toLocaleLowerCase('en-US'))) return originalName;
  for (let suffix = 2; suffix <= MAX_STREAM_PROFILES + 1; suffix++) {
    const marker = ` (${suffix})`;
    const candidate = `${originalName.slice(0, 80 - marker.length)}${marker}`;
    if (!names.has(candidate.toLocaleLowerCase('en-US'))) return candidate;
  }
  throw new Error('A unique imported profile name could not be created.');
}
