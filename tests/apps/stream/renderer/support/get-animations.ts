// jsdom has no Element.getAnimations(); Base UI's ScrollArea calls it from a
// deferred timer after scrolling, which would otherwise surface as an unhandled
// error after the test body finished. Import for its side effect from any test
// that renders a ScrollArea. (Belongs in vitest.setup.ts; see requests.md.)
if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
  Object.defineProperty(Element.prototype, 'getAnimations', { configurable: true, writable: true, value: () => [] });
}
