import { useCallback, useEffect, useRef, useState } from "react";
import type { HubSnapshot } from "../../worker/lib/types";
import { api } from "./api";

const POLL_MS = 1500;

/**
 * Keeps the whole app's data fresh by asking the server for a snapshot every 1.5 seconds.
 *
 * Why polling and not WebSockets: the data changes every second or two, one small JSON request is cheap,
 * and polling has no connection state to manage or recover. It pauses while the tab is hidden.
 *
 * `now` is the server's clock, not the browser's, so countdowns ("next try in 4 s") are right even
 * when the visitor's computer clock is off.
 */
export function useSnapshot() {
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const clockOffset = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const next = await api.state();
      clockOffset.current = next.serverTime - Date.now();
      setSnapshot(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't reach the server");
    }
  }, []);

  useEffect(() => {
    refresh();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, POLL_MS);
    const tick = setInterval(() => setNow(Date.now() + clockOffset.current), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  return { snapshot, loadError, now, refresh };
}
