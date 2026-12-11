import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LayoutActivation } from "./LayoutActivation";
import {
  activationRead,
  activationRequest,
  layoutReplacementRead,
} from "./layout-activation-contract";
import type { ApplicationCatalog } from "./types";
import { operationAdmissionResponse } from "./test-setup";

const requestId = "1".repeat(32),
  generationId = "2".repeat(32);
const scope = { workspaceId: "fixture", applicationId: "first" };
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    issuer: "fixture",
    subjectId: "owner",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  revisions: { metadata: 1, data: 1, security: 1, policy: 1, commit: 1 },
  functions: {
    [layoutReplacementRead]: {},
    [activationRequest]: {},
    [activationRead]: {},
  },
};
const target = { kind: "replacement" as const, id: requestId, generationId };
const pins = {
  metadataRevision: 1,
  dataRevision: 1,
  policyRevision: 1,
  schemaEpoch: 1,
  sourceCommitRevision: 1,
};
const progress = (status = "Staging") => ({
  requestId,
  targetGenerationId: generationId,
  planDigest: "3".repeat(64),
  previewDigest: "4".repeat(64),
  expectedCoordinateCount: 20,
  stagedCoordinateCount: status === "Validated" ? 20 : 5,
  stateVersion: 1,
  status,
  automaticProgressionSupported: true,
  errorCode: null,
  materialization: null,
  activationId: null,
  pins,
  dependencyDecisions: [],
  certificate:
    status === "Validated"
      ? { activationEligible: true, validationDigest: "5".repeat(64), pins }
      : null,
});
const response = (result: unknown) =>
  new Response(JSON.stringify({ result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps cancellation recovery visible while the cancellation outcome is unknown", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  const cancel = "metadata.layout.populated.replace.cancel";
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/operation-admission")
      return operationAdmissionResponse("a");
    const body = JSON.parse(String(init?.body));
    if (body.program.function === cancel) return response({});
    return response(progress("Validated"));
  });
  vi.stubGlobal("fetch", fetch);
  const { unmount } = render(
    <LayoutActivation
      scope={scope}
      catalog={{
        ...catalog,
        functions: { ...catalog.functions, [cancel]: {} },
      }}
      target={target}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(
    screen.getByRole("button", { name: "Cancel private replacement" }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(
    screen.getByRole("button", { name: "Check cancellation status" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Request activation" }),
  ).not.toBeInTheDocument();
  const before = fetch.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(fetch.mock.calls.length).toBe(before);
  unmount();
});

it("loads once on entry, retains progress while updating and stops when activation becomes available", async () => {
  vi.useFakeTimers();
  let finish!: (value: Response) => void;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response(progress()))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
  vi.stubGlobal("fetch", fetch);
  const { unmount } = render(
    <LayoutActivation scope={scope} catalog={catalog} target={target} />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(
    screen.getByRole("heading", { name: "Preparing coordinates" }),
  ).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText("5 of 20 coordinates prepared")).toBeVisible();
  expect(
    screen.getByText("Updates automatically", { exact: true }),
  ).toBeVisible();
  expect(screen.queryByText("Updating status…", { exact: true })).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Preparing coordinates" }),
  ).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(fetch).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => {
    finish(response(progress("Validated")));
  });
  expect(
    screen.getByRole("button", { name: "Request activation" }),
  ).toBeEnabled();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.every(([url]) => url === "/api/read")).toBe(true);
  unmount();
});

