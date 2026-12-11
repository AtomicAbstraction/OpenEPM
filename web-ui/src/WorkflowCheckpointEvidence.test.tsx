import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ApplicationCatalog } from "./types";
import { WorkflowCheckpointEvidence } from "./WorkflowCheckpointEvidence";
import type { RuleRunStep } from "./task-rule-results";

it("does not offer calculation receipts under group-policy-only receipt access", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    render(
      <WorkflowCheckpointEvidence
        scope={{ workspaceId: "ws", applicationId: "app" }}
        catalog={{
          applicationAccess: {
            role: "Assigned",
            authorizationModel: "group_assignments",
            workspaceAdministrator: false,
          },
          functions: { "application.operation.receipt.read": {} },
          enabledCapabilities: [],
          revisions: {
            metadata: 1,
            data: 1,
            policy: 1,
            security: 1,
            commit: 1,
          },
        }}
        workflow={{
          workflowId: "run",
          planDigest: "a".repeat(64),
          status: "published",
          unitCount: 1,
          committedUnits: 1,
          remainingUnits: 0,
          checkpoints: [
            { ordinal: 1, jobId: "job", committed: true, receiptId: "receipt" },
          ],
        }}
      />,
    );
    expect(screen.getByText("Completed")).toBeVisible();
    expect(screen.queryByRole("button", { name: /View outcome/ })).toBeNull();
    expect(screen.queryByText(/Step outcomes are unavailable/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

const scope = { workspaceId: "ws", applicationId: "app" };
const catalog: ApplicationCatalog = {
  applicationAccess: {
    issuer: "fixture",
    subjectId: "operator",
    role: "Editor" as const,
    authorizationModel: "legacy" as const,
    workspaceAdministrator: false,
  },
  functions: {},
  enabledCapabilities: [],
  ownedJobOperations: ["read"],
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const jobId = "b".repeat(32);
const workflow = {
  workflowId: "a".repeat(32),
  planDigest: "c".repeat(64),
  status: "failed",
  unitCount: 1,
  committedUnits: 0,
  remainingUnits: 1,
  checkpoints: [{ ordinal: 1, jobId, committed: false, receiptId: null }],
};
const fixture = (
  changes: Partial<Parameters<typeof WorkflowCheckpointEvidence>[0]> = {},
) => (
  <WorkflowCheckpointEvidence
    scope={scope}
    catalog={catalog}
    workflow={workflow}
    {...changes}
  />
);
afterEach(() => vi.unstubAllGlobals());

const ruleStep: RuleRunStep = {
  ordinal: 1,
  unitName: "Forecast uplift",
  function: "facts.numeric.transform",
  jobId,
  jobStatus: "ready",
  committed: false,
  receiptId: null,
  receiptRevision: null,
};

it("shows an admitted queued rule step as waiting rather than an unconfirmed result", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    fixture({
      workflow: { ...workflow, status: "running" },
      lineage: [ruleStep],
    }),
  );
  expect(screen.getByText("Queued")).toBeVisible();
  expect(screen.getByText("Forecast uplift")).toBeVisible();
  expect(screen.queryByText("Result not confirmed")).toBeNull();
  expect(screen.queryByRole("button", { name: /View outcome/ })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["accepted", "Waiting for earlier steps"],
  ["running", "Running"],
  ["staged", "Awaiting publication"],
  ["published", "Awaiting workflow record"],
  ["failed", "Failed"],
  ["cancelled", "Cancelled"],
  ["needs_inspection", "Needs inspection"],
])(
  "uses the recorded child state %s without claiming a published workflow result",
  (jobStatus, label) => {
    render(fixture({ lineage: [{ ...ruleStep, jobStatus }] }));
    expect(screen.getByText(label)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Inspect step 1" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: /View outcome/ })).toBeNull();
    expect(screen.queryByText("Published")).toBeNull();
  },
);

it.each([null, "APPLICATION_QUEUE_FULL"])(
  "distinguishes an unadmitted step with error %s without inventing a job",
  (errorCode) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(
      fixture({
        workflow: { ...workflow, checkpoints: [] },
        lineage: [
          { ...ruleStep, jobId: null, jobStatus: "not_admitted", errorCode },
        ],
      }),
    );
    expect(
      screen.getByText(errorCode ? "Stopped before starting" : "Not started"),
    ).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  },
);

it("shows publication only when the parent has recorded the completed checkpoint", () => {
  render(
    fixture({
      workflow: {
        ...workflow,
        status: "published",
        committedUnits: 1,
        remainingUnits: 0,
        checkpoints: [{ ordinal: 1, jobId, committed: true, receiptId: jobId }],
      },
      lineage: [
        {
          ...ruleStep,
          jobStatus: "published",
          committed: true,
          receiptId: jobId,
          receiptRevision: 2,
        },
      ],
    }),
  );
  expect(screen.getByText("Published")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Inspect step 1" })).toBeNull();
  // This catalogue has no non-policy receipt capability.
  expect(screen.queryByRole("button", { name: /View outcome/ })).toBeNull();
});

it("opens an immediate failed step through the existing read-only inspector and returns keyboard focus", async () => {
  const calls: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return Response.json({
        job_id: jobId,
        status: "failed",
        error_code: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
      });
    }),
  );
  render(fixture());
  const inspect = screen.getByRole("button", { name: "Inspect step 1" });
  act(() => inspect.focus());
  fireEvent.click(inspect);
  expect(screen.getByRole("heading", { name: "Step 1" })).toHaveFocus();
  expect(
    await screen.findByText("A calculation divided by zero."),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Request cancellation" }),
  ).toBeNull();
  expect(calls).toEqual([{ url: "/api/job", body: { ...scope, jobId } }]);
  fireEvent.click(
    screen.getByRole("button", { name: "Close step inspection" }),
  );
  expect(inspect).toHaveFocus();
  expect(
    screen.queryByRole("region", { name: "Step 1 inspection" }),
  ).toBeNull();
  expect(calls).toHaveLength(1);
});

it.each(["workflow", "authority"])(
  "retires an outstanding step inspection when its %s changes",
  async (change) => {
    let resolve!: (response: Response) => void;
    let signal!: AbortSignal;
    const fetch = vi.fn((_url, init) => {
      signal = init.signal;
      return new Promise<Response>((done) => {
        resolve = done;
      });
    });
    vi.stubGlobal("fetch", fetch);
    const view = render(fixture());
    fireEvent.click(screen.getByRole("button", { name: "Inspect step 1" }));
    view.rerender(
      fixture(
        change === "workflow"
          ? { workflow: { ...workflow, workflowId: "d".repeat(32) } }
          : {
              catalog: {
                ...catalog,
                applicationAccess: {
                  ...catalog.applicationAccess,
                  authorizationModel: "group_assignments",
                },
              },
            },
      ),
    );
    expect(signal.aborted).toBe(true);
    await act(async () =>
      resolve(
        Response.json({
          job_id: jobId,
          status: "failed",
          error_code: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
        }),
      ),
    );
    expect(
      screen.queryByRole("region", { name: "Step 1 inspection" }),
    ).toBeNull();
    expect(screen.queryByText("A calculation divided by zero.")).toBeNull();
    if (change === "authority")
      expect(
        screen.queryByRole("button", { name: "Inspect step 1" }),
      ).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it("stops inspecting an unconfirmed step once a completed checkpoint replaces it", async () => {
  const fetch = vi.fn(async () =>
    Response.json({ job_id: jobId, status: "running" }),
  );
  vi.stubGlobal("fetch", fetch);
  const view = render(fixture());
  fireEvent.click(screen.getByRole("button", { name: "Inspect step 1" }));
  await screen.findByText("Running", { exact: true });
  view.rerender(
    fixture({
      workflow: {
        ...workflow,
        status: "published",
        committedUnits: 1,
        remainingUnits: 0,
        checkpoints: [{ ordinal: 1, jobId, committed: true, receiptId: jobId }],
      },
    }),
  );
  expect(
    screen.queryByRole("region", { name: "Step 1 inspection" }),
  ).toBeNull();
  expect(screen.getByText("Completed")).toBeVisible();
  expect(screen.getByText("Step 1", { selector: "strong" })).toHaveFocus();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("does not mistake ordinary group-owned job reads for access to workflow children", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    fixture({
      catalog: {
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          authorizationModel: "group_assignments",
        },
        ownedJobOperations: ["read"],
      },
      lineage: [
        {
          ...ruleStep,
          jobStatus: "failed",
          errorCode: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
        },
      ],
    }),
  );
  expect(screen.getByText("Failed", { exact: true })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Inspect step 1" })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
