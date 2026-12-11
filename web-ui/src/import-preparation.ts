import {
  isExportBundleFile,
  prepareCsvSource,
  readImportFile,
  type CsvChunkEncoding,
  type CsvCorrectionDraft,
  type PreparedSourceFile,
} from "./import-source";
import type {
  ImportPlan,
  ImportPreparationReply,
  ImportSourceRequest,
  ImportSourceResult,
} from "./import-source-work";
export { importSourceText } from "./import-source-work";

type ResultByKind = {
  [K in ImportSourceResult["kind"]]: Extract<
    ImportSourceResult,
    { kind: K }
  >["value"];
};

/** One worker per computation; no retained state, queue, network or effects. */
function runImportWork<K extends ImportSourceRequest["kind"]>(
  request: Extract<ImportSourceRequest, { kind: K }>,
  signal: AbortSignal,
): Promise<ResultByKind[K]> {
  return new Promise((resolve, reject) => {
    const cancelled = () =>
      new DOMException("Input preparation was superseded.", "AbortError");
    if (signal.aborted) return reject(cancelled());
    const worker = new Worker(
      new URL("./import-bundle.worker.ts", import.meta.url),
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
    worker.onmessage = (event: MessageEvent<ImportPreparationReply>) => {
      stop();
      const reply = event.data;
      if (
        reply?.ok === true &&
        reply.result?.kind === request.kind &&
        reply.result.value !== undefined &&
        reply.result.value !== null
      ) {
        resolve(reply.result.value as ResultByKind[K]);
      } else if (reply?.ok === false && typeof reply.message === "string") {
        reject(new Error(reply.message));
      } else
        reject(new Error("The export bundle preparation result is invalid."));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop();
      reject(
        new Error(
          "Unable to prepare the export bundle. Choose the file again.",
        ),
      );
    };
    worker.onmessageerror = () => {
      stop();
      reject(
        new Error(
          "Unable to read the prepared export bundle. Choose the file again.",
        ),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      worker.postMessage(request);
    } catch (reason) {
      stop();
      reject(reason);
    }
  });
}
export function prepareImportFile(
  file: File,
  signal: AbortSignal,
): Promise<PreparedSourceFile> {
  return isExportBundleFile(file)
    ? runImportWork({ kind: "file", file }, signal)
    : readImportFile(file, () => !signal.aborted);
}
export function prepareImportPlan(
  source: string | Blob,
  acknowledgedChunkRows: number[] = [],
  encoding: CsvChunkEncoding,
  signal: AbortSignal,
): Promise<ImportPlan> {
  return typeof source === "string"
    ? prepareCsvSource(
        source,
        acknowledgedChunkRows,
        encoding,
        () => !signal.aborted,
        true,
      )
    : runImportWork(
        { kind: "plan", source, acknowledgedChunkRows, encoding },
        signal,
      );
}
export function correctImportSource(
  source: string | Blob,
  nextChunk: number,
  correction: CsvCorrectionDraft,
  acknowledgedChunkRows: number[] | undefined,
  encoding: CsvChunkEncoding,
  maxBytes: number,
  signal: AbortSignal,
) {
  return runImportWork(
    {
      kind: "correct",
      source,
      nextChunk,
      correction,
      acknowledgedChunkRows,
      encoding,
      maxBytes,
    },
    signal,
  );
}

export function prepareImportSourceEditor(
  source: string | Blob,
  signal: AbortSignal,
) {
  return runImportWork({ kind: "layout", source }, signal);
}
