import { afterEach, expect, it, vi } from "vitest";
import { prepareAuditWorkbook } from "./audit-export";

afterEach(() => vi.unstubAllGlobals());
it("retires cancelled workbook preparation and ignores a late result", async () => {
  let worker!: {
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    onmessageerror: (() => void) | null;
    postMessage: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
  };
  vi.stubGlobal(
    "Worker",
    class {
      onmessage = null;
      onerror = null;
      onmessageerror = null;
      postMessage = vi.fn();
      terminate = vi.fn();
      constructor() {
        worker = this;
      }
    },
  );
  const controller = new AbortController();
  const pending = prepareAuditWorkbook(
    [["", "", "", "", ""]],
    controller.signal,
  );
  const late = worker.onmessage;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.onmessage).toBeNull();
  late?.(new MessageEvent("message", { data: { buffer: new ArrayBuffer(8) } }));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
});
