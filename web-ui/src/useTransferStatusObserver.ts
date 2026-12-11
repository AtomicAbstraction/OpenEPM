import { useEffect, useRef, useState } from "react";

/** Follow visible pending work until it settles, fails, closes, or is stopped.
 * Effects, exact-result validation and view eligibility stay with the caller. */
export function useTransferStatusObserver({
  contextKey,
  enabled,
  paused,
  read,
  immediate = false,
  intervalMs = 2000,
}: {
  contextKey: string;
  enabled: boolean;
  paused: boolean;
  read: (signal: AbortSignal) => Promise<boolean>;
  immediate?: boolean;
  intervalMs?: number;
}) {
  const latest = useRef({ paused, read });
  const stopCurrent = useRef<(() => void) | null>(null);
  useEffect(() => {
    latest.current = { paused, read };
  }, [paused, read]);
  const [restart, setRestart] = useState(0);
  const [phase, setPhase] = useState<"watching" | "stopped">("watching");
  useEffect(() => {
    setPhase("watching");
    if (!enabled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let running = true;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (!running || inFlight || controller.signal.aborted || document.hidden)
        return;
      timer = setTimeout(() => void poll(), intervalMs);
    };
    const poll = async () => {
      timer = undefined;
      if (controller.signal.aborted || !running || document.hidden) return;
      if (latest.current.paused) {
        schedule();
        return;
      }
      inFlight = true;
      let pending = false;
      try {
        pending = await latest.current.read(controller.signal);
      } catch {
        // The workspace owns its specific read error. Never loop on a failure.
        pending = false;
      } finally {
        inFlight = false;
      }
      if (controller.signal.aborted) return;
      if (!pending) {
        running = false;
        setPhase("stopped");
      } else schedule();
    };
    const stop = () => {
      running = false;
      controller.abort();
      if (timer) clearTimeout(timer);
      setPhase("stopped");
    };
    stopCurrent.current = stop;
    document.addEventListener("visibilitychange", schedule);
    if (immediate) void poll();
    else schedule();
    return () => {
      if (stopCurrent.current === stop) stopCurrent.current = null;
      running = false;
      controller.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [contextKey, enabled, restart, immediate, intervalMs]);
  return {
    phase,
    stop: () => stopCurrent.current?.(),
    resume: () => setRestart((value) => value + 1),
  };
}
