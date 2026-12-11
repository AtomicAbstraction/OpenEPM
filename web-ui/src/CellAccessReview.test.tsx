import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CellAccessReview } from "./CellAccessReview";
import { resourceAccess } from "./ResourceAccessRoster";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "ops",
  applicationId: "forecast",
  name: "Forecast",
  status: "Active",
};
const coordinate = {
  Account: "Revenue",
  Entity: "North",
  Year: "2026",
  Period: "Q1",
  View: "Periodic",
  Value: "USD",
  Scenario: "WorkingPlan",
  DataType: "Amount",
};
const dimensions = Object.keys(coordinate).map((dimension_id) => ({
  dimension_id,
  name: dimension_id,
  model_role: dimension_id,
  status: "Active",
}));
const catalog: ApplicationCatalog = {
  applicationAccess: {
    issuer: "fixture",
    subjectId: "admin",
    role: "Editor",
    workspaceAdministrator: true,
  },
  enabledCapabilities: [],
  functions: { [resourceAccess]: {} },
  revisions: { metadata: 7, data: 9, policy: 3, security: 4, commit: 12 },
};
const props = { app, catalog, coordinate, dimensions, metadataRevision: 7 };
function response(body: any, name = "Regional planner") {
  return new Response(
    JSON.stringify({
      result: {
        workspaceId: body.workspaceId,
        applicationId: body.applicationId,
        ...body.program.arguments,
        coverage: "complete_in_application",
        coverageReasons: [],
        businessState:
          body.program.arguments.action === "facts.read"
            ? "not_applicable"
            : "open",
        asOf: "2026-11-30T04:00:00Z",
        nextCursor: null,
        people: [
          {
            subjectId: "planner",
            username: "planner@example.test",
            displayName: name,
            grantingGroupIds: ["regional"],
            entryGroupIds: ["regional"],
          },
        ],
        groups: [],
        origins: [],
      },
    }),
  );
}
function open() {
  fireEvent.click(screen.getByRole("button", { name: "Access" }));
}
afterEach(() => vi.unstubAllGlobals());

it("reviews the exact selected point on request, then switches the existing read action without an effect", async () => {
  const fetch = vi.fn(async (_url, init) =>
    response(JSON.parse(String(init.body))),
  );
  vi.stubGlobal("fetch", fetch);
  render(<CellAccessReview {...props} />);
  expect(fetch).not.toHaveBeenCalled();
  open();
  await screen.findByText("Regional planner");
  expect(fetch.mock.calls[0][0]).toBe("/api/security");
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
    workspaceId: "ops",
    applicationId: "forecast",
    program: {
      languageVersion: 2,
      function: resourceAccess,
      arguments: {
        action: "facts.read",
        coordinate,
        collection: "people",
        limit: 25,
        expectedMetadataRevision: 7,
      },
    },
  });
  fireEvent.change(screen.getByLabelText("Access action"), {
    target: { value: "facts.write" },
  });
  await screen.findByText("Planning currently allows a numeric Set.");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(
    fetch.mock.calls.map(
      ([, init]) => JSON.parse(String(init.body)).program.arguments.action,
    ),
  ).toEqual(["facts.read", "facts.write"]);
});

it.each([
  "application",
  "policy",
  "subject",
  "metadata",
  "permission",
] as const)(
  "withdraws the old view and aborts its late result when %s changes",
  async (kind) => {
    let finish!: (r: Response) => void;
    let oldBody: any;
    let signal: AbortSignal;
    const fetch = vi.fn((_url, init) => {
      oldBody = JSON.parse(String(init.body));
      signal = init.signal;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    vi.stubGlobal("fetch", fetch);
    const view = render(<CellAccessReview {...props} />);
    open();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const next = {
      ...props,
      app: kind === "application" ? { ...app, applicationId: "close" } : app,
      catalog: {
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          subjectId: kind === "subject" ? "another-admin" : "admin",
        },
        functions: kind === "permission" ? {} : catalog.functions,
        revisions: {
          ...catalog.revisions,
          policy: kind === "policy" ? 4 : 3,
          metadata: kind === "metadata" ? 8 : 7,
        },
      },
    };
    view.rerender(<CellAccessReview {...next} />);
    expect(signal!.aborted).toBe(true);
    await act(async () => finish(response(oldBody, "Old private result")));
    expect(screen.queryByText("Old private result")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Resource access roster" }),
    ).toBeNull();
    if (kind === "application") {
      open();
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
      expect(
        JSON.parse(String(fetch.mock.calls[1][1].body)).applicationId,
      ).toBe("close");
    }
  },
);

it("cancels a collapsed review and reads again on reopening", async () => {
  const pending: Array<{
    body: any;
    signal: AbortSignal;
    finish: (r: Response) => void;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, init) =>
        new Promise<Response>((finish) =>
          pending.push({
            body: JSON.parse(String(init.body)),
            signal: init.signal,
            finish,
          }),
        ),
    ),
  );
  render(<CellAccessReview {...props} />);
  open();
  await waitFor(() => expect(pending).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Cell details" }));
  expect(pending[0].signal.aborted).toBe(true);
  await act(async () =>
    pending[0].finish(response(pending[0].body, "Closed result")),
  );
  expect(screen.queryByText("Closed result")).toBeNull();
  open();
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => pending[1].finish(response(pending[1].body)));
  await screen.findByText("Regional planner");
});

it.each<Record<string, string>>([
  { ...coordinate, Extra: "unexpected" },
  { Account: "Revenue" },
  {},
])(
  "does not offer access inspection for an incomplete or different coordinate",
  (point) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<CellAccessReview {...props} coordinate={point} />);
    expect(screen.queryByRole("button", { name: "Access" })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  },
);
