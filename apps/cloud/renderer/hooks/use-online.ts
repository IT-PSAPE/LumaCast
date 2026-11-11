import { useEffect, useState } from "react";

/** Tracks the browser's connectivity; `onRegained` fires when it comes back. */
export function useOnline(onRegained?: () => void): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const goOnline = () => {
      setOnline(true);
      onRegained?.();
    };
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [onRegained]);
  return online;
}
