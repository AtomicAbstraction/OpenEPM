import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ExactMutationOutcome,
  exactMutationOutcome,
  useExactCellMutation,
} from "./exact-cell-mutation";
import { operationAdmissionResponse } from "./test-setup";
import { fillRecoverySlots } from "./draft-recovery-test-fixture";
import {
  canPreserveUnsavedWork,
  setDraftIdentity,
  unsavedWorkSnapshot,
} from "./unsaved-work";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const scope = { workspaceId: "w", applicationId: "a" };
const program = {
  languageVersion: 2,
  function: "facts.numeric.batch",
  arguments: {
    mutations: [
      {
        op: "add",
        coordinate: { Measure: "Cost" },
        value: { type: "AmountLiteral", decimal: "5" },
        expectedChangeId: "",
      },
    ],
  },
};
function Harness({
  context = "authority-1",
  value = program,
  owner = "owner-1",
  catalog = null,
  refresh,
}: {
  context?: string;
  value?: Record<string, unknown>;
  owner?: string;
  catalog?: import("./types").ApplicationCatalog | null;
  refresh?: () => void;
}) {
  const mutation = useExactCellMutation(
    scope,
    context,
    "test-mutation",
    value,
    owner,
  );
  return (
    <>
      <button
        onClick={() => void mutation.preview()}
        disabled={mutation.busy || mutation.frozen}
      >
        Preview
      </button>
      <button
        disabled={!mutation.review || mutation.busy || mutation.frozen}
        onClick={() => void mutation.submit()}
      >
        Submit
      </button>
      <button
        disabled={mutation.busy || mutation.frozen}
        onClick={() => void mutation.save()}
      >
        Save
      </button>
      <span>{mutation.frozen ? "Frozen intent" : "Editable draft"}</span>
      {mutation.error && <p role="alert">{mutation.error}</p>}
      <ExactMutationOutcome
        mutation={mutation}
        scope={scope}
        catalog={catalog}
        refresh={refresh}
      />
    </>
  );
}

async function checkSaveStatus() {
  await screen.findByRole("region", { name: "Save status" });
  const more = screen.queryByText("Save details");
  if (more && !more.closest("details")?.open) fireEvent.click(more);
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
}

it.each([
  { changedAccess: false, opaqueResponse: false },
  { changedAccess: true, opaqueResponse: false },
  { changedAccess: false, opaqueResponse: true },
])(
  "reads the original receipt after remount with changing access $changedAccess and opaque response $opaqueResponse",
  async ({ changedAccess, opaqueResponse }) => {
    const calls: Array<{ path: string; body: any }> = [];
    let submits = 0;
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        calls.push({ path: String(path), body: JSON.parse(init.body) });
        if (path === "/api/preview")
          return new Response(
            JSON.stringify({
              previewToken: "original-preview-token",
              programDigest: "b".repeat(64),
              revisionVector: { data_revision: 1 },
            }),
          );
        if (path === "/api/operation-admission")
          return operationAdmissionResponse("c");
        if (path === "/api/submit") {
          expect(canPreserveUnsavedWork()).toBe(true);
          expect(unsavedWorkSnapshot()).toHaveLength(1);
          submits += 1;
          if (opaqueResponse)
            return new Response("<h1>Forbidden</h1>", { status: 403 });
          throw new TypeError("lost response");
        }
        if (path === "/api/job") {
          reads += 1;
          if (changedAccess && reads === 1)
            return Response.json({ code: "JOB_UNAVAILABLE" }, { status: 400 });
          if (changedAccess && reads === 2)
            return Response.json(
              {
                code: "JOB_READ_AUTHORIZATION_STALE",
                message: "Access changed while checking this outcome.",
              },
              { status: 409 },
            );
          return new Response(
            JSON.stringify({
              job_id: "d".repeat(32),
              status: "published",
              receipt_revision: 2,
            }),
          );
        }
        throw new Error("Unexpected request");
      }),
    );
    const first = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      await screen.findByText(/Unable to confirm the save/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    first.unmount();
    render(<Harness />);
    const check = await screen.findByRole("button", {
      name: "Check original save status",
    });
    fireEvent.click(check);
    if (changedAccess) {
      await screen.findByRole("button", { name: "Retry same save" });
      fireEvent.click(check);
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Access changed",
      );
      expect(
        screen.queryByRole("button", { name: "Retry same save" }),
      ).toBeNull();
      expect(screen.getByText("Frozen intent")).toBeVisible();
      expect(unsavedWorkSnapshot()).toHaveLength(1);
      fireEvent.click(check);
    }
    expect(await screen.findByText("Changes saved.")).toBeInTheDocument();
    expect(screen.getByText("Editable draft")).toBeInTheDocument();
    expect(unsavedWorkSnapshot()).toHaveLength(0);
    expect(submits).toBe(1);
    for (const { body } of calls.slice(3))
      expect(body).toEqual({
        ...scope,
        operationId: calls[2].body.idempotencyKey,
      });
    expect(calls.map((call) => call.path)).toEqual([
      "/api/preview",
      "/api/operation-admission",
      "/api/submit",
      ...Array.from({ length: changedAccess ? 3 : 1 }, () => "/api/job"),
    ]);
  },
);

