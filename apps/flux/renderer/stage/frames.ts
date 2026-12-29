import type { Recipe } from '@lumacast/photo-model';
import { useEffect, useRef, useState } from 'react';
import type { ViewFrame, ViewRequest } from '../../shared/desktop-api';

export interface Shown { frame: ViewFrame; id: string; recipe: Recipe; request: ViewRequest }

// Enough for the photo on the stage, the ones made ahead and their originals; more while they are small.
const KEPT = 8, KEPT_BYTES = 256 * 1024 ** 2;
const TRIES = 4;
const kept = new Map<string, Shown>();
const keyOf = ({ lane: _lane, ...request }: ViewRequest) => JSON.stringify(request);

function keep(key: string, shown: Shown) {
  kept.delete(key);
  kept.set(key, shown);
  let bytes = 0;
  for (const { frame } of kept.values()) bytes += frame.data.byteLength;
  for (const [old, { frame }] of kept) { if (kept.size <= KEPT || bytes <= KEPT_BYTES) break; kept.delete(old); bytes -= frame.data.byteLength; }
}
/** The same picture made for another room, as Library and Edit have. */
function otherSize(request: ViewRequest): Shown | undefined {
  if (request.region) return undefined;
  const same = ({ maxEdge: _maxEdge, lane: _lane, ...rest }: ViewRequest) => JSON.stringify(rest);
  const wanted = same(request);
  return [...kept.values()].reverse().find((shown) => shown.id === request.id && same(shown.request) === wanted);
}

async function render(request: ViewRequest, key: string): Promise<Shown | null> {
  const frame = await window.lumaflux.render(request);
  if (!frame) return null;
  const shown = { frame, id: request.id, recipe: request.recipe, request };
  keep(key, shown);
  return shown;
}

/**
 * The newest picture for a request. A new request goes out at once and an answer is shown as soon as it
 * comes, unless a later one is already there; until then the last picture of the same photo stays.
 */
export function useFrame(request: ViewRequest | null): { shown: Shown | null; /** It is the one asked for, and no stand-in. */ settled: boolean; /** Every try went wrong. */ failed: boolean; retry: () => void } {
  const [shown, setShown] = useState<Shown | null>(null);
  const [tries, setTries] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const turn = useRef({ asked: 0, shown: 0 });
  const key = request && keyOf(request);
  useEffect(() => {
    if (!request || !key) return;
    const at = ++turn.current.asked;
    const ready = kept.get(key);
    if (ready) { turn.current.shown = at; keep(key, ready); setShown(ready); return; }
    void render(request, key).then((next) => {
      if (!next || at <= turn.current.shown) return;
      turn.current.shown = at;
      setShown(next);
    }).catch(() => {
      // The engine restarts itself after a crash, so a few more tries are worth it.
      if (at !== turn.current.asked) return;
      if (tries < TRIES) window.setTimeout(() => { if (at === turn.current.asked) setTries(tries + 1); }, 500 * 2 ** tries);
      else setFailed(key);
    });
    // `key` says everything `request` does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tries]);
  useEffect(() => { setTries(0); setFailed(null); }, [key]);
  const retry = () => { setFailed(null); setTries((count) => (count > TRIES ? count + 1 : TRIES + 1)); };
  if (!request) return { shown: null, settled: false, failed: false, retry };
  const ready = key ? kept.get(key) : undefined;
  return { shown: ready ?? (shown && samePicture(shown.request, request) ? shown : null) ?? otherSize(request) ?? null, settled: ready !== undefined, failed: key !== null && failed === key, retry };
}

/** Whether one may stand in for the other until it is there: another edit of the same photo, seen the same way. */
const samePicture = (a: ViewRequest, b: ViewRequest) => a.id === b.id && a.maskId === b.maskId && Boolean(a.uncropped) === Boolean(b.uncropped);

let ahead = 0;
/** Makes the pictures that will probably be wanted next, one after another. A newer list takes the place of this one. */
export async function prepare(requests: readonly ViewRequest[], lane = 'ahead'): Promise<void> {
  const mine = ++ahead;
  for (const request of requests) {
    const key = keyOf(request);
    if (!kept.has(key)) await render({ ...request, lane }, key).catch(() => null);
    if (mine !== ahead) return;
  }
}
/** What is under way is finished; the rest of the list is not wanted any more. */
export function stopPreparing(): void { ahead++; }
