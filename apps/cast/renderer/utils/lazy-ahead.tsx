import { lazy, useState, type ComponentType } from 'react';

type Load<Props> = () => Promise<ComponentType<Props>>;

const waiting: Array<() => Promise<unknown>> = [];

/**
 * A part of the app that has its own file, and is fetched by `loadPartsAhead` before anyone asks for it. A lazy
 * component leaves its place empty for 300 ms the first time, however soon its file arrives, so once the file is here
 * the part is used directly. Only its code is loaded: nothing in it runs until it is shown.
 */
export function lazyAhead<Props extends object = object>(load: Load<Props>): ComponentType<Props> {
  let loaded: ComponentType<Props> | null = null;
  async function request() {
    loaded = await load();
    return { default: loaded };
  }
  const Lazy = lazy(request) as unknown as ComponentType<Props>;
  waiting.push(request);
  return function LazyAheadPart(props: Props) {
    // Chosen once: changing it later would mount the part again and lose what is in it.
    const [Part] = useState(() => loaded ?? Lazy);
    return <Part {...props} />;
  };
}

/** Fetches the parts one at a time while the app is idle. One that fails is fetched again when it is shown. */
export function loadPartsAhead(): () => void {
  let handle = 0;
  let stopped = false;
  function next() {
    if (stopped || waiting.length === 0) return;
    handle = requestIdleCallback(() => {
      void waiting.shift()?.().catch(() => undefined).then(next);
    });
  }
  // Not every host of the renderer has idle time to offer, and nothing depends on this.
  if (typeof requestIdleCallback === 'function') next();
  return () => {
    stopped = true;
    if (handle) cancelIdleCallback(handle);
  };
}