it("refuses stale preview responses and invalidates a changed exact proposal", async () => {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => pending),
  );
  const { rerender } = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  rerender(<Harness context="authority-2" />);
  release(
    new Response(
      JSON.stringify({
        previewToken: "old-preview-token",
        programDigest: "b".repeat(64),
        revisionVector: { data_revision: 1 },
      }),
    ),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled(),
  );
  expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
});

it("never promotes a mismatched or receipt-free job read into a committed outcome", () => {
  expect(() =>
    exactMutationOutcome(
      { job_id: "b".repeat(32), status: "published", receipt_revision: 1 },
      "a".repeat(32),
    ),
  ).toThrow("INVALID_MUTATION_OUTCOME");
  expect(() =>
    exactMutationOutcome(
      { job_id: "a".repeat(32), status: "published" },
      "a".repeat(32),
    ),
  ).toThrow("COMMIT_EVIDENCE_UNAVAILABLE");
  expect(() =>
    exactMutationOutcome({
      job_id: "a".repeat(32),
      status: "running",
      receipt_revision: 1,
    }),
  ).toThrow("INVALID_MUTATION_RECEIPT");
});

it("rejects a floating-point detail preview instead of displaying it as exact", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            previewToken: "detail-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
            detail: {
              coordinate: { Measure: "Cost" },
              replacement: "complete_set",
              itemCount: 0,
              present: true,
              total: { type: "AmountLiteral", decimal: 0 },
            },
          }),
        ),
    ),
  );
  render(
    <Harness
      value={{
        languageVersion: 2,
        function: "facts.line-detail.replace",
        arguments: {
          coordinate: { Measure: "Cost" },
          items: [],
          expectedCellChangeId: "c",
          expectedDetailChangeId: "c",
        },
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "INVALID_DETAIL_PREVIEW_EVIDENCE",
  );
  expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
});

it("refuses dispatch when all recovery slots are pinned, preserving every existing intent", async () => {
  fillRecoverySlots();
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path) => {
      sent.push(String(path));
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "exact-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
          }),
        );
      if (path === "/api/operation-admission")
        return operationAdmissionResponse("c");
      throw new Error(
        "No business dispatch is permitted without recovery capacity",
      );
    }),
  );
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This tab cannot retain another recovery record",
  );
  expect(sent).toEqual(["/api/preview", "/api/operation-admission"]);
  expect(unsavedWorkSnapshot()).toHaveLength(24);
  expect(canPreserveUnsavedWork()).toBe(true);
});

it("retains an accepted job arriving after unmount without repeating admission or submission", async () => {
  let resolve!: (value: Response) => void;
  const delayed = new Promise<Response>((done) => {
    resolve = done;
  });
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path) => {
      sent.push(String(path));
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "exact-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
          }),
        );
      if (path === "/api/operation-admission")
        return operationAdmissionResponse("c");
      if (path === "/api/submit") {
        expect(unsavedWorkSnapshot()).toHaveLength(1);
        return delayed;
      }
      throw new Error("Unexpected request");
    }),
  );
  const first = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  await waitFor(() => expect(sent).toContain("/api/submit"));
  first.unmount();
  await act(async () =>
    resolve(
      new Response(
        JSON.stringify({ jobId: "d".repeat(32), status: "accepted" }),
      ),
    ),
  );
  render(<Harness />);
  expect(await screen.findByText(/Changes submitted/)).toBeInTheDocument();
  expect(screen.getByText("Frozen intent")).toBeInTheDocument();
  expect(sent).toEqual([
    "/api/preview",
    "/api/operation-admission",
    "/api/submit",
  ]);
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});

