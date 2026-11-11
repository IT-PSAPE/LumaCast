import '@testing-library/jest-dom/vitest';

// jsdom does not implement matchMedia, but renderer modules read the system
// colour preference during module initialization. Keep the shared test
// environment browser-shaped so tests that import those modules do not need
// an order-dependent, per-file polyfill.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

// jsdom has no PointerEvent, so `fireEvent.pointerEnter(el, { pointerType })`
// would fall back to a plain Event and drop pointerType. Libraries such as
// Base UI gate hover behaviour on pointerType === 'mouse'.
if (typeof window !== 'undefined' && typeof window.PointerEvent !== 'function') {
  class PointerEventPolyfill extends MouseEvent {
    readonly pointerId: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? '';
      this.isPrimary = init.isPrimary ?? false;
    }
  }
  Object.defineProperty(window, 'PointerEvent', {
    configurable: true,
    writable: true,
    value: PointerEventPolyfill,
  });
}

// jsdom does not implement Element.prototype.getAnimations. Base UI's
// ScrollArea and dialogs call it from deferred timers to wait for exit
// animations, which otherwise surfaces as an intermittent unhandled error
// ("viewport.getAnimations is not a function"). No animations run in jsdom.
if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    writable: true,
    value: () => [],
  });
}

// jsdom's getComputedStyle is the dominant cost of Testing Library role
// queries: `getByRole(..., { name })` runs the accessible-name algorithm on
// every candidate, which reads each visited node's style plus its
// ::before/::after styles, and `isInaccessible` walks ancestors; Base UI reads
// it while measuring. A modest render burns most of its time there (profiled:
// ~60% of a soundboard App test file).
//
// With no author stylesheet loaded (tests never inject CSS) an element's
// computed style depends only on its own attributes and on its ancestors
// (inheritance), so a result stays valid until the element or an ancestor has
// an attribute change or is (re)inserted. Results are memoised per element and
// pseudo-element and validated against a per-node "touched" counter fed by a
// MutationObserver drained synchronously (`takeRecords`), so a style change
// made in the same tick is never served stale. If a stylesheet appears the
// cache is bypassed entirely. Set NO_GCS_CACHE=1 to disable it when debugging.
if (!process.env.NO_GCS_CACHE && typeof window !== 'undefined' && typeof MutationObserver === 'function' && typeof window.getComputedStyle === 'function') {
  const original = window.getComputedStyle.bind(window);
  const observer = new MutationObserver(() => undefined);
  observer.observe(document, { subtree: true, attributes: true, childList: true });
  let clock = 0;
  const touched = new WeakMap<Node, number>();
  const cache = new WeakMap<Element, Map<string, { style: CSSStyleDeclaration; at: number }>>();
  const drain = () => {
    const records = observer.takeRecords();
    if (records.length === 0) return;
    clock += 1;
    for (const record of records) {
      if (record.type === 'attributes') touched.set(record.target, clock);
      else for (const node of Array.from(record.addedNodes)) touched.set(node, clock);
    }
  };
  const isFresh = (element: Element, at: number): boolean => {
    for (let node: Node | null = element; node; node = node.parentNode) {
      if ((touched.get(node) ?? 0) > at) return false;
    }
    return true;
  };
  const memoised = (element: Element, pseudoElement?: string | null): CSSStyleDeclaration => {
    if (!(element instanceof Element) || document.styleSheets.length > 0) return original(element, pseudoElement ?? undefined);
    drain();
    const key = pseudoElement ?? '';
    let perElement = cache.get(element);
    if (!perElement) {
      perElement = new Map();
      cache.set(element, perElement);
    }
    const hit = perElement.get(key);
    if (hit && isFresh(element, hit.at)) return hit.style;
    const style = original(element, pseudoElement ?? undefined);
    perElement.set(key, { style, at: clock });
    return style;
  };
  window.getComputedStyle = memoised;
  // Testing Library and Base UI resolve it through `ownerDocument.defaultView`,
  // which is the underlying jsdom window rather than the test global.
  if (document.defaultView && document.defaultView !== window) document.defaultView.getComputedStyle = memoised;
}
