import { useEffect, useState } from "react";

/** One current-authority detail read for a parameter field. The caller supplies
 * a complete context/ID key and a stable read callback. This holds no bindings,
 * shared cache, execution permission or selection defaults. */
export function useParameterDetail<T>(
  key: string | null,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    key: string;
    detail: T | null;
    error: unknown;
    reading: boolean;
  } | null>(null);
  useEffect(() => {
    if (key === null) {
      setSnapshot(null);
      return;
    }
    const controller = new AbortController();
    setSnapshot((current) => ({
      key,
      detail: current?.key === key ? current.detail : null,
      error: current?.key === key ? current.error : null,
      reading: true,
    }));
    // Settle manual ID edits before reading; abort both scheduled and live work.
    const timer = window.setTimeout(() => {
      void read(controller.signal)
        .then((detail) => {
          if (!controller.signal.aborted)
            setSnapshot({ key, detail, error: null, reading: false });
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted)
            setSnapshot({ key, detail: null, error, reading: false });
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, read, attempt]);
  const current = snapshot?.key === key ? snapshot : null;
  const reading = key !== null && (current?.reading ?? true);
  return {
    detail: current?.detail ?? null,
    error: current?.error ?? null,
    reading,
    retry() {
      if (key !== null && !reading) setAttempt((value) => value + 1);
    },
  };
}