it("keeps the original identity's packet private across an in-place subject change", async () => {
  let resolve!: (value: Response) => void;
  const delayed = new Promise<Response>((done) => {
    resolve = done;
  });
  let submits = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path) => {
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "exact-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
          }),
        );
      if (path === "/api/operation-admission")
        return operationAdmissionResponse("c");
      if (path === "/api/submit") {
        submits += 1;
        return delayed;
      }
      throw new Error("Unexpected request");
    }),
  );
  setDraftIdentity("owner-1");
  const view = render(<Harness owner="owner-1" />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  await waitFor(() => expect(submits).toBe(1));
  setDraftIdentity("owner-2");
  view.rerender(<Harness owner="owner-2" context="authority-2" />);
  await act(async () => undefined);
  expect(screen.queryByLabelText("Save status")).not.toBeInTheDocument();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  expect(unsavedWorkSnapshot()[0].id).toMatch(/^owner-1:/);
  await act(async () =>
    resolve(
      new Response(
        JSON.stringify({ jobId: "d".repeat(32), status: "accepted" }),
      ),
    ),
  );
  expect(screen.queryByLabelText("Save status")).not.toBeInTheDocument();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  setDraftIdentity("owner-1");
  view.rerender(<Harness owner="owner-1" />);
  expect(
    await screen.findByRole("button", {
      name: "Check original save status",
    }),
  ).toBeInTheDocument();
  expect(submits).toBe(1);
});

it.each(["failed", "cancelled", "stale"] as const)(
  "releases recovery only after a native %s outcome",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path) => {
        if (path === "/api/preview")
          return new Response(
            JSON.stringify({
              previewToken: "exact-preview-token",
              programDigest: "a".repeat(64),
              revisionVector: { data_revision: 1 },
            }),
          );
        if (path === "/api/operation-admission")
          return operationAdmissionResponse("c");
        if (path === "/api/submit")
          return new Response(
            JSON.stringify({ jobId: "d".repeat(32), status: "accepted" }),
          );
        if (path === "/api/job")
          return new Response(
            JSON.stringify({ job_id: "d".repeat(32), status }),
          );
        throw new Error("Unexpected request");
      }),
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(await screen.findByText(/Changes submitted/)).toBeInTheDocument();
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    await checkSaveStatus();
    const expected = {
      failed:
        "Changes could not be saved. Check the failure before trying again.",
      cancelled: "Save cancelled. No value change was confirmed.",
      stale:
        "The save used an older cell state. Refresh the cell and review your change again.",
    }[status];
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.getByText("Editable draft")).toBeInTheDocument();
    expect(unsavedWorkSnapshot()).toHaveLength(0);
  },
);

it("explains a revision-fenced failed save without claiming the cell changed", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path) => {
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "exact-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
          }),
        );
      if (path === "/api/operation-admission")
        return operationAdmissionResponse("c");
      if (path === "/api/submit")
        return new Response(
          JSON.stringify({ jobId: "d".repeat(32), status: "accepted" }),
        );
      if (path === "/api/job")
        return new Response(
          JSON.stringify({
            job_id: "d".repeat(32),
            status: "failed",
            error_code: "STALE_JOB_INPUT_REVISION",
          }),
        );
      throw new Error("Unexpected request");
    }),
  );
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  fireEvent.click(await screen.findByRole("button", { name: "Submit" }));
  expect(await screen.findByText(/Changes submitted/)).toBeVisible();
  await checkSaveStatus();
  expect(
    await screen.findByText(
      "The application or cell changed while this save was waiting. Reload the view and preview your change again.",
    ),
  ).toBeVisible();
  expect(screen.queryByText("Changes saved.")).toBeNull();
  expect(screen.getByText("Editable draft")).toBeVisible();
});

