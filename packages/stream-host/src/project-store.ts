import { mkdir, rm } from 'node:fs/promises';
import { backupBeforeRewrite, migrateDocument } from './schema-migration';
import path from 'node:path';
import { type StreamPlatform, createDefaultProject, flattenSourceNodes, MAX_STREAM_PROFILES, type SceneCollectionSummary, type StreamProfile, type StreamProfileDocument, type StreamProfileSummary, type StreamProject, type StreamShortcutProfile, type StreamWorkspace } from '@lumacast/stream-model';
import { COLLECTION_ID_PATTERN, COLLECTION_INDEX_MIGRATIONS, MAX_COLLECTIONS, MAX_COLLECTION_INDEX_BYTES, MAX_PROFILE_INDEX_BYTES, MAX_RECOVERY_PROJECT_BYTES, PROFILE_INDEX_MIGRATIONS, PROJECT_MIGRATIONS, isRecord } from './project-validation';
import { decodeProject } from './project-decoder';
import { type CollectionIndex, type ProfileIndex, decodeCollectionIndex, decodeProfileDocument, assertUniqueName, assertUniqueProfileName, decodeProfileIndex, uniqueImportedCollectionName, uniqueImportedProfileName, validateCollectionName, validateProfileName } from './workspace-index';
import { duplicateProject, prepareCollectionIndex, prepareLegacyProject, prepareProfileIndex, prepareProject, readBoundedFile, writeJsonAtomic } from './project-store-support';

export class ProjectStore {
  private readonly collectionsDirectory: string;
  private readonly indexPath: string;
  private readonly profilesPath: string;
  private readonly legacyPath: string;
  private collectionIndex: CollectionIndex | null = null;
  private profileIndex: ProfileIndex | null = null;
  private operationQueue: Promise<void> = Promise.resolve();
  private readonly platform: StreamPlatform;

  constructor(dataDirectory: string, options: { platform?: StreamPlatform } = {}) {
    this.platform = options.platform ?? 'win32';
    this.collectionsDirectory = path.join(dataDirectory, 'scene-collections');
    this.indexPath = path.join(this.collectionsDirectory, 'index.json');
    this.profilesPath = path.join(this.collectionsDirectory, 'profiles.json');
    this.legacyPath = path.join(dataDirectory, 'scene-collection.json');
  }

