import { createAuditWorkbook } from "./audit-workbook";

const scope = globalThis as typeof globalThis & {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};
scope.onmessage = (event: MessageEvent<string[][]>) => {
  try {
    const buffer = createAuditWorkbook(event.data);
    scope.postMessage({ buffer }, [buffer]);
  } catch (reason) {
    scope.postMessage({
      message:
        reason instanceof Error
          ? reason.message
          : "Unable to prepare the audit workbook.",
    });
  }
};
