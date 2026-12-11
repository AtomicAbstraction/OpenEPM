import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CoordinateAccessExplanation } from "./CoordinateAccessExplanation";
import {
  ResourceAccessRoster,
  SavedViewAccessReview,
  resourceAccess,
} from "./ResourceAccessRoster";

const app = {
  workspaceId: "ops",
  applicationId: "capacity",
  name: "Capacity",
  status: "Active",
};
const resource = { action: "facts.read", coordinate: { Period: "Q1" } };
const source = {
  assignmentId: "plan-north",
  assignmentRevision: 2,
  groupId: "g-north",
  roleId: "planner",
  roleRevision: 1,
  scopeId: "north",
  scopeRevision: 3,
  action: "facts.read",
};
function page(extra: Record<string, unknown> = {}) {
  return {
    ...resource,
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    collection: "people",
    coverage: "complete_in_application",
    coverageReasons: [],
    businessState: "not_applicable",
    asOf: "2026-11-25T10:00:00Z",
    nextCursor: null,
    people: [],
    groups: [],
    origins: [],
    ...extra,
  };
}
function mockService(
  read: (fn: string, args: Record<string, unknown>) => unknown,
) {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { program } = JSON.parse(String(init.body));
    const result = read(program.function, program.arguments);
    return new Response(JSON.stringify({ result }), {
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());

it("keeps the newest navigation focus when another source read begins during focus return", async () => {
  mockService((_fn, args) =>
    args.collection === "groups"
      ? page({
          collection: "groups",
          nextCursor: args.cursor ? null : "groups-two",
          groups: [
            {
              groupId: "g-north",
              groupName: "North",
              hasActiveMembers: true,
              origins: [],
              originsComplete: false,
            },
          ],
        })
      : args.collection === "origins"
        ? page({
            collection: "origins",
            groupId: "g-north",
            origins: [{ ...source, assignmentId: "latest-navigation-source" }],
          })
        : page(),
  );
  let navigated = false;
  const focusTargets: string[] = [];
  const continueNavigation = (event: FocusEvent) => {
    const label = (event.target as HTMLElement | null)?.textContent
      ?.replace(/\s+/g, " ")
      .trim();
    if (label) focusTargets.push(label);
    if (!navigated && label === "Groups with a resource grant") {
      navigated = true;
      screen
        .getByRole("button", { name: "All assignment sources for North" })
        .click();
    }
  };
  document.addEventListener("focus", continueNavigation, true);
  try {
    render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
    await screen.findByText("No matching people on this page.");
    fireEvent.click(screen.getByRole("button", { name: "Granting groups" }));
    fireEvent.click(await screen.findByRole("button", { name: "Next groups" }));
    await waitFor(() =>
      expect(focusTargets).toContain("Groups with a resource grant"),
    );
    await screen.findByText("latest-navigation-source");
    expect(navigated).toBe(true);
    await waitFor(() =>
      expect(
        screen.getByRole("heading", {
          name: "Assignment sources · North",
        }),
      ).toHaveFocus(),
    );
  } finally {
    document.removeEventListener("focus", continueNavigation, true);
  }
});

it("reads previous resource pages without mixing people, group and source positions", async () => {
  const reads: Record<string, unknown>[] = [];
  mockService((_fn, args) => {
    reads.push(args);
    if (args.collection === "groups")
      return page({
        collection: "groups",
        groups: [
          {
            groupId: "g-north",
            groupName: "North",
            hasActiveMembers: true,
            origins: [],
            originsComplete: false,
          },
        ],
        nextCursor: args.cursor ? null : "groups-two",
      });
    if (args.collection === "origins")
      return page({
        collection: "origins",
        groupId: "g-north",
        origins: [
          {
            ...source,
            assignmentId: args.cursor ? "later-source" : "first-source",
          },
        ],
        nextCursor: args.cursor ? null : "sources-two",
      });
    return page({ nextCursor: args.cursor ? null : "people-two" });
  });
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  await screen.findByText("No matching people on this page.");
  fireEvent.click(screen.getByRole("button", { name: "Granting groups" }));
  fireEvent.click(await screen.findByRole("button", { name: "Next groups" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "All assignment sources for North",
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Next assignment sources" }),
  );
  await screen.findByText("later-source");
  fireEvent.click(
    screen.getByRole("button", { name: "Previous assignment sources" }),
  );
  await screen.findByText("first-source");
  expect(reads.at(-1)?.cursor).toBeUndefined();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Assignment sources · North" }),
    ).toHaveFocus(),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Back to granting groups" }),
  );
  await screen.findByRole("button", { name: "Previous groups" });
  expect(reads.at(-1)?.cursor).toBe("groups-two");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "All assignment sources for North" }),
    ).toHaveFocus(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Previous groups" }));
  await screen.findByRole("button", { name: "Next groups" });
  expect(reads.at(-1)?.cursor).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "People" }));
  await screen.findByText("No matching people on this page.");
  expect(reads.at(-1)?.cursor).toBe("people-two");
  fireEvent.click(screen.getByRole("button", { name: "Previous people" }));
  await screen.findByRole("button", { name: "Next people" });
  expect(reads.at(-1)?.cursor).toBeUndefined();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "People with access" }),
    ).toHaveFocus(),
  );
});