it("withdraws old readiness on an authority change and ignores its late response", async () => {
  vi.useFakeTimers();
  let finish!: (value: Response) => void, oldSignal!: AbortSignal;
  const fetch = vi
    .fn()
    .mockImplementationOnce((_url, init) => {
      oldSignal = init.signal;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    })
    .mockResolvedValueOnce(response(progress("Validated")))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "APPLICATION_ACCESS_DENIED" }), {
        status: 403,
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const { rerender, unmount } = render(
    <LayoutActivation scope={scope} catalog={catalog} target={target} />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  rerender(
    <LayoutActivation
      scope={{ ...scope, applicationId: "second" }}
      catalog={catalog}
      target={target}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(oldSignal.aborted).toBe(true);
  expect(
    screen.getByRole("button", { name: "Request activation" }),
  ).toBeEnabled();
  await act(async () => {
    finish(response(progress("Failed")));
  });
  expect(
    screen.getByRole("heading", { name: "Ready to activate" }),
  ).toBeVisible();
  rerender(
    <LayoutActivation
      scope={{ ...scope, applicationId: "second" }}
      catalog={{ ...catalog, accessContext: "changed" }}
      target={target}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Request activation" }),
  ).not.toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("button", { name: "Retry status" })).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(fetch).toHaveBeenCalledTimes(3);
  unmount();
});

