import { isLossless, isVideoFormat } from '@lumacast/media-model';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PictureChoices, RecastApi } from '../shared/api';
import { measureKey, pictureRate, playedTotal, qualityForTotal, sampleOf, spreadTotal, timesWrong, weightOf, type Curves } from './sizes';
import { choicesOf, exportTargets, isLocked, usableItems, type Item, type State } from './store';

export interface Sizes {
  /** The files Export covers, together. The last known number stays until a new one lands. */
  total: number | null;
  /** Where the slider stands. */
  quality: number;
  /** Set when a typed size is below what can be made. */
  smallest: number | null;
  /** kbps of the picture in the video on screen. */
  videoRate: number | null;
  /** A number is on its way, and the one shown is out of date. */
  measuring: boolean;
  /** The typed size is more than the best quality needs. */
  overBest: boolean;
}

const settle = 350;
const videoSamples = 3;
const pictureSamples = 8;
/** Halving steps from 1 to 100 while looking for the quality of a typed size. */
const searchSteps = 6;

interface Found<T> { key: string; item: Item; value: T }

/** Works out sizes a little after the last change, one file after another, and drops answers nobody waits for any more. */
export function useSizes(state: State, api: RecastApi): Sizes {
  const choices = choicesOf(state);
  const items = usableItems(state);
  const tools = JSON.stringify(state.tools);
  const [curves, setCurves] = useState<Curves>(new Map());
  const [measured, setMeasured] = useState<ReadonlyMap<string, Found<number>>>(new Map());
  const [fit, setFit] = useState<{ for: string; quality: number; smallest: number | null; overBest?: boolean } | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const curveKeys = useRef(new Map<string, string>());
  const measuredNow = useRef(measured);
  measuredNow.current = measured;

  const video = choices?.kind === 'video' && isVideoFormat(choices.format) && choices.videoRate === undefined ? choices : null;
  const still = choices?.kind === 'picture' || (choices?.kind === 'pdf' && choices.format === 'pdf') ? choices : null;
  const typed = choices && 'totalBytes' in choices ? choices.totalBytes : undefined;
  // Looking for a typed size asks about the same file, and two askers would keep ending each other.
  const work = video ?? (still?.kind === 'picture' && typed !== undefined ? null : still);
  const wrong = items.some(timesWrong);
  const paused = wrong || isLocked(state) || state.items.some((item) => item.opening);
  const sample = useMemo(() => work ? sampleOf(usableItems(state), state.selected, video ? videoSamples : pictureSamples) : [], [work, video, state]);
  const keys = work ? sample.map((item) => measureKey(item, work, tools)).join('\n') : '';
  const first = items.find((item) => item.file.id === state.selected) ?? items[0];
  const latest = useRef({ sample, video, still, items, typed, first });
  latest.current = { sample, video, still, items, typed, first };

  useEffect(() => {
    if (!keys || paused) return;
    const { video: asVideo, still: asStill } = latest.current;
    const known = (item: Item) => asVideo ? curveKeys.current.get(item.file.id) === measureKey(item, asVideo, tools)
      : !!asStill && measuredNow.current.get(item.file.id)?.key === measureKey(item, asStill, tools);
    if (latest.current.sample.every(known)) return;
    let over = false;
    setMeasuring(true);
    const timer = setTimeout(async () => {
      const now = latest.current;
      for (const item of now.sample) {
        if (over) return;
        const { id } = item.file;
        if (now.video) {
          const key = measureKey(item, now.video, tools);
          if (curveKeys.current.get(id) === key) continue;
          const curve = await api.curve(id, item.edit, now.video).catch(() => null);
          if (over) return;
          if (!curve) continue;
          curveKeys.current.set(id, key);
          setCurves((old) => new Map(old).set(id, { item, curve }));
        } else if (now.still) {
          const key = measureKey(item, now.still, tools);
          if (measuredNow.current.get(id)?.key === key) continue;
          const { still: asked } = now;
          const value = await api.measure(id, item.edit, asked.kind === 'picture' ? { ...asked, totalBytes: undefined } : asked).catch(() => null);
          if (over) return;
          if (value !== null) setMeasured((old) => new Map(old).set(id, { key, item, value }));
        }
      }
      setMeasuring(false);
    }, settle);
    return () => { over = true; clearTimeout(timer); setMeasuring(false); };
  }, [keys, paused, tools, api]);

  // A typed size for pictures: only trying shows which quality gives it.
  const pictureFit = still?.kind === 'picture' && typed !== undefined && first && !isLossless(still.format)
    ? `${measureKey(first, { ...still, quality: 0 }, tools)}:${typed}:${items.length}` : '';
  useEffect(() => {
    if (!pictureFit || paused) return;
    let over = false;
    const timer = setTimeout(async () => {
      const { still: asked, first: item, items: all, typed: total } = latest.current;
      if (asked?.kind !== 'picture' || !item || total === undefined) return;
      const share = weightOf(item) / all.reduce((sum, entry) => sum + weightOf(entry), 0);
      const at = (quality: number) => api.measure(item.file.id, item.edit, { ...asked, quality, totalBytes: undefined } satisfies PictureChoices).catch(() => null);
      const smallest = await at(1);
      if (over || smallest === null) return;
      if (smallest > total * share) { setFit({ for: pictureFit, quality: 1, smallest: smallest / share }); return; }
      const best = await at(100);
      if (over || best === null) return;
      if (best <= total * share) {
        const key = measureKey(item, { ...asked, quality: 100, totalBytes: undefined }, tools);
        setMeasured(new Map([[item.file.id, { key, item, value: best }]]));
        setFit({ for: pictureFit, quality: 100, smallest: null, overBest: best < total * share });
        return;
      }
      let [low, high] = [1, 99];
      for (let step = 0; step < searchSteps && low < high; step++) {
        const middle = Math.ceil((low + high) / 2);
        const bytes = await at(middle);
        if (over || bytes === null) return;
        if (bytes <= total * share) low = middle;
        else high = middle - 1;
      }
      setFit({ for: pictureFit, quality: low, smallest: null });
    }, settle);
    return () => { over = true; clearTimeout(timer); };
  }, [pictureFit, paused, tools, api]);

  const result: Sizes = { videoRate: null, overBest: false, ...workOut(), measuring: measuring && typed === undefined };
  if (choices?.kind === 'video' && first) result.videoRate = pictureRate(first, choices, result.quality, curves);
  // Numbers of one set of files say nothing about the next, so they are only kept within a set.
  const set = `${choices?.kind}:${state.items.map((item) => item.file.id).join()}`;
  const last = useRef<{ set: string; sizes: Sizes } | null>(null);
  const old = last.current?.set === set ? last.current.sizes : null;
  const shown = old && wrong ? { ...old, measuring: false, quality: typed === undefined ? result.quality : old.quality, total: typed === undefined ? old.total : result.total }
    : old && result.total === null ? { ...result, total: old.total } : result;
  useEffect(() => { last.current = { set, sizes: shown }; });
  return shown;

  function workOut(): Omit<Sizes, 'videoRate' | 'measuring' | 'overBest'> & { overBest?: boolean } {
    if (!choices || !items.length) return { total: null, quality: choices && 'quality' in choices ? choices.quality : 1, smallest: null };
    const targets = exportTargets(state);
    const covered = items.filter((item) => targets.includes(item.file.id));
    const weigh = (some: readonly Item[]) => some.reduce((sum, item) => sum + weightOf(item), 0);
    // A typed size is for all open files. Export gives the ones it covers their part of it.
    const part = typed === undefined ? null : typed * weigh(covered) / weigh(items);
    if (choices.kind === 'video' || choices.kind === 'sound') {
      const open: Curves = new Map([...curves].filter(([id]) => items.some((item) => item.file.id === id)));
      const at = (quality: number) => playedTotal(items, choices, quality, open);
      const total = at(choices.quality);
      const shown = part ?? playedTotal(covered, choices, choices.quality, open);
      const wanted = typed ?? (choices.kind === 'video' && choices.videoRate !== undefined ? total ?? undefined : undefined);
      if (wanted === undefined) return { total: shown, quality: choices.quality, smallest: null };
      const free = choices.kind === 'video' ? { ...choices, videoRate: undefined } : choices;
      const sizeAt = (quality: number) => playedTotal(items, free, quality, open);
      if (sizeAt(1) === null) return { total: shown, quality: choices.quality, smallest: null };
      const { quality, reachable, smallest } = qualityForTotal(wanted, (value) => sizeAt(value)!);
      return { total: shown, quality, smallest: reachable || typed === undefined ? null : smallest, overBest: typed !== undefined && typed > sizeAt(100)! };
    }
    if (choices.kind === 'picture' || choices.kind === 'pdf') {
      const known = new Map([...measured].filter(([id]) => items.some((item) => item.file.id === id)).map(([id, { value }]) => [id, value]));
      const total = choices.kind === 'pdf' && choices.format !== 'pdf' ? null : spreadTotal(items, known, covered);
      const quality = choices.kind === 'picture' ? choices.quality : 1;
      if (typed === undefined) return { total, quality, smallest: null };
      return { total: part, quality: fit?.quality ?? quality, smallest: fit?.for === pictureFit ? fit.smallest : null, overBest: fit?.for === pictureFit && !!fit.overBest };
    }
    return { total: null, quality: 1, smallest: null };
  }
}