it.each([false, true])(
  "gives keyboard return a destination when the source button is gone (group absent: %s)",
  async (absent) => {
    let returned = false;
    mockService((_fn, args) => {
      if (args.collection === "groups")
        return page({
          collection: "groups",
          groups:
            returned && absent
              ? []
              : [
                  {
                    groupId: "g-north",
                    groupName: "North",
                    hasActiveMembers: true,
                    origins: [],
                    originsComplete: returned,
                  },
                ],
        });
      if (args.collection === "origins") {
        returned = true;
        return page({
          collection: "origins",
          groupId: "g-north",
          origins: [source],
        });
      }
      return page();
    });
    render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
    await screen.findByText("No matching people on this page.");
    fireEvent.click(screen.getByRole("button", { name: "Granting groups" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "All assignment sources for North",
      }),
    );
    await screen.findByText("plan-north");
    fireEvent.click(
      screen.getByRole("button", { name: "Back to granting groups" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Groups with a resource grant" }),
      ).toHaveFocus(),
    );
  },
);

it("reads a previous saved-view page within the same collection and returns focus to its choices", async () => {
  const reads: Record<string, unknown>[] = [];
  mockService((fn, args) => {
    expect(fn).toBe("grid.definition.list");
    reads.push(args);
    return {
      grids: [
        {
          gridId: args.afterGridId ? "press" : "allocation",
          name: args.afterGridId ? "Press capacity" : "Allocation",
        },
      ],
      nextAfterGridId: args.afterGridId ? null : "allocation",
      collectionToken: "b".repeat(64),
    };
  });
  render(<SavedViewAccessReview app={app} revision={7} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Next saved views" }),
  );
  await screen.findByRole("option", { name: "Press capacity · press" });
  fireEvent.click(screen.getByRole("button", { name: "Previous saved views" }));
  await screen.findByRole("option", { name: "Allocation · allocation" });
  expect(reads).toEqual([
    { limit: 25 },
    {
      limit: 25,
      afterGridId: "allocation",
      expectedCollectionToken: "b".repeat(64),
    },
    { limit: 25, expectedCollectionToken: "b".repeat(64) },
  ]);
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Saved view" })).toHaveFocus(),
  );
});

it("restarts saved-view navigation after the collection changes while returning to an earlier page", async () => {
  const reads: Record<string, unknown>[] = [];
  let changed = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      reads.push(args);
      if (changed && args.expectedCollectionToken)
        return Response.json(
          { code: "SAVED_GRID_LIST_STALE" },
          { status: 409 },
        );
      return Response.json({
        result: {
          grids: [
            {
              gridId: changed
                ? "current"
                : args.afterGridId
                  ? "press"
                  : "allocation",
              name: changed
                ? "Current view"
                : args.afterGridId
                  ? "Press"
                  : "Allocation",
            },
          ],
          nextAfterGridId: args.afterGridId || changed ? null : "allocation",
          collectionToken: (changed ? "c" : "b").repeat(64),
        },
      });
    }),
  );
  render(<SavedViewAccessReview app={app} revision={7} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Next saved views" }),
  );
  await screen.findByRole("option", { name: "Press · press" });
  changed = true;
  fireEvent.click(screen.getByRole("button", { name: "Previous saved views" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
  expect(screen.queryByRole("combobox", { name: "Saved view" })).toBeNull();
  expect(reads).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Retry saved views" }));
  await screen.findByRole("option", { name: "Current view · current" });
  expect(reads).toHaveLength(4);
  expect(reads.at(-1)).toEqual({ limit: 25 });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Saved view" })).toHaveFocus(),
  );
  expect(
    screen.queryByRole("button", { name: "Previous saved views" }),
  ).toBeNull();
});