  async load(): Promise<StreamWorkspace> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      const project = this.withProfile(await this.readProject(index.activeCollectionId), this.activeProfile(profiles));
      return this.workspace(index, profiles, project);
    });
  }

  /** Waits for all operations already accepted by the main process. */
  flush(): Promise<void> {
    return this.operationQueue;
  }

  /** Reads or edits only shortcut fields, serialized with Studio's project and profile changes. */
  prepareShortcuts(next: StreamShortcutProfile | undefined, register: (profile: StreamShortcutProfile) => void): Promise<StreamShortcutProfile> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      const stored = await this.readProject(index.activeCollectionId);
      const current = this.withProfile(stored, this.activeProfile(profiles));
      const profileFor = (project: StreamProject): StreamShortcutProfile => ({
        activeCollectionId: index.activeCollectionId,
        activeProfileId: profiles.activeProfileId,
        hotkeys: { ...project.hotkeys },
        sceneSwitchHotkeys: { ...project.sceneSwitchHotkeys },
        sourceVisibilityHotkeys: { ...project.sourceVisibilityHotkeys },
        scenes: project.scenes.map((scene) => ({
          id: scene.id, name: scene.name,
          sources: flattenSourceNodes(scene.sources).map((source) => ({ id: source.id, name: source.name })),
        })),
      });
      const previous = profileFor(current);
      if (next === undefined) {
        try { register(previous); }
        catch (error) { previous.registrationError = error instanceof Error ? error.message : String(error); }
        return previous;
      }
      if (!next || next.activeCollectionId !== index.activeCollectionId || next.activeProfileId !== profiles.activeProfileId) {
        throw new Error('The active Stream collection or profile changed. Reload shortcuts and try again.');
      }
      if (!isRecord(next.hotkeys) || !isRecord(next.sceneSwitchHotkeys) || !isRecord(next.sourceVisibilityHotkeys)) {
        throw new Error('Invalid Stream shortcut settings.');
      }
      const project = decodeProject({
        ...current,
        hotkeys: next.hotkeys,
        sceneSwitchHotkeys: next.sceneSwitchHotkeys,
        sourceVisibilityHotkeys: next.sourceVisibilityHotkeys,
      }, this.platform);
      const contents = prepareProject(project);
      const updated = profileFor(project);
      register(updated);
      const nextProfiles: ProfileIndex = {
        ...profiles,
        profiles: profiles.profiles.map((profile) => profile.id === profiles.activeProfileId
          ? { ...profile, hotkeys: project.hotkeys } : profile),
      };
      try {
        await writeJsonAtomic(this.projectPath(index.activeCollectionId), contents);
        await writeJsonAtomic(this.profilesPath, prepareProfileIndex(nextProfiles));
        this.profileIndex = nextProfiles;
      } catch (error) {
        try { await writeJsonAtomic(this.projectPath(index.activeCollectionId), prepareProject(stored)); }
        finally { register(previous); }
        throw error;
      }
      return updated;
    });
  }

  save(collectionId: string, profileId: string, value: unknown): Promise<void> {
    const project = decodeProject(value, this.platform);
    return this.serialize(async () => {
      const projectContents = prepareProject(project);
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      if (!index.collections.some((collection) => collection.id === collectionId)) throw new Error('The scene collection no longer exists.');
      if (profiles.activeProfileId !== profileId) throw new Error('The active profile changed before these settings could be saved.');
      const activeProfile = this.activeProfile(profiles);
      const nextProfiles: ProfileIndex = {
        ...profiles,
        profiles: profiles.profiles.map((profile) => profile.id === profileId
          ? { ...profile, output: project.output, hotkeys: project.hotkeys }
          : profile),
      };
      if (JSON.stringify(activeProfile.output) !== JSON.stringify(project.output)
        || JSON.stringify(activeProfile.hotkeys) !== JSON.stringify(project.hotkeys)) {
        const profileContents = prepareProfileIndex(nextProfiles);
        await writeJsonAtomic(this.profilesPath, profileContents);
        this.profileIndex = nextProfiles;
      }
      await writeJsonAtomic(this.projectPath(collectionId), projectContents);
    });
  }

  validateImportedProject(value: unknown): StreamProject {
    const project = decodeProject(value, this.platform);
    prepareProject(project);
    return project;
  }

  exportCollection(id: string): Promise<{ name: string; project: StreamProject }> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const collection = index.collections.find((item) => item.id === id);
      if (!collection) throw new Error('The scene collection does not exist.');
      return { name: collection.name, project: await this.readProject(id) };
    });
  }

  importCollection(nameValue: unknown, projectValue: unknown): Promise<StreamWorkspace> {
    const project = decodeProject(projectValue, this.platform);
    const requestedName = validateCollectionName(nameValue);
    return this.serialize(async () => {
      prepareProject(project);
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      if (index.collections.length >= MAX_COLLECTIONS) throw new Error(`Stream supports up to ${MAX_COLLECTIONS} scene collections.`);
      const name = uniqueImportedCollectionName(index, requestedName);
      const collection = { id: crypto.randomUUID(), name };
      const importedProject = this.withProfile(project, this.activeProfile(profiles));
      const next: CollectionIndex = { ...index, activeCollectionId: collection.id, collections: [...index.collections, collection] };
      const projectContents = prepareProject(importedProject);
      const indexContents = prepareCollectionIndex(next);
      await writeJsonAtomic(this.projectPath(collection.id), projectContents);
      try {
        await writeJsonAtomic(this.indexPath, indexContents);
      } catch (error) {
        await rm(this.projectPath(collection.id), { force: true });
        throw error;
      }
      this.collectionIndex = next;
      return this.workspace(next, profiles, importedProject);
    });
  }

  create(nameValue: unknown, duplicateCurrent: boolean): Promise<StreamWorkspace> {
    const name = validateCollectionName(nameValue);
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      assertUniqueName(index, name);
      if (index.collections.length >= MAX_COLLECTIONS) throw new Error(`Stream supports up to ${MAX_COLLECTIONS} scene collections.`);
      const sourceProject = duplicateCurrent ? await this.readProject(index.activeCollectionId) : null;
      const project = this.withProfile(sourceProject ? duplicateProject(sourceProject) : createDefaultProject(this.platform), this.activeProfile(profiles));
      const collection = { id: crypto.randomUUID(), name };
      const next: CollectionIndex = { ...index, activeCollectionId: collection.id, collections: [...index.collections, collection] };
      const projectContents = prepareProject(project);
      const indexContents = prepareCollectionIndex(next);
      await writeJsonAtomic(this.projectPath(collection.id), projectContents);
      try {
        await writeJsonAtomic(this.indexPath, indexContents);
      } catch (error) {
        await rm(this.projectPath(collection.id), { force: true });
        throw error;
      }
      this.collectionIndex = next;
      return this.workspace(next, profiles, project);
    });
  }

  activate(id: string): Promise<StreamWorkspace> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      if (!index.collections.some((collection) => collection.id === id)) throw new Error('The scene collection does not exist.');
      const project = this.withProfile(await this.readProject(id), this.activeProfile(profiles));
      const next = { ...index, activeCollectionId: id };
      await writeJsonAtomic(this.indexPath, prepareCollectionIndex(next));
      this.collectionIndex = next;
      return this.workspace(next, profiles, project);
    });
  }

  rename(id: string, nameValue: unknown): Promise<SceneCollectionSummary[]> {
    const name = validateCollectionName(nameValue);
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      if (!index.collections.some((collection) => collection.id === id)) throw new Error('The scene collection does not exist.');
      assertUniqueName(index, name, id);
      const next = { ...index, collections: index.collections.map((collection) => collection.id === id ? { ...collection, name } : collection) };
      await writeJsonAtomic(this.indexPath, prepareCollectionIndex(next));
      this.collectionIndex = next;
      return next.collections;
    });
  }

  delete(id: string): Promise<StreamWorkspace> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profiles = await this.ensureProfiles(index);
      if (index.collections.length <= 1) throw new Error('The final scene collection cannot be deleted.');
      if (!index.collections.some((collection) => collection.id === id)) throw new Error('The scene collection does not exist.');
      const collections = index.collections.filter((collection) => collection.id !== id);
      const activeCollectionId = index.activeCollectionId === id ? collections[0]!.id : index.activeCollectionId;
      const project = this.withProfile(await this.readProject(activeCollectionId), this.activeProfile(profiles));
      const next: CollectionIndex = { ...index, activeCollectionId, collections };
      await writeJsonAtomic(this.indexPath, prepareCollectionIndex(next));
      this.collectionIndex = next;
      void rm(this.projectPath(id), { force: true }).catch(() => undefined);
      return this.workspace(next, profiles, project);
    });
  }

  createProfile(nameValue: unknown, duplicateCurrent: boolean): Promise<StreamWorkspace> {
    const name = validateProfileName(nameValue);
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profileIndex = await this.ensureProfiles(index);
      assertUniqueProfileName(profileIndex, name);
      if (profileIndex.profiles.length >= MAX_STREAM_PROFILES) throw new Error(`Stream supports up to ${MAX_STREAM_PROFILES} profiles.`);
      const current = this.activeProfile(profileIndex);
      const defaults = createDefaultProject(this.platform);
      const profile: StreamProfile = {
        id: crypto.randomUUID(),
        name,
        output: duplicateCurrent ? { ...current.output, recordingAudioTracks: [...current.output.recordingAudioTracks] } : defaults.output,
        hotkeys: duplicateCurrent ? { ...current.hotkeys } : defaults.hotkeys,
      };
      const next: ProfileIndex = { ...profileIndex, activeProfileId: profile.id, profiles: [...profileIndex.profiles, profile] };
      await writeJsonAtomic(this.profilesPath, prepareProfileIndex(next));
      this.profileIndex = next;
      const project = this.withProfile(await this.readProject(index.activeCollectionId), profile);
      return this.workspace(index, next, project);
    });
  }

  activateProfile(id: string): Promise<StreamWorkspace> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profileIndex = await this.ensureProfiles(index);
      const profile = profileIndex.profiles.find((item) => item.id === id);
      if (!profile) throw new Error('The profile does not exist.');
      const next = { ...profileIndex, activeProfileId: id };
      await writeJsonAtomic(this.profilesPath, prepareProfileIndex(next));
      this.profileIndex = next;
      const project = this.withProfile(await this.readProject(index.activeCollectionId), profile);
      return this.workspace(index, next, project);
    });
  }

  renameProfile(id: string, nameValue: unknown): Promise<StreamProfileSummary[]> {
    const name = validateProfileName(nameValue);
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profileIndex = await this.ensureProfiles(index);
      if (!profileIndex.profiles.some((profile) => profile.id === id)) throw new Error('The profile does not exist.');
      assertUniqueProfileName(profileIndex, name, id);
      const next = { ...profileIndex, profiles: profileIndex.profiles.map((profile) => profile.id === id ? { ...profile, name } : profile) };
      await writeJsonAtomic(this.profilesPath, prepareProfileIndex(next));
      this.profileIndex = next;
      return next.profiles.map(({ id: profileId, name: profileName }) => ({ id: profileId, name: profileName }));
    });
  }

  deleteProfile(id: string): Promise<StreamWorkspace> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profileIndex = await this.ensureProfiles(index);
      if (profileIndex.profiles.length <= 1) throw new Error('The final profile cannot be deleted.');
      if (!profileIndex.profiles.some((profile) => profile.id === id)) throw new Error('The profile does not exist.');
      const profiles = profileIndex.profiles.filter((profile) => profile.id !== id);
      const activeProfileId = profileIndex.activeProfileId === id ? profiles[0]!.id : profileIndex.activeProfileId;
      const next: ProfileIndex = { ...profileIndex, activeProfileId, profiles };
      await writeJsonAtomic(this.profilesPath, prepareProfileIndex(next));
      this.profileIndex = next;
      const project = this.withProfile(await this.readProject(index.activeCollectionId), this.activeProfile(next));
      return this.workspace(index, next, project);
    });
  }

  exportProfile(id: string): Promise<StreamProfileDocument> {
    return this.serialize(async () => {
      const index = await this.ensureIndex();
      const profileIndex = await this.ensureProfiles(index);
      const profile = profileIndex.profiles.find((item) => item.id === id);
      if (!profile) throw new Error('The profile does not exist.');
      return {
        format: 'lumastream-profile',
        version: 1,
        name: profile.name,
        output: { ...profile.output, recordingAudioTracks: [...profile.output.recordingAudioTracks] },
        hotkeys: { ...profile.hotkeys },
      };
    });
  }

  importProfile(value: unknown): Promise<StreamWorkspace> {
    return this.serialize(async () => {
      const document = decodeProfileDocument(value, this.platform);
      const index = await this.ensureIndex();
      const profileIndex = await this.ensureProfiles(index);
      if (profileIndex.profiles.length >= MAX_STREAM_PROFILES) throw new Error(`Stream supports up to ${MAX_STREAM_PROFILES} profiles.`);
      const name = uniqueImportedProfileName(profileIndex, document.name);
      const profile: StreamProfile = {
        id: crypto.randomUUID(),
        name,
        output: { ...document.output, recordingAudioTracks: [...document.output.recordingAudioTracks] },
        hotkeys: { ...document.hotkeys },
      };
      const project = this.withProfile(await this.readProject(index.activeCollectionId), profile);
      const next: ProfileIndex = { ...profileIndex, activeProfileId: profile.id, profiles: [...profileIndex.profiles, profile] };
      await writeJsonAtomic(this.profilesPath, prepareProfileIndex(next));
      this.profileIndex = next;
      return this.workspace(index, next, project);
    });
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation);
    this.operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async ensureIndex(): Promise<CollectionIndex> {
    if (this.collectionIndex) return this.collectionIndex;
    await mkdir(this.collectionsDirectory, { recursive: true });
    try {
      const bytes = await readBoundedFile(this.indexPath, MAX_COLLECTION_INDEX_BYTES, 'The scene-collection index is too large to open.');
      const migration = migrateDocument(JSON.parse(bytes.toString('utf8')), COLLECTION_INDEX_MIGRATIONS);
      const index = decodeCollectionIndex(migration.document);
      if (migration.migrated) {
        const contents = prepareCollectionIndex(index);
        await backupBeforeRewrite(this.indexPath, migration.fromVersion);
        await writeJsonAtomic(this.indexPath, contents);
      }
      this.collectionIndex = index;
      return index;
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    }

    let initial = createDefaultProject(this.platform);
    let legacyBytes: Buffer | undefined;
    try {
      legacyBytes = await readBoundedFile(this.legacyPath, MAX_RECOVERY_PROJECT_BYTES, 'Stream project exceeds the 128 MiB recovery limit. The original file was left untouched.');
      initial = decodeProject(migrateDocument(JSON.parse(legacyBytes.toString('utf8')), PROJECT_MIGRATIONS).document, this.platform);
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    }
    const collection = { id: crypto.randomUUID(), name: 'Scene Collection' };
    const index: CollectionIndex = { version: 1, activeCollectionId: collection.id, collections: [collection] };
    const projectContents = legacyBytes ? prepareLegacyProject(initial, legacyBytes) : prepareProject(initial);
    const indexContents = prepareCollectionIndex(index);
    await writeJsonAtomic(this.projectPath(collection.id), projectContents);
    await writeJsonAtomic(this.indexPath, indexContents);
    this.collectionIndex = index;
    return index;
  }

  private async ensureProfiles(index: CollectionIndex): Promise<ProfileIndex> {
    if (this.profileIndex) return this.profileIndex;
    try {
      const bytes = await readBoundedFile(this.profilesPath, MAX_PROFILE_INDEX_BYTES, 'The profile index is too large to open.');
      const migration = migrateDocument(JSON.parse(bytes.toString('utf8')), PROFILE_INDEX_MIGRATIONS);
      const profiles = decodeProfileIndex(migration.document, this.platform);
      if (migration.migrated) {
        const contents = prepareProfileIndex(profiles);
        await backupBeforeRewrite(this.profilesPath, migration.fromVersion);
        await writeJsonAtomic(this.profilesPath, contents);
      }
      this.profileIndex = profiles;
      return profiles;
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error;
    }

    const legacyProject = await this.readProject(index.activeCollectionId);
    const profileId = crypto.randomUUID();
    const initial: ProfileIndex = {
      version: 1,
      activeProfileId: profileId,
      profiles: [{ id: profileId, name: 'Profile 1', output: legacyProject.output, hotkeys: legacyProject.hotkeys }],
    };
    await writeJsonAtomic(this.profilesPath, prepareProfileIndex(initial));
    this.profileIndex = initial;
    return initial;
  }

  private activeProfile(index: ProfileIndex): StreamProfile {
    const profile = index.profiles.find((item) => item.id === index.activeProfileId);
    if (!profile) throw new Error('The active profile does not exist.');
    return profile;
  }

  private withProfile(project: StreamProject, profile: StreamProfile): StreamProject {
    return {
      ...project,
      output: { ...profile.output, recordingAudioTracks: [...profile.output.recordingAudioTracks] },
      hotkeys: { ...profile.hotkeys },
    };
  }

  private workspace(index: CollectionIndex, profileIndex: ProfileIndex, project: StreamProject): StreamWorkspace {
    return {
      activeCollectionId: index.activeCollectionId,
      collections: index.collections.map(({ id, name }) => ({ id, name })),
      activeProfileId: profileIndex.activeProfileId,
      profiles: profileIndex.profiles.map(({ id, name }) => ({ id, name })),
      project,
    };
  }

  private async readProject(id: string): Promise<StreamProject> {
    const projectPath = this.projectPath(id);
    const bytes = await readBoundedFile(projectPath, MAX_RECOVERY_PROJECT_BYTES, 'Stream project exceeds the 128 MiB recovery limit. The original file was left untouched.');
    const migration = migrateDocument(JSON.parse(bytes.toString('utf8')), PROJECT_MIGRATIONS);
    const project = decodeProject(migration.document, this.platform);
    if (migration.migrated) {
      const contents = prepareLegacyProject(project, bytes);
      await backupBeforeRewrite(projectPath, migration.fromVersion);
      // Oversized projects remain intact until the operator reduces them below the save limit.
      if (typeof contents === 'string') await writeJsonAtomic(projectPath, contents);
    }
    return project;
  }

  private projectPath(id: string): string {
    if (!COLLECTION_ID_PATTERN.test(id)) throw new Error('Invalid scene collection ID.');
    return path.join(this.collectionsDirectory, `${id}.json`);
  }
}