it.each([false, true])(
  "preserves a prior unknown across denial: %s",
  async (lostFirst) => {
    const packets: unknown[] = [];
    let admissions = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        if (path === "/api/preview")
          return new Response(
            JSON.stringify({
              previewToken: "exact-preview-token",
              programDigest: "a".repeat(64),
              revisionVector: { data_revision: 1 },
            }),
          );
        if (path === "/api/operation-admission") {
          admissions += 1;
          return operationAdmissionResponse("c");
        }
        if (path === "/api/submit") {
          packets.push(JSON.parse(init.body));
          if (lostFirst && packets.length === 1)
            throw new TypeError("lost response");
          return new Response(
            JSON.stringify({
              code: "APPLICATION_GRANT_REQUIRED",
              message: "current authority denied",
            }),
            { status: 403 },
          );
        }
        if (path === "/api/job")
          return new Response(
            JSON.stringify({ error: "current authority denied" }),
            { status: 403 },
          );
        throw new Error("Unexpected request");
      }),
    );
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    if (lostFirst)
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Check original save status",
        }),
      );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "current authority denied",
    );
    expect(unsavedWorkSnapshot()).toHaveLength(lostFirst ? 1 : 0);
    expect(
      screen.getByText(lostFirst ? "Frozen intent" : "Editable draft"),
    ).toBeInTheDocument();
    expect(admissions).toBe(1);
    expect(packets).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Retry same save" }),
    ).toBeNull();
  },
);

it.each(["accepted", "cancelled", "denied"])(
  "rejects a late old %s reply after a remounted owner retains a newer unknown replay",
  async (lateOutcome) => {
    let finishOld!: (value: Response) => void;
    const packets: unknown[] = [];
    let admissions = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        if (path === "/api/preview")
          return new Response(
            JSON.stringify({
              previewToken: "original-preview-token",
              programDigest: "a".repeat(64),
              revisionVector: { data_revision: 1 },
            }),
          );
        if (path === "/api/operation-admission") {
          admissions += 1;
          return operationAdmissionResponse();
        }
        if (path === "/api/job")
          return new Response(JSON.stringify({ error: "JOB_UNAVAILABLE" }), {
            status: 400,
          });
        if (path === "/api/submit") {
          packets.push(JSON.parse(init.body));
          if (packets.length === 1)
            return new Promise<Response>((resolve) => {
              finishOld = resolve;
            });
          if (packets.length === 2)
            throw new TypeError("new replay response lost");
          return new Response(
            JSON.stringify({
              jobId: "d".repeat(32),
              status: "published",
              receipt_revision: 3,
            }),
          );
        }
        throw new Error("Unexpected request");
      }),
    );
    const first = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(finishOld).toBeDefined());
    first.unmount();
    const second = render(<Harness />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Check original save status",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry same save" }),
    );
    await screen.findByText("new replay response lost");
    await act(async () =>
      finishOld(
        lateOutcome === "denied"
          ? new Response(JSON.stringify({ error: "old denial" }), {
              status: 403,
            })
          : new Response(
              JSON.stringify({ jobId: "d".repeat(32), status: lateOutcome }),
            ),
      ),
    );
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    second.unmount();
    render(<Harness />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Check original save status",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Retry same save" }),
    );
    await screen.findByText("Changes saved.", {}, { timeout: 5000 });
    expect(unsavedWorkSnapshot()).toHaveLength(0);
    expect(admissions).toBe(1);
    expect(packets).toHaveLength(3);
    expect(packets[1]).toEqual(packets[0]);
    expect(packets[2]).toEqual(packets[0]);
  },
);

