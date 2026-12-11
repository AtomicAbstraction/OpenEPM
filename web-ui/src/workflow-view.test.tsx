import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkflowView, workflowViewPresentation } from "./workflow-view";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "ws",
  applicationId: "forecast",
  name: "Forecast",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  accessContext: "alice-current",
  applicationAccess: {
    role: "Reader",
    workspaceAdministrator: false,
    subjectId: "alice",
  },
  enabledCapabilities: [],
  functions: { "grid.definition.read": {} },
  revisions: { metadata: 1, policy: 1, data: 1, security: 1, commit: 1 },
};
const destination = {
  kind: "CubeView",
  viewId: "input-17",
  digest: "a".repeat(64),
};
const saved = {
  gridId: destination.viewId,
  canonicalDigest: destination.digest,
  name: "Workforce forecast",
};
afterEach(() => vi.unstubAllGlobals());

it("reads only the selected exact view and does not repeat a label read for data-only changes", async () => {
  const fetcher = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ result: saved }),
  );
  vi.stubGlobal("fetch", fetcher);
  const hook = renderHook(
    ({ current }) => useWorkflowView(app, current, destination),
    { initialProps: { current: catalog } },
  );
  await waitFor(() => expect(hook.result.current?.name).toBe(saved.name));
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    workspaceId: "ws",
    applicationId: "forecast",
    program: {
      languageVersion: 2,
      function: "grid.definition.read",
      arguments: { gridId: "input-17" },
    },
  });
  hook.rerender({
    current: {
      ...catalog,
      revisions: { ...catalog.revisions, data: 2, commit: 2 },
    },
  });
  expect(hook.result.current?.name).toBe(saved.name);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
  ["different view", { ...saved, gridId: "other" }],
  ["changed definition", { ...saved, canonicalDigest: "b".repeat(64) }],
  ["empty name", { ...saved, name: " " }],
  ["invalid payload", null],
])(
  "does not label the pinned destination from a %s",
  async (_reason, value) => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    const hook = renderHook(() => useWorkflowView(app, catalog, destination));
    await act(async () => finish(Response.json({ result: value })));
    expect(hook.result.current).toBeNull();
  },
);

it("clears a name immediately on authority or application changes and ignores obsolete replies", async () => {
  const pending: {
    finish: (response: Response) => void;
    signal: AbortSignal;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_input, init) =>
        new Promise<Response>((finish) => {
          pending.push({ finish, signal: init.signal });
        }),
    ),
  );
  const hook = renderHook(
    ({ currentApp, currentCatalog }) =>
      useWorkflowView(currentApp, currentCatalog, destination),
    { initialProps: { currentApp: app, currentCatalog: catalog } },
  );
  await act(async () => pending[0].finish(Response.json({ result: saved })));
  expect(hook.result.current?.name).toBe(saved.name);
  const nextCatalog = {
    ...catalog,
    accessContext: "alice-new",
    revisions: { ...catalog.revisions, security: 2 },
  };
  hook.rerender({ currentApp: app, currentCatalog: nextCatalog });
  expect(hook.result.current).toBeNull();
  hook.rerender({
    currentApp: { ...app, applicationId: "other" },
    currentCatalog: nextCatalog,
  });
  expect(pending[1].signal.aborted).toBe(true);
  await act(async () =>
    pending[1].finish(
      Response.json({ result: { ...saved, name: "Old context name" } }),
    ),
  );
  expect(hook.result.current).toBeNull();
  await act(async () =>
    pending[2].finish(
      Response.json({ result: { ...saved, name: "Other application view" } }),
    ),
  );
  expect(hook.result.current?.name).toBe("Other application view");
  hook.rerender({
    currentApp: app,
    currentCatalog: { ...catalog, functions: {} },
  });
  expect(hook.result.current).toBeNull();
  expect(pending).toHaveLength(3);
});

it("keeps the ID fallback after a failed read and never reads malformed or unsupported destinations", async () => {
  const fetcher = vi.fn(async () => {
    throw new TypeError("Connection interrupted");
  });
  vi.stubGlobal("fetch", fetcher);
  const hook = renderHook(
    ({ target }) => useWorkflowView(app, catalog, target),
    { initialProps: { target: destination } },
  );
  await act(async () => {});
  expect(hook.result.current).toBeNull();
  hook.rerender({ target: { ...destination, digest: "invalid" } });
  hook.rerender({ target: { ...destination, kind: "Function" } });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
  [
    { kind: "raw", resultKey: null },
    { kind: "raw", resultKey: null },
  ],
  [
    { kind: "calculated", resultKey: "forecast" },
    { kind: "calculated", resultKey: "forecast" },
  ],
  [
    { kind: "combined", resultKey: "forecast" },
    { kind: "combined", resultKey: "forecast" },
  ],
  [{ kind: "raw", resultKey: "unexpected" }, null],
  [{ kind: "calculated", resultKey: null }, null],
  [{ kind: "combined", resultKey: " " }, null],
  [{ kind: "unknown", resultKey: null }, null],
  [null, null],
])(
  "recognizes source policy inputs without inventing a source for %j",
  (dataSource, expected) => {
    expect(
      workflowViewPresentation(
        { ...saved, definition: { dataSource } },
        destination.viewId,
        destination.digest,
      ),
    ).toEqual({
      ...saved,
      source: expected,
    });
  },
);
