import {
  executeImportSourceWork,
  type ImportSourceRequest,
  type ImportPreparationReply,
} from "./import-source-work";

const scope = globalThis as typeof globalThis & {
  postMessage: (reply: ImportPreparationReply) => void;
};
scope.onmessage = async (event: MessageEvent<ImportSourceRequest>) => {
  try {
    scope.postMessage({
      ok: true,
      result: await executeImportSourceWork(event.data),
    });
  } catch (reason) {
    scope.postMessage({
      ok: false,
      message:
        reason instanceof Error
          ? reason.message
          : "Unable to prepare the export bundle.",
    });
  }
};