it("a late terminal status from an unmounted owner cannot settle a newer current status read", async () => {
  let finishOld!: (value: Response) => void;
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path) => {
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "original-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
          }),
        );
      if (path === "/api/operation-admission")
        return operationAdmissionResponse();
      if (path === "/api/submit")
        return new Response(
          JSON.stringify({ jobId: "d".repeat(32), status: "accepted" }),
        );
      if (path === "/api/job") {
        if (++reads === 1)
          return new Promise<Response>((resolve) => {
            finishOld = resolve;
          });
        return new Response(
          JSON.stringify({ job_id: "d".repeat(32), status: "running" }),
        );
      }
      throw new Error("Unexpected request");
    }),
  );
  const first = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  await checkSaveStatus();
  await waitFor(() => expect(finishOld).toBeDefined());
  first.unmount();
  const second = render(<Harness />);
  await checkSaveStatus();
  await screen.findByText(/Changes submitted/);
  await act(async () =>
    finishOld(
      new Response(
        JSON.stringify({
          job_id: "d".repeat(32),
          status: "published",
          receipt_revision: 3,
        }),
      ),
    ),
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  second.unmount();
  render(<Harness />);
  await screen.findByText(/Changes submitted/);
  expect(screen.getByText("Frozen intent")).toBeInTheDocument();
});

it.each(["published", "denied"])(
  "retains the original request when an old %s acknowledgement arrives after a same-owner context change",
  async (late) => {
    let held:
      | { signal: AbortSignal; resolve: (value: Response) => void }
      | undefined;
    const submissions: unknown[] = [];
    let admissions = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        if (path === "/api/preview")
          return new Response(
            JSON.stringify({
              previewToken: "original-preview-token",
              programDigest: "a".repeat(64),
              revisionVector: { data_revision: 1 },
            }),
          );
        if (path === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse();
        }
        if (path === "/api/submit") {
          submissions.push(JSON.parse(init.body));
          if (submissions.length === 1)
            return new Promise<Response>((resolve) => {
              held = { signal: init.signal, resolve };
            });
          return new Response(
            JSON.stringify({ jobId: "a".repeat(32), status: "published" }),
          );
        }
        if (path === "/api/job")
          return new Response(
            JSON.stringify({
              job_id: "a".repeat(32),
              status: "published",
              receipt_revision: 7,
            }),
          );
        throw new Error("Unexpected request");
      }),
    );
    const view = render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const submit = screen.getByRole("button", { name: "Submit" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    expect(await screen.findByText(/Saving changes/)).toBeVisible();
    expect(screen.queryByText(/Unable to confirm the save/)).toBeNull();
    view.rerender(<Harness context="changed-authority" />);
    expect(held?.signal.aborted).toBe(true);
    await act(async () =>
      held?.resolve(
        late === "denied"
          ? new Response(JSON.stringify({ error: "old authority refused" }), {
              status: 403,
            })
          : new Response(
              JSON.stringify({
                jobId: "a".repeat(32),
                status: "published",
                receipt_revision: 7,
              }),
            ),
      ),
    );
    expect(await screen.findByText(/Unable to confirm the save/)).toBeVisible();
    expect(screen.queryByText(/Changes saved/)).toBeNull();
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    view.unmount();
    render(<Harness context="changed-authority" />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Check original save status",
      }),
    );
    expect(await screen.findByText("Changes saved.")).toBeVisible();
    expect(unsavedWorkSnapshot()).toHaveLength(0);
    expect(admissions).toBe(1);
    expect(submissions).toHaveLength(1);
  },
);

