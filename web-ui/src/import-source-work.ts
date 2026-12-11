import {
  composeCsvCorrection,
  sha256,
  prepareCsvSource,
  readImportFile,
  type CsvChunkEncoding,
  type CsvSourceSummary,
  type CsvCorrectionLayout,
  type CsvCorrectionDraft,
  type PreparedSourceFile,
} from "./import-source";

export type ImportPlan = {
  chunks: (string | Blob)[];
  rowCounts: number[];
  summary: CsvSourceSummary;
  correctionLayout?: CsvCorrectionLayout;
};
export type ImportSourceRequest =
  | { kind: "file"; file: File }
  | { kind: "layout"; source: string | Blob }
  | {
      kind: "plan";
      source: string | Blob;
      acknowledgedChunkRows: number[];
      encoding: CsvChunkEncoding;
    }
  | {
      kind: "correct";
      source: string | Blob;
      nextChunk: number;
      correction: CsvCorrectionDraft;
      maxBytes: number;
      acknowledgedChunkRows?: number[];
      encoding: CsvChunkEncoding;
    };
export type ImportSourceResult =
  | { kind: "file"; value: PreparedSourceFile }
  | { kind: "layout"; value: { source: Blob; layout: CsvCorrectionLayout } }
  | { kind: "plan"; value: ImportPlan }
  | {
      kind: "correct";
      value: {
        text: string | Blob;
        bytes: number;
        digest: string;
        summary: CsvSourceSummary;
        acknowledgedChunkRows: number[];
      };
    };
export type ImportPreparationReply =
  | { ok: true; result: ImportSourceResult }
  | { ok: false; message: string };

function sourceBlob(text: string): Blob {
  // Blob converts unpaired UTF-16 surrogates to U+FFFD. Never let a JSON
  // escape silently change a financial text value during that conversion.
  if (
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      text,
    )
  )
    throw new Error("The export bundle contains invalid Unicode text.");
  return new Blob([text], { type: "text/csv;charset=utf-8" });
}
export async function importSourceText(source: string | Blob): Promise<string> {
  return typeof source === "string" ? source : source.text();
}

/** Pure computation used by the worker; no requests, effects or retained state. */
export async function executeImportSourceWork(
  request: ImportSourceRequest,
): Promise<ImportSourceResult> {
  switch (request.kind) {
    case "file": {
      const value = await readImportFile(request.file);
      return {
        kind: "file",
        value: { ...value, text: sourceBlob(value.text) },
      };
    }
    case "layout":
    case "plan": {
      const plan = await prepareCsvSource(
        await importSourceText(request.source),
        request.kind === "plan" ? request.acknowledgedChunkRows : [],
        request.kind === "plan" ? request.encoding : "json",
        () => true,
        true,
      );
      if (request.kind === "layout") {
        if (!plan.correctionLayout)
          throw new Error("The source rows could not be prepared for editing.");
        return {
          kind: "layout",
          value: {
            source:
              typeof request.source === "string"
                ? sourceBlob(request.source)
                : request.source,
            layout: plan.correctionLayout,
          },
        };
      }
      return {
        kind: "plan",
        value: { ...plan, chunks: plan.chunks.map(sourceBlob) },
      };
    }
    case "correct": {
      let correction = request.correction;
      if (
        correction.replacement !== undefined &&
        typeof correction.replacement !== "string"
      ) {
        if (correction.replacement.size > request.maxBytes)
          throw new Error(
            "The replacement CSV exceeds this source's size limit.",
          );
        let replacement: string;
        try {
          replacement = new TextDecoder("utf-8", { fatal: true }).decode(
            await correction.replacement.arrayBuffer(),
          );
        } catch (reason) {
          if (!(reason instanceof TypeError)) throw reason;
          throw new Error(
            "This replacement contains invalid UTF-8 text. Save it as CSV UTF-8 and choose it again.",
          );
        }
        correction = { ...correction, replacement };
      }
      const original = await importSourceText(request.source);
      const corrected = composeCsvCorrection(
        original,
        request.nextChunk,
        correction,
        request.acknowledgedChunkRows,
        request.encoding,
        request.maxBytes,
      );
      const text = sourceBlob(corrected.text);
      return {
        kind: "correct",
        value: {
          text,
          bytes: text.size,
          digest: await sha256(corrected.text),
          summary: corrected.summary,
          acknowledgedChunkRows: corrected.acknowledgedChunkRows,
        },
      };
    }
  }
}
