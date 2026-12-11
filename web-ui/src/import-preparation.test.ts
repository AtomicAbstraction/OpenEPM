import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareImportFile } from "./import-preparation";
import type { PreparedSourceFile } from "./import-source";

class WorkerStub {
  static instances: WorkerStub[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor(
    readonly url: URL,
    readonly options: WorkerOptions,
  ) {
    WorkerStub.instances.push(this);
  }
}

beforeEach(() => {
  WorkerStub.instances = [];
  vi.stubGlobal("Worker", WorkerStub);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const source =
  "axis.Account,literalType,value,sourceRef\nRevenue,AmountLiteral,17.12500001,source";
const file = () =>
  new File(["{}"], "export.json", { type: "application/json" });
const prepared: PreparedSourceFile = {
  text: new Blob([source]),
  bytes: source.length,
  digest: "d".repeat(64),
  name: "export.json",
  summary: { dimensions: ["Account"], types: [["AmountLiteral", 1]] },
  sourceBundle: {
    artifactId: "a".repeat(32),
    bundleDigest: "b".repeat(64),
    manifestDigest: "c".repeat(64),
    payloadDigest: "e".repeat(64),
    chunkCount: 1,
  },
};

it("prepares ordinary CSV with the cooperative parser without creating a worker", async () => {
  const result = await prepareImportFile(
    new File([source], "planning.csv", { type: "text/csv" }),
    new AbortController().signal,
  );
  expect(result.text).toBe(source);
  expect(result.summary).toEqual(prepared.summary);
  expect(result.sourceBundle).toBeUndefined();
  expect(WorkerStub.instances).toHaveLength(0);
});

it("sends the immutable file to a module worker and retires it after the complete result", async () => {
  const controller = new AbortController();
  const input = file();
  const pending = prepareImportFile(input, controller.signal);
  const worker = WorkerStub.instances[0];
  expect(worker.url.pathname).toContain("import-bundle.worker.ts");
  expect(worker.options.type).toBe("module");
  expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith({
    kind: "file",
    file: input,
  });
  worker.onmessage?.(
    new MessageEvent("message", {
      data: { ok: true, result: { kind: "file", value: prepared } },
    }),
  );
  await expect(pending).resolves.toEqual(prepared);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(worker.onmessage).toBeNull();
  controller.abort();
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it("terminates superseded preparation and detaches its completion handlers", async () => {
  const controller = new AbortController();
  const pending = prepareImportFile(file(), controller.signal);
  const worker = WorkerStub.instances[0];
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
  expect(worker.onmessage).toBeNull();
  expect(worker.onerror).toBeNull();
  expect(worker.onmessageerror).toBeNull();
  const replacement = prepareImportFile(file(), new AbortController().signal);
  const next = WorkerStub.instances[1];
  next.onmessage?.(
    new MessageEvent("message", {
      data: { ok: true, result: { kind: "file", value: prepared } },
    }),
  );
  await expect(replacement).resolves.toEqual(prepared);
});

it("does not create a worker for an already cancelled selection", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    prepareImportFile(file(), controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(WorkerStub.instances).toHaveLength(0);
});

it.each(["load", "message", "malformed", "verification"])(
  "releases the worker and reports %s failure",
  async (kind) => {
    const pending = prepareImportFile(file(), new AbortController().signal);
    const worker = WorkerStub.instances[0];
    if (kind === "load")
      worker.onerror?.(new ErrorEvent("error", { cancelable: true }));
    else if (kind === "message")
      worker.onmessageerror?.(new MessageEvent("messageerror"));
    else
      worker.onmessage?.(
        new MessageEvent("message", {
          data:
            kind === "verification"
              ? {
                  ok: false,
                  message: "Export bundle payload digest does not match.",
                }
              : { ok: true, value: null },
        }),
      );
    await expect(pending).rejects.toThrow(
      kind === "verification" ? "payload digest" : /bundle/i,
    );
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.onmessage).toBeNull();
  },
);