it("recovers an expired later-page cursor by reading the first current page", async () => {
  const reads: Record<string, unknown>[] = [];
  let expired = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      reads.push(args);
      if (expired && args.cursor)
        return Response.json(
          { code: "APPLICATION_RESOURCE_ACCESS_CURSOR_STALE" },
          { status: 409 },
        );
      return Response.json({
        result: page({
          nextCursor: args.cursor ? null : "later-page",
          people: [
            {
              subjectId: "planner",
              displayName: expired
                ? "Current planner"
                : args.cursor
                  ? "Later planner"
                  : "First planner",
              username: "planner",
              grantingGroupIds: ["g-north"],
              entryGroupIds: ["g-entry"],
            },
          ],
        }),
      });
    }),
  );
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  await screen.findByText("Later planner");
  expired = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh access results" }),
  );
  await screen.findByRole("alert");
  expect(screen.queryByText("Later planner")).toBeNull();
  expect(reads).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Retry access results" }));
  await waitFor(() => expect(reads).toHaveLength(4));
  expect(reads.at(-1)).toEqual({
    ...resource,
    collection: "people",
    limit: 25,
    expectedMetadataRevision: 7,
  });
  expect(await screen.findByText("Current planner")).toBeVisible();
});

it("restarts expired assignment sources and clears the expired granting-group return cursor", async () => {
  const reads: Record<string, unknown>[] = [];
  let expired = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      reads.push(args);
      if (expired && args.cursor)
        return Response.json(
          { code: "APPLICATION_RESOURCE_ACCESS_CURSOR_STALE" },
          { status: 409 },
        );
      if (args.collection === "groups")
        return Response.json({
          result: page({
            collection: "groups",
            groups: args.cursor
              ? [
                  {
                    groupId: "g-north",
                    groupName: "North",
                    hasActiveMembers: true,
                    origins: [],
                    originsComplete: false,
                  },
                ]
              : [],
            nextCursor: args.cursor ? null : "groups-two",
          }),
        });
      if (args.collection === "origins")
        return Response.json({
          result: page({
            collection: "origins",
            groupId: "g-north",
            origins: [
              {
                ...source,
                assignmentId: args.cursor
                  ? "later-source"
                  : expired
                    ? "current-source"
                    : "first-source",
              },
            ],
            nextCursor: args.cursor ? null : "sources-two",
          }),
        });
      return Response.json({ result: page() });
    }),
  );
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  await screen.findByText("No matching people on this page.");
  fireEvent.click(screen.getByRole("button", { name: "Granting groups" }));
  fireEvent.click(await screen.findByRole("button", { name: "Next groups" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "All assignment sources for North",
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Next assignment sources" }),
  );
  await screen.findByText("later-source");
  expired = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh access results" }),
  );
  await screen.findByRole("alert");
  expect(screen.queryByText("later-source")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry access results" }));
  await screen.findByText("current-source");
  expect(reads.at(-1)).toEqual({
    ...resource,
    collection: "origins",
    groupId: "g-north",
    expectedMetadataRevision: 7,
    limit: 25,
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Back to granting groups" }),
  );
  await screen.findByRole("button", { name: "Next groups" });
  expect(reads.at(-1)).toEqual({
    ...resource,
    collection: "groups",
    expectedMetadataRevision: 7,
    limit: 25,
  });
});

it("keeps a later page for explicit retry after a temporary service failure", async () => {
  const reads: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      reads.push(args);
      if (reads.length === 3)
        return Response.json({ code: "UNAVAILABLE" }, { status: 503 });
      return Response.json({
        result: page({ nextCursor: args.cursor ? null : "people-two" }),
      });
    }),
  );
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  await screen.findByText("No matching people on this page.");
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh access results" }),
  );
  await screen.findByRole("alert");
  expect(reads).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Retry access results" }));
  await screen.findByText("No matching people on this page.");
  expect(reads).toHaveLength(4);
  expect(reads.at(-1)).toEqual({
    ...resource,
    collection: "people",
    cursor: "people-two",
    expectedMetadataRevision: 7,
    limit: 25,
  });
});