it("keeps an inspected job pinned through cancellation and receipt uncertainty under current access", async () => {
  let held:
    | { signal: AbortSignal; resolve: (value: Response) => void }
    | undefined;
  const readStates = ["cancel_requested", "needs_inspection"];
  let reads = 0;
  const jobId = "d".repeat(32);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "original-preview-token",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
          }),
        );
      if (path === "/api/operation-admission")
        return operationAdmissionResponse();
      if (path === "/api/submit")
        return new Response(JSON.stringify({ jobId, status: "accepted" }));
      if (path === "/api/job") {
        expect(JSON.parse(init.body).jobId).toBe(jobId);
        const index = reads++;
        if (!index)
          return new Promise<Response>((resolve) => {
            held = { signal: init.signal, resolve };
          });
        return new Response(
          JSON.stringify({
            job_id: jobId,
            status: readStates[index - 1],
            ...(index === 2 ? { receipt_revision: 2 } : {}),
          }),
        );
      }
      throw new Error("Unexpected request");
    }),
  );
  const view = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  const submit = screen.getByRole("button", { name: "Submit" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await checkSaveStatus();
  expect(await screen.findByText(/Checking save status/)).toBeVisible();
  view.rerender(<Harness context="changed-authority" />);
  expect(held?.signal.aborted).toBe(true);
  await act(async () =>
    held?.resolve(
      new Response(
        JSON.stringify({
          job_id: jobId,
          status: "published",
          receipt_revision: 2,
        }),
      ),
    ),
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  expect(screen.queryByText(/Changes saved/)).toBeNull();
  await checkSaveStatus();
  expect(await screen.findByText(/Cancellation requested/)).toBeVisible();
  await checkSaveStatus();
  expect(await screen.findByText(/Save needs review/)).toBeVisible();
  expect(screen.queryByText(/Changes saved/)).toBeNull();
  expect(screen.getByText("Frozen intent")).toBeVisible();
  expect(submit).toBeDisabled();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});

const validPreview = () =>
  Response.json({
    previewToken: "unchanged-cell-preview",
    programDigest: "a".repeat(64),
    revisionVector: { data_revision: 1 },
  });

it("saves once without a preview click and observes the receipt without interrupting focus", async () => {
  vi.useFakeTimers();
  const calls: Array<{ path: string; body: any }> = [];
  let finishStatus!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      calls.push({ path: String(path), body: JSON.parse(init.body) });
      if (path === "/api/preview") return validPreview();
      if (path === "/api/operation-admission")
        return operationAdmissionResponse();
      if (path === "/api/submit")
        return Response.json({ jobId: "d".repeat(32), status: "ready" });
      if (path === "/api/job")
        return new Promise<Response>((resolve) => {
          finishStatus = resolve;
        });
      throw new Error("Unexpected request");
    }),
  );
  render(<Harness />);
  const save = screen.getByRole("button", { name: "Save" });
  await act(async () => {
    fireEvent.click(save);
    fireEvent.click(save);
  });
  expect(screen.getByText(/Changes submitted/)).toBeVisible();
  expect(calls.map((call) => call.path)).toEqual([
    "/api/preview",
    "/api/operation-admission",
    "/api/submit",
  ]);
  expect(calls[0].body.program).toEqual(program);
  expect(calls[2].body.program).toEqual(program);
  expect(calls[2].body.previewToken).toBe("unchanged-cell-preview");
  expect(
    screen.getByRole("button", { name: "Refresh save status" }),
  ).not.toBeVisible();
  const details = screen.getByText("Save details");
  act(() => details.focus());
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(calls.filter((call) => call.path === "/api/job")).toHaveLength(1);
  expect(screen.queryByText("Checking save status…")).toBeNull();
  expect(details).toHaveFocus();
  await act(async () =>
    finishStatus(
      Response.json({
        job_id: "d".repeat(32),
        status: "published",
        receipt_revision: 2,
      }),
    ),
  );
  expect(screen.getByText("Changes saved.")).toBeVisible();
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(calls.filter((call) => call.path === "/api/job")).toHaveLength(1);
  expect(calls.filter((call) => call.path === "/api/submit")).toHaveLength(1);
});

it.each(["preview", "admission"])(
  "does not send a changed edit or changed authority while %s is pending",
  async (stage) => {
    for (const boundary of ["program", "context", "owner", "unmount"]) {
      const calls: string[] = [];
      let finish!: (response: Response) => void;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (path) => {
          calls.push(String(path));
          if (
            (stage === "preview" && path === "/api/preview") ||
            (stage === "admission" && path === "/api/operation-admission")
          )
            return new Promise<Response>((resolve) => {
              finish = resolve;
            });
          if (path === "/api/preview") return validPreview();
          throw new Error("Unexpected effect");
        }),
      );
      const view = render(<Harness />);
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(finish).toBeDefined());
      if (boundary === "program")
        view.rerender(
          <Harness
            value={{ ...program, arguments: { replacement: "different edit" } }}
          />,
        );
      if (boundary === "context")
        view.rerender(<Harness context="new-application-context" />);
      if (boundary === "owner")
        view.rerender(<Harness owner="another-person" />);
      if (boundary === "unmount") view.unmount();
      await act(async () =>
        finish(
          stage === "preview" ? validPreview() : operationAdmissionResponse(),
        ),
      );
      expect(calls).toEqual(
        stage === "preview"
          ? ["/api/preview"]
          : ["/api/preview", "/api/operation-admission"],
      );
      expect(unsavedWorkSnapshot()).toHaveLength(0);
      view.unmount();
    }
  },
);

