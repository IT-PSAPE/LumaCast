import { useEffect, useRef, useState } from 'react';
import type { StreamProject } from '../../shared/desktop-api';
import { subscribeToAnnouncements } from '../shared/announcer';
import { flattenSourceNodes } from '../../shared/source-tree';

export interface OperatorSnapshot {
  activeSceneId: string;
  liveSceneId: string;
  studioMode: boolean;
  scenes: Array<{ id: string; name: string; sources: Array<{ id: string; name: string }> }>;
}

export function operatorSnapshot(project: StreamProject): OperatorSnapshot {
  return {
    activeSceneId: project.activeSceneId,
    liveSceneId: project.liveSceneId,
    studioMode: project.studioMode,
    scenes: project.scenes.map((scene) => ({
      id: scene.id,
      name: scene.name,
      sources: flattenSourceNodes(scene.sources).map((source) => ({ id: source.id, name: source.name })),
    })),
  };
}

function listNames(names: string[]): string {
  return names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
}

/**
 * Plain-language announcement for an operator-visible change: the Program scene
 * switching, the Preview scene changing in Studio Mode, or sources being added
 * to or removed from the scene being edited. Empty when nothing changed (drags,
 * property edits and loading a different collection are silent).
 */
export function describeOperatorChange(previous: OperatorSnapshot | null, next: OperatorSnapshot): string {
  if (!previous) return '';
  const sceneName = (snapshot: OperatorSnapshot, id: string) => snapshot.scenes.find((scene) => scene.id === id)?.name;
  const parts: string[] = [];
  if (previous.liveSceneId !== next.liveSceneId) {
    const name = sceneName(next, next.liveSceneId);
    if (name && previous.scenes.some((scene) => scene.id === next.liveSceneId)) parts.push(`Program is now ${name}`);
  }
  if (next.studioMode && previous.activeSceneId !== next.activeSceneId && previous.studioMode) {
    const name = sceneName(next, next.activeSceneId);
    if (name && next.activeSceneId !== next.liveSceneId) parts.push(`Preview is now ${name}`);
  }
  if (previous.activeSceneId === next.activeSceneId) {
    const before = previous.scenes.find((scene) => scene.id === next.activeSceneId);
    const after = next.scenes.find((scene) => scene.id === next.activeSceneId);
    if (before && after) {
      const beforeIds = new Set(before.sources.map((source) => source.id));
      const afterIds = new Set(after.sources.map((source) => source.id));
      const added = after.sources.filter((source) => !beforeIds.has(source.id)).map((source) => source.name);
      const removed = before.sources.filter((source) => !afterIds.has(source.id)).map((source) => source.name);
      if (added.length > 0) parts.push(`Added ${listNames(added)} to ${after.name}`);
      if (removed.length > 0) parts.push(`Removed ${listNames(removed)} from ${after.name}`);
    }
  }
  return parts.join('. ');
}

/** Polite live region that announces scene switches and source add/remove to assistive technology. */
export function OperatorAnnouncer({ project }: { project: StreamProject }) {
  const previous = useRef<OperatorSnapshot | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const snapshot = operatorSnapshot(project);
  const signature = JSON.stringify([snapshot.activeSceneId, snapshot.liveSceneId, snapshot.studioMode, snapshot.scenes.map((scene) => [scene.id, scene.sources.map((source) => source.id)])]);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  useEffect(() => {
    const message = describeOperatorChange(previous.current, latest.current);
    previous.current = latest.current;
    if (message) setAnnouncement(message);
  }, [signature]);
  // Keyboard-driven changes (nudges, dock moves) announce through the shared channel. A trailing
  // zero-width space on alternate messages lets an identical message be announced again.
  useEffect(() => {
    let toggle = false;
    return subscribeToAnnouncements((message) => {
      toggle = !toggle;
      setAnnouncement(toggle ? message : `${message}\u200b`);
    });
  }, []);
  return <span role="status" aria-live="polite" className="sr-only">{announcement}</span>;
}
