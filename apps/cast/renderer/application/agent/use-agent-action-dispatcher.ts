// The action dispatcher: the single gate every agent-originated change to this
// application passes through.
//
// Main (the in-app assistant runtime and the MCP server) never touches the
// repository. It sends an `AgentActionRequest`; this hook validates permission,
// executes, and answers with exactly one `AgentActionResponse`. Undo history,
// the live-show verbs, and the store's serialized mutation queue all live in
// the renderer, so this is where an agent's intent becomes an effect.
//
// Requests are processed strictly one at a time, in arrival order, because a
// model's next action routinely depends on the previous one's result. Batch
// begin/end events ride the same queue so a batch cannot close while the
// actions inside it are still pending.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ActionId, ActionMetadata, ActionRiskClass } from '@lumacast/commands';
import { ACTION_METADATA, isPlaybackAutomationEdit } from '@lumacast/commands';
import type {
  AgentActionRequest,
  AgentActionResponse,
  AgentBatchEvent,
  ActionRpcBinding,
  MainActionId,
  RendererActionId,
} from '@lumacast/protocol';
import { ACTION_RPC_BINDINGS, isSnapshotPatch } from '@lumacast/protocol';
import { useCast } from '../../contexts/app-context';
import { setOutputChannelEnabled, useOutputChannelsStore } from '../../contexts/output-channels';
import { usesNativeNdi } from '../../contexts/output-channels/output-channels';
import { useAppStore } from '../../contexts/app-store';
import { useAssetEditor } from '../../contexts/asset-editor/asset-editor-context';
import { useElements } from '../../contexts/canvas/canvas-context';
import { useNavigation } from '../../contexts/navigation-context';
import { usePlayback } from '../../contexts/playback/playback-context';
import { usePlaybackSchedules } from '../../contexts/playback-schedules-context';
import { useSlides } from '../../contexts/slide-context';
import { useTimers } from '../../contexts/timers/timers-context';
import { useWorkbench } from '../../contexts/workbench-context';
import { usePanelRoute } from '../../components/layout/panel-split/split-panel';
import { useAutomation } from '../../features/automation';
import { useCommandPalette } from '../../contexts/command-palette-context';
import { useLyricEditor } from '../../features/items';
import { cancelAgentPermissionPrompt, requestAgentPermission, denyAllAgentPermissionPrompts } from '../../features/agent';
import { cancelledResponse } from './permission-gate';
import { runAgentMutation } from './agent-mutation';
import { invokeRpc } from './rpc-invokers';
import { resolveAssetIdReferences } from './asset-id-resolution';
import {
  InvalidActionParamsError,
  executeRendererAction,
  type RendererActionContexts,
} from './renderer-action-executors';
import { castApi } from '@renderer/runtime/cast-gateway';

type QueueItem =
  | { kind: 'action'; request: AgentActionRequest }
  | { kind: 'batch'; event: AgentBatchEvent };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function paramsRecord(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (!isRecord(params)) throw new InvalidActionParamsError('params must be an object');
  return params;
}

/** Read the stores directly so an output change need not wait for a render. */
function hasEnabledOutput(): boolean {
  const { channels, activeIds } = useOutputChannelsStore.getState();
  const { ndiOutputState } = useAppStore.getState();
  return channels.some((channel) => usesNativeNdi(channel)
    ? ndiOutputState[channel.destination.sender]
    : activeIds.has(channel.id));
}

// ─── Main-site argument building ────────────────────────────────────

function buildArgs(binding: ActionRpcBinding, params: Record<string, unknown>): unknown[] {
  if (binding.args.length === 1 && binding.args[0] === 'input') return [params];
  const args = binding.args.map((field) => params[field]);
  // Trailing optionals (`position?`, `options?`) are dropped rather than sent
  // as explicit `undefined`, so the RPC sees the same shape a UI call makes.
  while (args.length > 0 && args[args.length - 1] === undefined) args.pop();
  return args;
}

async function invokeMainAction(actionId: MainActionId, params: Record<string, unknown>): Promise<unknown> {
  const binding = ACTION_RPC_BINDINGS[actionId];
  if (!binding.method) throw new Error('Not implemented');

  const resolved = binding.resolve ? binding.resolve(params) : null;
  const method = resolved ? resolved.method : binding.method;
  const args = resolved ? resolved.args : buildArgs(binding, params);

  return invokeRpc(castApi, method, args);
}

// ─── Hook ───────────────────────────────────────────────────────────

/**
 * Mounted exactly once, by `<AgentActionDispatcher />` in `App.tsx`. Two
 * instances would each answer every request and race their responses.
 */
