import { useCallback, useEffect, useState } from "react";

const MAX_FRAMES = 12;

// Moves focus to the element matching `selector` once it is in the DOM. A
// removal or undo changes the list in the same commit, and a closing dialog or
// toast may return focus to a control that no longer exists, so the request is
// applied after the commit and retried for a few frames until the target
// exists and holds focus.
export function useFocusRequest() {
  const [request, setRequest] = useState<{ selector: string } | null>(null);
  useEffect(() => {
    if (!request) return;
    let frames = 0;
    let frame = 0;
    const attempt = () => {
      const target = document.querySelector<HTMLElement>(request.selector);
      if (target) {
        target.focus();
        if (document.activeElement === target || frames >= MAX_FRAMES) return;
      }
      if (++frames <= MAX_FRAMES) frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [request]);
  return useCallback((selector: string) => setRequest({ selector }), []);
}
