import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { dialog, type BrowserWindow } from 'electron';
import { z } from 'zod';
import { AgentConfigStore, createAgentHost, type AgentPictureSource, type AgentSafeStorage } from '@lumacast/agent-host';
import { createDefaultAgentConfig, type AgentPermissionAnswer } from '@lumacast/agent-model';
import type { PhotoEngine } from '@lumacast/photo-imaging';
import type { Commands } from '@lumacast/photo-library';
import { imageExtensions, isRawFile, startingRecipe } from '@lumacast/photo-model';
import { agentRules } from '../../shared/assistant-tools';
import type { OnScreen } from '../../shared/assistant-bridge';
import type { Thumbnails } from '../thumbnails';
import { McpService } from '../mcp/service';
import { createTools } from '../mcp/tools';
import { createChatTools, FLUX_ASSISTANT } from './chat-tools';
import { Questions } from './questions';

/** As large as providers look at anyway. */
const PICTURE_EDGE = 1568;

/**
 * Carries over what a person set before the chat came: whether outside apps
 * may connect, and the folders, those on unplugged drives too. Once; the old
 * file stays for the version that wrote it.
 */
export function carryOverSettings(dataDir: string, store: Pick<AgentConfigStore, 'save'>): void {
  const old = path.join(dataDir, 'settings.json');
  if (existsSync(path.join(dataDir, 'agent-config.json')) || !existsSync(old)) return;
  try {
    const saved = z.object({ enabled: z.boolean().optional(), roots: z.array(z.string()) }).parse(JSON.parse(readFileSync(old, 'utf8')));
    const config = createDefaultAgentConfig();
    store.save({ ...config, mcp: { ...config.mcp, enabled: saved.enabled === true }, filesystem: { allowedRoots: saved.roots } });
  } catch (error) {
    console.error('The assistant settings could not be carried over:', (error as Error).message);
  }
}

interface AssistantOptions {
  dataDir: string;
  token: string;
  /** The program outside apps start. */
  bridge: string;
  safeStorage: AgentSafeStorage;
  commands: Commands;
  thumbnails: Pick<Thumbnails, 'get'>;
  engine: Pick<PhotoEngine, 'encode'>;
  window: () => BrowserWindow | undefined;
}

export type Assistant = ReturnType<typeof createAssistant>;

/** The assistant: the chat in the window, and the apps it lets in. */
export function createAssistant({ dataDir, token, bridge, safeStorage, commands, thumbnails, engine, window }: AssistantOptions) {
  const { service } = commands;
  const configStore = new AgentConfigStore(dataDir, agentRules);
  carryOverSettings(dataDir, configStore);
  const contents = () => {
    const open = window();
    return open && !open.isDestroyed() ? open.webContents : null;
  };
  const questions = new Questions(contents);
  const tools = () => createTools({ commands, thumbnails }, () => configStore.load().filesystem.allowedRoots);
  const mcp = new McpService({
    dataDir, token, configStore, bridge, createTools: tools,
    library: () => ({ shoots: service.state().shoots, photos: service.allPhotos() }),
  });
  const dropped = new Set<string>();
  let onScreen: OnScreen | null = null;

  const picture = async (file: string, recipe: Parameters<PhotoEngine['encode']>[0]['recipe']) => ({
    mimeType: 'image/jpeg' as const,
    data: Buffer.from(await engine.encode({ path: file, recipe, format: 'jpeg', quality: 85, maxEdge: PICTURE_EDGE, metadata: false, priority: 'visible' })).toString('base64'),
  });
  const pictures: AgentPictureSource = {
    extensions: imageExtensions,
    readFile: (file) => picture(file, startingRecipe(isRawFile(file))),
    readItem: async (id) => {
      const photo = service.photo(id);
      return { name: photo.name, data: await picture(photo.path, photo.recipe) };
    },
  };

  const host = createAgentHost({
    app: FLUX_ASSISTANT,
    userData: dataDir,
    safeStorage,
    configStore,
    tools: createChatTools({ commands, tools: tools(), questions, onScreen: () => onScreen }),
    mcp,
    pictures,
    send: (channel, payload) => contents()?.send(channel, payload),
    showOpenDialog: (_event, options) => dialog.showOpenDialog(window()!, options),
    assertAttachable: (file) => { if (!dropped.has(file)) throw new Error('Choose this file again.'); },
    folderTitle: 'Allow a folder',
    codecContext: (method) => ({ boundary: 'ipc', operation: method, path: '' }),
  });

  return {
    handlers: host.handlers,
    mcp,
    answer: (requestId: string, answer: AgentPermissionAnswer) => questions.answer(requestId, answer),
    setOnScreen: (next: OnScreen) => { onScreen = next; },
    dropped: (file: string) => { dropped.add(file); },
    async close() {
      host.dispose();
      await mcp.close();
    },
  };
}