export function useAgentActionDispatcher(): void {
  const cast = useCast();
  const slides = useSlides();
  const navigation = useNavigation();
  const playback = usePlayback();
  const schedules = usePlaybackSchedules();
  const automation = useAutomation();
  const workbench = useWorkbench();
  const elements = useElements();
  const panelRoute = usePanelRoute();
  const commandPalette = useCommandPalette();
  const lyricEditor = useLyricEditor();
  const timers = useTimers();
  const assetEditor = useAssetEditor();

  /**
   * Commits whatever the active editor has staged before an agent writes to
   * the same rows. Without this an agent's `element.update` lands underneath
   * an unpushed inspector edit, and the next `pushChanges` silently reverts
   * it. Each family is a no-op when it has nothing pending.
   */
  const flushStagedEdits = useCallback(async () => {
    for (const family of [assetEditor.theme, assetEditor.overlay, assetEditor.deck, assetEditor.stage]) {
      if (family.hasPendingChanges) await family.pushChanges();
    }
  }, [assetEditor]);

  const contexts = useMemo<RendererActionContexts>(() => ({
    cast,
    slides,
    navigation,
    playback,
    schedules,
    automation,
    workbench,
    elements,
    panelRoute,
    commandPalette,
    lyricEditor,
    timers,
    flushStagedEdits,
  }), [
    automation, cast, commandPalette, elements, flushStagedEdits, lyricEditor,
    navigation, panelRoute, playback, schedules, slides, timers, workbench,
  ]);

  // The processing loop is async and long-lived, so it reads contexts and
  // output state through refs rather than closing over one render's values.
  // `flushStagedEdits` gets its own ref for a second reason: `useAssetEditor`
  // composes four contexts into a fresh object on every render, so closing
  // over it would change `runAction`'s identity every render and tear the IPC
  // subscription down and up again — denying any permission prompt that was
  // open at the time.
  const contextsRef = useRef(contexts);
  contextsRef.current = contexts;
  const flushRef = useRef(flushStagedEdits);
  flushRef.current = flushStagedEdits;

  const queueRef = useRef<QueueItem[]>([]);
  const cancelledRef = useRef(new Set<string>());
  const openBatchesRef = useRef(new Set<string>());
  const drainingRef = useRef(false);
  const lifecycleRef = useRef(0);

  const respond = useCallback(async (response: AgentActionResponse) => {
    cancelledRef.current.delete(response.requestId);
    try {
      await castApi.agentRespondAction(response);
    } catch (error) {
      // A failed response is main's problem (its request times out); it must
      // never stop the queue from draining the rest.
      console.error('[AgentDispatcher] Failed to deliver response:', error);
    }
  }, []);

  const runAction = useCallback(async (request: AgentActionRequest): Promise<AgentActionResponse> => {
    const { requestId, actionId } = request;
    const lifecycle = lifecycleRef.current;
    const isCancelled = (id: string) => cancelledRef.current.has(id) || lifecycleRef.current !== lifecycle;
    const metadata: ActionMetadata | undefined = ACTION_METADATA[actionId as ActionId];
    if (!metadata) return { requestId, outcome: 'denied', reason: 'unknown-action' };

    // The output can start while a prompt, editor flush or store mutation is
    // pending. Re-check before dispatch, and discard a standing grant if a new
    // interlocked prompt becomes necessary.
    const needsInterlock = () => metadata.risk === 'broadcast' && request.interlockEnabled && hasEnabledOutput();
    const playbackEdit = isPlaybackAutomationEdit(actionId);
    const isMutation = actionId !== 'clipboard.write' && (metadata.risk === 'write' || metadata.risk === 'destructive'
      || actionId === 'media.import' || actionId === 'media.replaceSource' || playbackEdit);
    let interlock = false;
    let needsApproval = request.decision === 'ask';
    let flushed = false;
    let alwaysAllow: ActionRiskClass | undefined;

    try {
      for (;;) {
        const stale = cancelledResponse(requestId, isCancelled);
        if (stale) return stale;
        if (!interlock && needsInterlock()) {
          interlock = true;
          needsApproval = true;
          flushed = false;
          alwaysAllow = undefined;
        }
        if (needsApproval) {
          const allowAlways = !interlock && !playbackEdit;
          const answer = await requestAgentPermission({
            principal: request.principal,
            actionId: metadata.id,
            title: metadata.title,
            risk: metadata.risk,
            params: request.params,
            interlock,
            allowAlways,
            requestId,
          });
          const stale = cancelledResponse(requestId, isCancelled);
          if (stale) return stale;
          if (answer === 'deny' || (answer === 'always-allow' && !allowAlways)) {
            return { requestId, outcome: 'denied', reason: interlock ? 'interlock' : 'user' };
          }
          if (answer === 'always-allow') alwaysAllow = metadata.risk;
          needsApproval = false;
          continue;
        }

        const params = paramsRecord(request.params);

        if (metadata.site === 'main') {
          if (isMutation && !flushed) {
            // Staged edits belong to the user and must be saved before the
            // agent's mutation enters the store queue.
            await flushRef.current();
            flushed = true;
            continue;
          }

          // Agent-facing media references are asset ids; the RPC wants the
          // snapshot's masked src. Resolve them against the latest snapshot.
          const invoke = (mediaAssets: NonNullable<typeof contextsRef.current.cast.snapshot>['mediaAssets']) => {
            const resolved = resolveAssetIdReferences(params, (assetId) => (
              mediaAssets.find((asset) => asset.id === assetId)?.src ?? null
            ));
            return invokeMainAction(actionId as MainActionId, resolved);
          };

          if (isMutation) {
            let retryForInterlock = false;
            const batchId = request.batchId !== null && openBatchesRef.current.has(request.batchId)
              ? request.batchId : null;
            const result = await runAgentMutation(contextsRef.current.cast, actionId as MainActionId, batchId, async (snapshot) => {
              // The store may have been busy with a user edit. Never hold its
              // queue while asking for permission, and never invoke a request
              // that was cancelled while waiting for its turn.
              if (isCancelled(requestId)) return null;
              if (!interlock && needsInterlock()) {
                retryForInterlock = true;
                return null;
              }
              return invoke(snapshot.mediaAssets);
            });
            if (retryForInterlock) continue;
            return { requestId, outcome: 'succeeded', result: result ?? null, ...(alwaysAllow ? { alwaysAllow } : {}) };
          }

          if (actionId === 'output.setEnabled') {
            const result = await setOutputChannelEnabled(String(params.name), params.enabled === true,
              () => !isCancelled(requestId) && (interlock || !needsInterlock()));
            // The channel queue released us without switching. Recheck the
            // request outside that queue and ask if the show became live.
            if (result === null) continue;
            return { requestId, outcome: 'succeeded', result, ...(alwaysAllow ? { alwaysAllow } : {}) };
          }

          const raw = await invoke(contextsRef.current.cast.snapshot?.mediaAssets ?? []);
          if (actionId === 'media.ensureDerivative' && isRecord(raw) && isSnapshotPatch(raw.patch)) {
            await contextsRef.current.cast.applyPatchLocally(raw.patch);
            const { patch: _patch, ...result } = raw;
            return { requestId, outcome: 'succeeded', result, ...(alwaysAllow ? { alwaysAllow } : {}) };
          }
          return { requestId, outcome: 'succeeded', result: raw ?? null, ...(alwaysAllow ? { alwaysAllow } : {}) };
        }

        const result = await executeRendererAction(actionId as RendererActionId, params, contextsRef.current);
        return { requestId, outcome: 'succeeded', result: result ?? null, ...(alwaysAllow ? { alwaysAllow } : {}) };
      }
    } catch (error) {
      if (error instanceof InvalidActionParamsError) {
        return { requestId, outcome: 'denied', reason: 'invalid-params' };
      }
      const message = error instanceof Error ? error.message : String(error);
      return { requestId, outcome: 'failed', error: message, ...(alwaysAllow ? { alwaysAllow } : {}) };
    }
  }, []);

  const drain = useCallback(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const item = queueRef.current.shift();
        if (!item) break;

        if (item.kind === 'batch') {
          const { batchId, phase } = item.event;
          // Track logical batches only. Store mutations attach their own
          // history entries, so user edits remain independent while idle or
          // while a permission prompt is open.
          if (phase === 'begin') {
            if (openBatchesRef.current.has(batchId)) continue;
            openBatchesRef.current.add(batchId);
          } else {
            if (!openBatchesRef.current.delete(batchId)) continue;
          }
          continue;
        }

        const { request } = item;
        if (cancelledRef.current.has(request.requestId)) {
          await respond({ requestId: request.requestId, outcome: 'cancelled' });
          continue;
        }

        const lifecycle = lifecycleRef.current;
        const response = await runAction(request);
        // Cancelled while it ran: report the cancellation, not the outcome —
        // main has already stopped waiting for this request.
        if (cancelledRef.current.has(request.requestId) || lifecycleRef.current !== lifecycle) {
          await respond({ requestId: request.requestId, outcome: 'cancelled' });
          continue;
        }
        await respond(response);
      }
    } finally {
      drainingRef.current = false;
    }
  }, [respond, runAction]);

  useEffect(() => {
    const queue = queueRef.current;
    const cancelled = cancelledRef.current;
    const openBatches = openBatchesRef.current;

    const unsubscribeRequest = castApi.onAgentActionRequest((request) => {
      if (cancelled.has(request.requestId)) {
        cancelled.delete(request.requestId);
        void respond({ requestId: request.requestId, outcome: 'cancelled' });
        return;
      }
      queue.push({ kind: 'action', request });
      void drain();
    });

    const unsubscribeBatch = castApi.onAgentBatch((event) => {
      queue.push({ kind: 'batch', event });
      void drain();
    });

    const unsubscribeCancelled = castApi.onAgentActionCancelled(({ requestId }) => {
      cancelled.add(requestId);
      // Closes the open prompt (if this request is showing one) as a denial.
      cancelAgentPermissionPrompt(requestId);
      const index = queue.findIndex((item) => item.kind === 'action' && item.request.requestId === requestId);
      if (index === -1) return;
      queue.splice(index, 1);
      void respond({ requestId, outcome: 'cancelled' });
    });

    return () => {
      unsubscribeRequest();
      unsubscribeBatch();
      unsubscribeCancelled();
      lifecycleRef.current += 1;
      for (const item of queue) {
        if (item.kind === 'action') void respond({ requestId: item.request.requestId, outcome: 'cancelled' });
      }
      queue.length = 0;
      cancelled.clear();
      openBatches.clear();
      denyAllAgentPermissionPrompts();
    };
  }, [drain, respond]);
}
