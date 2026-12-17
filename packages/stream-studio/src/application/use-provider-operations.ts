import { useCallback, useRef, useState } from 'react';

/**
 * Tracks in-flight provider (YouTube/Zoom) operations. `count` drives renders;
 * `hasOperations` reads the live set so async handlers never see a stale count.
 */
export function useProviderOperations() {
  const operations = useRef(new Set<symbol>());
  const [count, setCount] = useState(0);
  const begin = useCallback(() => {
    const operation = Symbol();
    operations.current.add(operation);
    setCount(operations.current.size);
    return () => {
      if (operations.current.delete(operation)) setCount(operations.current.size);
    };
  }, []);
  const hasOperations = useCallback(() => operations.current.size > 0, []);
  return { count, begin, hasOperations };
}