it("stops a one-action save on a cell conflict without silently refreshing its expected version", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ code: "STALE_CELL_CHANGE_ID" }, { status: 409 }),
  );
  vi.stubGlobal("fetch", fetcher);
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Reload the current value and review your edit",
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(unsavedWorkSnapshot()).toHaveLength(0);
});

it.each(["unknown submission", "unreadable receipt"])(
  "stops automatic work after %s and keeps the original intent",
  async (failure) => {
    vi.useFakeTimers();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path) => {
        calls.push(String(path));
        if (path === "/api/preview") return validPreview();
        if (path === "/api/operation-admission")
          return operationAdmissionResponse();
        if (path === "/api/submit") {
          if (failure === "unknown submission")
            throw new TypeError("Connection lost");
          return Response.json({ jobId: "d".repeat(32), status: "ready" });
        }
        if (path === "/api/job")
          return Response.json({ job_id: "d".repeat(32), status: "published" });
        throw new Error("Unexpected request");
      }),
    );
    render(<Harness />);
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save" })),
    );
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(calls.filter((path) => path === "/api/submit")).toHaveLength(1);
    expect(calls.filter((path) => path === "/api/job")).toHaveLength(
      failure === "unknown submission" ? 0 : 1,
    );
    expect(screen.queryByText("Changes saved.")).toBeNull();
    expect(screen.getByText("Frozen intent")).toBeVisible();
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    expect(
      screen.getByRole("button", {
        name:
          failure === "unknown submission"
            ? "Check original save status"
            : "Refresh save status",
      }),
    ).toBeVisible();
  },
);

