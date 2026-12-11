import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  CoordinateAccessExplanation,
  explainAccess,
} from "./CoordinateAccessExplanation";
const app = {
  workspaceId: "ops",
  applicationId: "capacity",
  name: "Capacity",
  status: "Active",
};
const people = [
  { subjectId: "planner-1", displayName: "Alex", username: "alex" },
];
function service(mismatch = false, unbound = false) {
  const calls = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    let result;
    switch (body.program.function) {
      case "metadata.dimension.list":
        result = {
          rows: [
            {
              dimension_id: "Period",
              status: "Active",
              model_role: "Period",
              name: "Period",
            },
          ],
          metadataRevision: 7,
          nextAfterDimensionId: null,
        };
        break;
      case "metadata.member.list":
        expect(body.program.arguments).toMatchObject({
          dimension: "Period",
          expectedMetadataRevision: 7,
        });
        result = {
          rows: [{ member_id: "Q1", name: "First quarter", status: "Active" }],
          nextAfterMemberId: null,
          metadataRevision: 7,
        };
        break;
      case explainAccess:
        expect(url).toBe("/api/security");
        expect(["facts.read", "facts.write"]).toContain(
          body.program.arguments.action,
        );
        expect(body.program.arguments).toEqual({
          subjectId: "planner-1",
          action: body.program.arguments.action,
          coordinate: { Period: "Q1" },
          expectedMetadataRevision: 7,
        });
        result = {
          workspaceId: "ops",
          applicationId: "capacity",
          subjectId: mismatch ? "wrong-person" : "planner-1",
          coordinate: { Period: "Q1" },
          action: body.program.arguments.action,
          businessState:
            body.program.arguments.action === "facts.read"
              ? "not_applicable"
              : unbound
                ? "workflow_role_unbound"
                : "locked",
          operation:
            body.program.arguments.action === "facts.read"
              ? "allowed"
              : "blocked",
          entitlement: "granted",
          reason:
            body.program.arguments.action === "facts.read"
              ? "scope_allows_read"
              : unbound
                ? "workflow_role_binding_unavailable"
                : "intersection_locked",
          asOf: "2026-11-25T10:00:00Z",
          originsComplete: true,
          origins: [
            {
              assignmentId: "regional-team",
              scopeId: "first-quarter",
              roleId: "planner",
              action: body.program.arguments.action,
              groupId: "group-1",
              scopeRevision: 2,
              assignmentRevision: 3,
            },
          ],
        };
        break;
      default:
        throw new Error("Unexpected read");
    }
    return new Response(JSON.stringify({ result }), {
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", calls);
  return calls;
}
afterEach(() => vi.unstubAllGlobals());
async function point() {
  fireEvent.click(
    await screen.findByRole("button", { name: /^Choose member: Period/ }),
  );
  fireEvent.change(await screen.findByLabelText("Member of Period"), {
    target: { value: "Q1" },
  });
}
it.each([false, true])(
  "shows the granting group and the planning constraint (missing workflow role %s)",
  async (unbound) => {
    service(false, unbound);
    render(
      <CoordinateAccessExplanation app={app} revision={7} people={people} />,
    );
    await point();
    expect(screen.queryByLabelText("Coordinate access decision")).toBeNull();
    fireEvent.change(screen.getByLabelText("Access for"), {
      target: { value: "planner-1" },
    });
    expect(
      await screen.findByText(
        unbound
          ? "No matching assignment supplies a planning duty"
          : "Locked by the planning workflow",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("granted")).toBeInTheDocument();
    expect(screen.getByText("blocked")).toBeInTheDocument();
    expect(screen.getByText("regional-team")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Resource action"), {
      target: { value: "facts.read" },
    });
    expect(screen.queryByText("regional-team")).toBeNull();
    expect(
      await screen.findByText("Read numeric input · Allowed"),
    ).toBeVisible();
  },
);
it("rejects an unexpected subject instead of displaying another person's explanation", async () => {
  service(true);
  render(
    <CoordinateAccessExplanation
      app={app}
      revision={7}
      people={people}
      activePerson="planner-1"
    />,
  );
  await point();
  expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
  expect(screen.queryByText("regional-team")).toBeNull();
});

it("reads the selected person's answer first, switches to everyone and ignores a late decision for an old coordinate", async () => {
  let finish!: (r: Response) => void;
  const reads: Record<string, unknown>[] = [];
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { program } = JSON.parse(String(init.body));
    reads.push(program);
    if (program.function === "metadata.dimension.list")
      return Response.json({
        result: {
          rows: [
            {
              dimension_id: "Period",
              name: "Period",
              model_role: "Period",
              status: "Active",
            },
          ],
          metadataRevision: 7,
          nextAfterDimensionId: null,
        },
      });
    if (program.function === "metadata.member.list")
      return Response.json({
        result: {
          rows: [
            { member_id: "Q1", name: "First quarter", status: "Active" },
            { member_id: "Q2", name: "Second quarter", status: "Active" },
          ],
          metadataRevision: 7,
          nextAfterMemberId: null,
        },
      });
    if (program.function === explainAccess)
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    expect(program.function).toBe("security.application.resource-access.list");
    expect(program.arguments).toEqual({
      action: "facts.write",
      coordinate: { Period: "Q2" },
      collection: "people",
      expectedMetadataRevision: 7,
      limit: 25,
    });
    return Response.json({
      result: {
        workspaceId: "ops",
        applicationId: "capacity",
        action: "facts.write",
        coordinate: { Period: "Q2" },
        collection: "people",
        coverage: "complete_in_application",
        coverageReasons: [],
        businessState: "open",
        asOf: "2026-11-29T10:00:00Z",
        nextCursor: null,
        people: [],
        groups: [],
        origins: [],
      },
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <CoordinateAccessExplanation
      app={app}
      revision={7}
      people={people}
      activePerson="planner-1"
      canReviewResource
    />,
  );
  await point();
  await screen.findByText("Reading this person’s access…");
  expect(
    reads.filter(
      (r) => r.function === "security.application.resource-access.list",
    ),
  ).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("Member of Period"), {
    target: { value: "Q2" },
  });
  // Switch away from the newly selected person's pending decision before it arrives.
  const pending = finish;
  fireEvent.change(screen.getByLabelText("Access for"), {
    target: { value: "" },
  });
  await screen.findByText("No matching people on this page.");
  await act(async () =>
    pending(
      Response.json({
        result: {
          workspaceId: "ops",
          applicationId: "capacity",
          subjectId: "planner-1",
          action: "facts.write",
          coordinate: { Period: "Q2" },
          asOf: "2026-11-29T10:00:00Z",
          entitlement: "granted",
          operation: "allowed",
          businessState: "open",
          reason: "scope_and_planning_allow_set",
          originsComplete: true,
          origins: [],
        },
      }),
    ),
  );
  expect(screen.queryByText("Set numeric input · Allowed")).toBeNull();
  expect(screen.getByText("No matching people on this page.")).toBeVisible();
  expect(
    screen.getByRole("button", {
      name: "Choose member: Period Second quarter (Q2)",
    }),
  ).toBeVisible();
});
it("closes old results when the coordinate is cleared without reading an incomplete point", async () => {
  const base = service();
  render(
    <CoordinateAccessExplanation
      app={app}
      revision={7}
      people={people}
      activePerson="planner-1"
    />,
  );
  await point();
  await screen.findByText("Set numeric input · Blocked");
  fireEvent.change(screen.getByLabelText("Member of Period"), {
    target: { value: "" },
  });
  expect(screen.queryByLabelText("Coordinate access decision")).toBeNull();
  expect(
    screen.getByText(/Choose a member for 1 remaining dimension/),
  ).toBeVisible();
  expect(
    base.mock.calls.filter(
      ([, init]) =>
        JSON.parse(String(init.body)).program.function === explainAccess,
    ),
  ).toHaveLength(1);
});

it("keeps the chosen coordinate and answer while paging other member choices", async () => {
  const fetch = service();
  const implementation = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => {
    const { program } = JSON.parse(String(init.body));
    if (program.function === "metadata.member.list")
      return Response.json({
        result: {
          rows: program.arguments.afterMemberId
            ? [{ member_id: "Q3", name: "Third quarter", status: "Active" }]
            : [
                { member_id: "Q1", name: "First quarter", status: "Active" },
                { member_id: "Q2", name: "Second quarter", status: "Active" },
              ],
          nextAfterMemberId: program.arguments.afterMemberId ? null : "Q2",
          metadataRevision: 7,
        },
      });
    return implementation(url, init);
  });
  render(
    <CoordinateAccessExplanation
      app={app}
      revision={7}
      people={people}
      activePerson="planner-1"
    />,
  );
  await point();
  await screen.findByText("Set numeric input · Blocked");
  fireEvent.click(screen.getByRole("button", { name: "Next members" }));
  await screen.findByRole("option", { name: "Third quarter · Q3" });
  expect(screen.getByLabelText("Member of Period")).toHaveValue("Q1");
  expect(
    screen.getByRole("option", { name: "First quarter · Q1 (selected)" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Set numeric input · Blocked")).toBeVisible();
  expect(
    fetch.mock.calls.filter(
      ([, init]) =>
        JSON.parse(String(init.body)).program.function === explainAccess,
    ),
  ).toHaveLength(1);
});
it("retries a failed automatic decision only on explicit request", async () => {
  const fetch = service();
  const implementation = fetch.getMockImplementation()!;
  let failed = false;
  fetch.mockImplementation(async (url, init) => {
    const { program } = JSON.parse(String(init.body));
    if (program.function === explainAccess && !failed) {
      failed = true;
      return Response.json({ code: "UNAVAILABLE" }, { status: 503 });
    }
    return implementation(url, init);
  });
  render(
    <CoordinateAccessExplanation
      app={app}
      revision={7}
      people={people}
      activePerson="planner-1"
    />,
  );
  await point();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "unavailable or has changed",
  );
  expect(
    fetch.mock.calls.filter(
      ([, init]) =>
        JSON.parse(String(init.body)).program.function === explainAccess,
    ),
  ).toHaveLength(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Retry access decision" }),
  );
  expect(await screen.findByText("Set numeric input · Blocked")).toBeVisible();
  expect(
    fetch.mock.calls.filter(
      ([, init]) =>
        JSON.parse(String(init.body)).program.function === explainAccess,
    ),
  ).toHaveLength(2);
});
