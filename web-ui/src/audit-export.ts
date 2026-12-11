/** One disposable worker; no network, retained data or application effects. */
export function prepareAuditWorkbook(
  rows: string[][],
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const cancelled = () =>
      new DOMException("Audit export cancelled.", "AbortError");
    if (signal.aborted) return reject(cancelled());
    const worker = new Worker(
      new URL("./audit-export.worker.ts", import.meta.url),
      { type: "module" },
    );
    const stop = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      signal.removeEventListener("abort", abort);
      worker.terminate();
    };
    const abort = () => {
      stop();
      reject(cancelled());
    };
    worker.onmessage = (
      event: MessageEvent<{ buffer?: ArrayBuffer; message?: string }>,
    ) => {
      stop();
      if (event.data?.buffer instanceof ArrayBuffer) resolve(event.data.buffer);
      else
        reject(
          new Error(
            event.data?.message || "Unable to prepare the audit workbook.",
          ),
        );
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop();
      reject(new Error("Unable to prepare the audit workbook."));
    };
    worker.onmessageerror = () => {
      stop();
      reject(new Error("Unable to read the prepared audit workbook."));
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      worker.postMessage(rows);
    } catch (reason) {
      stop();
      reject(reason);
    }
  });
}