it.each(["locked", "workflow_role_unbound", "per_assignment"])(
  "reviews the selected coordinate and its independent sources under %s",
  async (businessState) => {
    mockService((fn, args) => {
      if (fn === "metadata.dimension.list")
        return {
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
      if (fn === "metadata.member.list")
        return {
          rows: [{ member_id: "Q1", name: "First quarter", status: "Active" }],
          metadataRevision: 7,
          nextAfterMemberId: null,
        };
      expect(fn).toBe(resourceAccess);
      expect(args).toEqual({
        ...resource,
        action: "facts.write",
        collection: "people",
        expectedMetadataRevision: 7,
        limit: 25,
      });
      return page({
        action: "facts.write",
        businessState,
        people: [
          {
            subjectId: "user-a",
            displayName: "Alex",
            username: "alex",
            grantingGroupIds: ["g-north", "g-other"],
            entryGroupIds: ["g-entry"],
            ...(businessState === "per_assignment"
              ? { businessState: "open" }
              : {}),
          },
          ...(businessState === "per_assignment"
            ? [
                {
                  subjectId: "user-b",
                  displayName: "Sam",
                  username: "sam",
                  grantingGroupIds: ["g-other"],
                  entryGroupIds: ["g-entry"],
                  businessState: "workflow_role_unbound",
                },
              ]
            : []),
        ],
      });
    });
    render(
      <CoordinateAccessExplanation
        app={app}
        revision={7}
        people={[]}
        canReviewResource
        canExplainPerson={false}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Choose member: Period/ }),
    );
    fireEvent.change(await screen.findByLabelText("Member of Period"), {
      target: { value: "Q1" },
    });
    expect(screen.queryByLabelText("Person to inspect")).toBeNull();
    expect(await screen.findByText("Alex")).toBeTruthy();
    const alex = screen.getByText("Alex").closest("tr")!;
    expect(within(alex).getByText("g-north")).toBeVisible();
    expect(within(alex).getByText("g-other")).toBeVisible();
    expect(within(alex).getByText("g-entry")).toBeVisible();
    expect(
      screen.getByRole("columnheader", { name: "Resource grant groups" }),
    ).toBeVisible();
    expect(
      screen.getByRole("columnheader", { name: "Application entry groups" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        businessState === "locked"
          ? /planning lock currently prevents/
          : businessState === "per_assignment"
            ? /depends on the planning duties/
            : /active planning policy requires a verified workflow role/,
      ),
    ).toBeTruthy();
    if (businessState === "per_assignment") {
      expect(
        screen.getByText("Planning allows Set").closest("tr"),
      ).toHaveTextContent("Alex");
      expect(
        screen
          .getByText("No matching assignment supplies a planning duty")
          .closest("tr"),
      ).toHaveTextContent("Sam");
    }
  },
);

it("distinguishes an empty granting group and pages its assignment sources within the selected resource", async () => {
  mockService((fn, args) => {
    expect(fn).toBe(resourceAccess);
    if (args.collection === "people") return page();
    if (args.collection === "groups")
      return page({
        collection: "groups",
        coverage: "partial",
        coverageReasons: ["directory_identity_unresolved"],
        groups: [
          {
            groupId: "g-north",
            groupName: "North",
            hasActiveMembers: false,
            origins: [source],
            originsComplete: false,
          },
        ],
      });
    expect(args.groupId).toBe("g-north");
    return page({
      collection: "origins",
      groupId: "g-north",
      origins: [
        {
          ...source,
          assignmentId: args.cursor ? "later-grant" : "first-grant",
        },
      ],
      nextCursor: args.cursor ? null : "page-2",
    });
  });
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  fireEvent.click(screen.getByRole("button", { name: "Granting groups" }));
  expect(await screen.findByText("No active members recorded")).toBeTruthy();
  expect(screen.getByText(/Directory evidence is incomplete/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "All assignment sources for North" }),
  );
  expect(await screen.findByText("first-grant")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Next assignment sources" }),
  );
  expect(await screen.findByText("later-grant")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Back to granting groups" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "All assignment sources for North",
      }),
    ).toHaveFocus(),
  );
});