it("rejects a different plan and permits a deliberate read retry without an effect", async () => {
  vi.useFakeTimers();
  const row = progress("Validated");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(response({ ...row, planDigest: "6".repeat(64) }))
    .mockResolvedValueOnce(response(row));
  vi.stubGlobal("fetch", fetch);
  const { unmount } = render(
    <LayoutActivation
      scope={scope}
      catalog={catalog}
      target={target}
      replacementExpectation={{
        planDigest: row.planDigest,
        previewDigest: row.previewDigest,
        coordinateCount: 20,
      }}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(
    screen.queryByRole("button", { name: "Request activation" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "did not confirm the status",
  );
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry status" }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(
    screen.getByRole("button", { name: "Request activation" }),
  ).toBeEnabled();
  expect(fetch.mock.calls.every(([url]) => url === "/api/read")).toBe(true);
  unmount();
});

it("starts the dependency review on its first page for a different application", async () => {
  vi.useFakeTimers();
  const row = {
    ...progress("Validated"),
    dependencyDecisions: Array.from({ length: 28 }, (_, i) => ({
      kind: "rule",
      id: `rule-${i}`,
      decision: "Rebuild",
    })),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(row)),
  );
  const { rerender, unmount } = render(
    <LayoutActivation scope={scope} catalog={catalog} target={target} />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  screen.getByText("28 dependency decisions").closest("details")!.open = true;
  fireEvent.click(screen.getByRole("button", { name: "Next decisions" }));
  expect(screen.getByText("rule rule-25 · Rebuild")).toBeVisible();
  rerender(
    <LayoutActivation
      scope={{ ...scope, applicationId: "second" }}
      catalog={catalog}
      target={target}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  screen.getByText("28 dependency decisions").closest("details")!.open = true;
  expect(screen.getByText("rule rule-0 · Rebuild")).toBeVisible();
  expect(screen.queryByText("rule rule-25 · Rebuild")).not.toBeInTheDocument();
  unmount();
});

it.each(["replacement", "activation"] as const)(
  "follows a long %s through actual completion without a manual read or another effect",
  async (kind) => {
    vi.useFakeTimers();
    const activationId = "a".repeat(32);
    let completed = false;
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      response(
        kind === "replacement"
          ? progress(completed ? "Validated" : "Accepted")
          : {
              activationId,
              requestId,
              targetGenerationId: generationId,
              status: completed ? "Activated" : "Requested",
              stateVersion: completed ? 1 : 0,
              targetSchemaEpoch: 2,
              sourceProjectionGeneration: 1,
              targetProjectionGeneration: 2,
              certificate: {
                activationEligible: true,
                validationDigest: "5".repeat(64),
                pins,
              },
              dependencyDecisions: [],
              errorCode: null,
              receipt: completed
                ? {
                    activationId,
                    requestId,
                    schemaEpoch: 2,
                    projectionGeneration: 2,
                    committedRevision: 2,
                    historyPreserved: true,
                  }
                : null,
            },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const { unmount } = render(
      <LayoutActivation
        scope={scope}
        catalog={catalog}
        target={
          kind === "replacement"
            ? target
            : { kind: "activation", id: activationId }
        }
      />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    const origin = screen.getByRole("button", { name: "Refresh status" });
    origin.focus();
    for (let i = 0; i < 75; i += 1)
      await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(fetch).toHaveBeenCalledTimes(76);
    expect(
      screen.getByText("Updates automatically", { exact: true }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", {
        name:
          kind === "replacement"
            ? "Waiting to build replacement"
            : "Activating model",
      }),
    ).toBeVisible();
    expect(origin).toHaveFocus();
    completed = true;
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(
      screen.getByRole("heading", {
        name: kind === "replacement" ? "Ready to activate" : "Model updated",
      }),
    ).toBeVisible();
    expect(origin).toHaveFocus();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(fetch).toHaveBeenCalledTimes(77);
    expect(
      fetch.mock.calls.every(
        ([url, init]) =>
          url === "/api/read" &&
          JSON.parse(String(init?.body)).program.function ===
            (kind === "replacement" ? layoutReplacementRead : activationRead),
      ),
    ).toBe(true);
    unmount();
  },
);

const publishedActivation = (status = "Activated") => ({
  activationId: "a".repeat(32),
  requestId,
  targetGenerationId: generationId,
  status,
  stateVersion: 1,
  targetSchemaEpoch: 2,
  sourceProjectionGeneration: 1,
  targetProjectionGeneration: 2,
  certificate: {
    activationEligible: true,
    validationDigest: "5".repeat(64),
    pins,
  },
  dependencyDecisions: [],
  errorCode: null,
  receipt:
    status === "Activated"
      ? {
          activationId: "a".repeat(32),
          requestId,
          schemaEpoch: 2,
          projectionGeneration: 2,
          committedRevision: 2,
          historyPreserved: true,
          addedDimensionId: "Department",
        }
      : null,
});

it("refreshes the model once after a validated activation, including repeated reads and catalogue changes", async () => {
  vi.useFakeTimers();
  let completed = false;
  const fetch = vi.fn(async () =>
    response(publishedActivation(completed ? "Activated" : "Requested")),
  );
  vi.stubGlobal("fetch", fetch);
  const changed = vi.fn();
  const props = {
    scope,
    catalog,
    target: { kind: "activation" as const, id: "a".repeat(32) },
    onActivated: changed,
  };
  const { rerender, unmount } = render(<LayoutActivation {...props} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(changed).not.toHaveBeenCalled();
  completed = true;
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Model updated" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  rerender(
    <LayoutActivation
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, metadata: 2 } }}
      onActivated={() => changed()}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Model updated" })).toBeVisible();
  unmount();
});

it.each(["Failed", "Cancelled"])(
  "does not refresh the model for %s activation",
  async (status) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(publishedActivation(status))),
    );
    const changed = vi.fn();
    const { unmount } = render(
      <LayoutActivation
        scope={scope}
        catalog={catalog}
        target={{ kind: "activation", id: "a".repeat(32) }}
        onActivated={changed}
      />,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(changed).not.toHaveBeenCalled();
    unmount();
  },
);

it("does not refresh a new scope from a late activation result", async () => {
  vi.useFakeTimers();
  let finish!: (value: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(response(publishedActivation("Requested"))),
  );
  const changed = vi.fn();
  const props = {
    scope,
    catalog,
    target: { kind: "activation" as const, id: "a".repeat(32) },
    onActivated: changed,
  };
  const { rerender, unmount } = render(<LayoutActivation {...props} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  rerender(
    <LayoutActivation
      {...props}
      scope={{ ...scope, applicationId: "second" }}
    />,
  );
  await act(async () => finish(response(publishedActivation())));
  expect(changed).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("heading", { name: "Model updated" }),
  ).not.toBeInTheDocument();
  unmount();
});