it.each(["legacy", "group_assignments"] as const)(
  "keeps the saved outcome usable with %s receipt access",
  async (authorizationModel) => {
    const jobId = "a".repeat(32);
    const calls: Array<{ path: string; body: any }> = [];
    const catalog = {
      applicationAccess: {
        authorizationModel,
        role: "Editor",
        workspaceAdministrator: false,
      },
      functions: {
        "application.operation.receipt.read": {},
        "cube.write.policy.save": {},
      },
      enabledCapabilities: [],
      revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push({ path: String(url), body });
        if (url === "/api/preview")
          return Response.json({
            previewToken: "original-preview",
            programDigest: "b".repeat(64),
            revisionVector: { data_revision: 1 },
          });
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("c");
        if (url === "/api/submit")
          return Response.json({ jobId, status: "ready" });
        if (url === "/api/job")
          return Response.json({
            job_id: jobId,
            status: "published",
            receipt_revision: 2,
          });
        expect(url).toBe("/api/read");
        expect(authorizationModel).toBe("legacy");
        expect(body.program).toEqual({
          languageVersion: 2,
          function: "application.operation.receipt.read",
          arguments: { operationId: jobId },
        });
        return Response.json({
          result: {
            operationId: jobId,
            commandDigest: "b".repeat(64),
            actorId: "planner",
            committedRevision: 2,
            committedAt: "2026-12-03T12:00:00Z",
            outcome: { changedCount: 1 },
          },
        });
      }),
    );
    const refresh = vi.fn();
    render(
      <Harness
        catalog={catalog}
        refresh={refresh}
        value={{
          languageVersion: 2,
          function: "facts.numeric.batch",
          arguments: {
            mutations: [
              {
                coordinate: { Account: "Revenue" },
                op: "set",
                value: { type: "AmountLiteral", decimal: "125.25000001" },
                expectedChangeId: "",
              },
            ],
          },
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Changes saved.", {}, { timeout: 5000 });
    const receipt = screen.queryByRole("button", { name: "View save receipt" });
    if (authorizationModel === "group_assignments") expect(receipt).toBeNull();
    else {
      expect(receipt).toBeVisible();
      fireEvent.click(receipt!);
      await screen.findByText("Activity outcome loaded.");
    }
    fireEvent.click(screen.getByRole("button", { name: "Read saved cell" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(calls.filter((c) => c.path === "/api/submit")).toHaveLength(1);
    expect(calls.filter((c) => c.path === "/api/read")).toHaveLength(
      authorizationModel === "legacy" ? 1 : 0,
    );
  },
);

it.each([
  { initial: "ready", terminal: "published", label: "Changes saved." },
  {
    initial: "cancel_requested",
    terminal: "cancelled",
    label: "Save cancelled. No value change was confirmed.",
  },
])(
  "follows a long pending exact save from $initial to $terminal",
  async ({ initial, terminal, label }) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const id = "f".repeat(32);
    let status = initial;
    const calls: Array<{ path: string; body: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push({ path: String(path), body });
        if (path === "/api/preview") return validPreview();
        if (path === "/api/operation-admission")
          return operationAdmissionResponse();
        if (path === "/api/submit")
          return Response.json({ jobId: id, status: "ready" });
        if (path === "/api/job") {
          expect(body).toEqual({ ...scope, jobId: id });
          return Response.json({
            job_id: id,
            status,
            ...(status === "published" ? { receipt_revision: 7 } : {}),
          });
        }
        throw new Error("Unexpected request");
      }),
    );
    render(
      <>
        <button>Return to grid</button>
        <Harness />
      </>,
    );
    const save = screen.getByRole("button", { name: "Save" });
    await act(async () => fireEvent.click(save));
    const back = screen.getByRole("button", { name: "Return to grid" });
    back.focus();
    // Each reply renders before the next read, as in the browser; a single
    // 150-second React batch would hold a stale recovery-lease revision.
    for (let elapsed = 0; elapsed < 150_000; elapsed += 2000)
      await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(calls.filter((call) => call.path === "/api/job")).toHaveLength(75);
    expect(save).toBeDisabled();
    expect(screen.getByText("Frozen intent")).toBeVisible();
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    expect(screen.queryByText(/Still waiting for the save/)).toBeNull();
    expect(screen.queryByText("Checking save status…")).toBeNull();
    expect(back).toHaveFocus();
    status = terminal;
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText(label)).toBeVisible();
    expect(save).toBeEnabled();
    expect(unsavedWorkSnapshot()).toHaveLength(0);
    expect(back).toHaveFocus();
    await act(() => vi.advanceTimersByTimeAsync(150_000));
    expect(calls.filter((call) => call.path === "/api/job")).toHaveLength(76);
    expect(calls.filter((call) => call.path === "/api/submit")).toHaveLength(1);
    expect(calls.filter((call) => call.path === "/api/preview")).toHaveLength(
      1,
    );
    expect(
      calls.filter((call) => call.path === "/api/operation-admission"),
    ).toHaveLength(1);
    expect(
      calls.find((call) => call.path === "/api/submit")?.body.program,
    ).toEqual(program);
  },
);

it("pauses a hidden pending save and resumes the same job when visible", async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const id = "e".repeat(32);
  let reads = 0;
  let published = false;
  const fetcher = vi.fn(async (path, init) => {
    if (path === "/api/preview") return validPreview();
    if (path === "/api/operation-admission")
      return operationAdmissionResponse();
    if (path === "/api/submit")
      return Response.json({ jobId: id, status: "ready" });
    expect(path).toBe("/api/job");
    expect(JSON.parse(String(init?.body))).toEqual({ ...scope, jobId: id });
    reads += 1;
    return Response.json({
      job_id: id,
      status: published ? "published" : "ready",
      ...(published ? { receipt_revision: 8 } : {}),
    });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<Harness />);
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Save" })),
  );
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(reads).toBe(1);
  visibility.mockReturnValue(true);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  published = true;
  await act(() => vi.advanceTimersByTimeAsync(150_000));
  expect(reads).toBe(1);
  expect(screen.queryByText("Changes saved.")).toBeNull();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  visibility.mockReturnValue(false);
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(reads).toBe(2);
  expect(screen.getByText("Changes saved.")).toBeVisible();
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  expect(
    fetcher.mock.calls.filter(([path]) => path === "/api/submit"),
  ).toHaveLength(1);
});