it("uses the caller's visible saved view pages and rejects a result for a different object", async () => {
  mockService((fn, args) => {
    if (fn === "grid.definition.list") {
      if (args.afterGridId) {
        expect(args.expectedCollectionToken).toBe("b".repeat(64));
        return {
          grids: [{ gridId: "press", name: "Press capacity" }],
          nextAfterGridId: null,
          collectionToken: "b".repeat(64),
        };
      }
      return {
        grids: [{ gridId: "allocation", name: "Allocation" }],
        nextAfterGridId: "allocation",
        collectionToken: "b".repeat(64),
      };
    }
    expect(fn).toBe(resourceAccess);
    expect(args).toEqual({
      collection: "people",
      limit: 25,
      action: "views.read",
      savedViewId: "press",
      expectedMetadataRevision: 7,
    });
    return page({
      action: "views.read",
      coordinate: undefined,
      savedViewId: "wrong",
      people: [
        {
          subjectId: "hidden",
          username: null,
          displayName: "Outside object",
          grantingGroupIds: ["g-north"],
          entryGroupIds: ["g-north"],
        },
      ],
    });
  });
  render(<SavedViewAccessReview app={app} revision={7} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Next saved views" }),
  );
  await screen.findByRole("option", { name: "Press capacity · press" });
  fireEvent.change(screen.getByLabelText("Saved view"), {
    target: { value: "press" },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "unavailable or has changed",
  );
  expect(screen.queryByText("Outside object")).toBeNull();
});

it("withdraws a prior resource on scope change and ignores its late response", async () => {
  let finish!: (r: Response) => void;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    if (args.coordinate.Period === "Q1")
      return new Promise<Response>((r) => {
        finish = r;
      });
    return Response.json({
      result: page({
        coordinate: { Period: "Q2" },
        people: [
          {
            subjectId: "q2-person",
            displayName: "Second quarter planner",
            username: null,
            grantingGroupIds: ["g2"],
            entryGroupIds: ["entry"],
          },
        ],
      }),
    });
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <ResourceAccessRoster app={app} revision={7} resource={resource} />,
  );
  const oldSignal = fetch.mock.calls[0][1].signal!;
  view.rerender(
    <ResourceAccessRoster
      app={app}
      revision={7}
      resource={{ action: "facts.read", coordinate: { Period: "Q2" } }}
    />,
  );
  expect(oldSignal.aborted).toBe(true);
  expect(await screen.findByText("Second quarter planner")).toBeVisible();
  await act(async () =>
    finish(
      Response.json({
        result: page({
          people: [
            {
              subjectId: "old",
              displayName: "Old resource person",
              username: null,
              grantingGroupIds: ["old"],
              entryGroupIds: ["old"],
            },
          ],
        }),
      }),
    ),
  );
  expect(screen.queryByText("Old resource person")).toBeNull();
  expect(screen.getByText("Second quarter planner")).toBeVisible();
});
it("returns to the exact group page after reading independent assignment pages", async () => {
  const reads: Record<string, unknown>[] = [];
  mockService((_fn, args) => {
    reads.push(args);
    if (args.collection === "people") return page();
    if (args.collection === "groups")
      return page({
        collection: "groups",
        groups: args.cursor
          ? [
              {
                groupId: "g-north",
                groupName: "North",
                hasActiveMembers: true,
                origins: [],
                originsComplete: false,
              },
            ]
          : [],
        nextCursor: args.cursor ? null : "groups-two",
      });
    return page({
      collection: "origins",
      groupId: "g-north",
      origins: [
        {
          ...source,
          assignmentId: args.cursor ? "second" : "first",
          scopeId: args.cursor ? "south" : "north",
        },
      ],
      nextCursor: args.cursor ? null : "origins-two",
    });
  });
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  await screen.findByText("No matching people on this page.");
  fireEvent.click(screen.getByRole("button", { name: "Granting groups" }));
  fireEvent.click(await screen.findByRole("button", { name: "Next groups" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "All assignment sources for North",
    }),
  );
  expect(await screen.findByText("first")).toBeVisible();
  expect(screen.getByText("first").closest("tr")).toHaveTextContent("north");
  fireEvent.click(
    screen.getByRole("button", { name: "Next assignment sources" }),
  );
  expect(await screen.findByText("second")).toBeVisible();
  expect(screen.queryByText("first")).toBeNull();
  expect(screen.getByText("second").closest("tr")).toHaveTextContent("south");
  fireEvent.click(
    screen.getByRole("button", { name: "Back to granting groups" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "All assignment sources for North",
      }),
    ).toHaveFocus(),
  );
  expect(reads.at(-1)).toEqual({
    ...resource,
    collection: "groups",
    limit: 25,
    expectedMetadataRevision: 7,
    cursor: "groups-two",
  });
});
it("offers an explicit retry after the automatic read fails without issuing a read loop", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ code: "UNAVAILABLE" }, { status: 503 }),
    )
    .mockResolvedValue(Response.json({ result: page() }));
  vi.stubGlobal("fetch", fetch);
  render(<ResourceAccessRoster app={app} revision={7} resource={resource} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Retry");
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry access results" }));
  expect(
    await screen.findByText("No matching people on this page."),
  ).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(2);
});
