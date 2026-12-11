import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EffectiveApplicationAccess } from "./EffectiveApplicationAccess";
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "operations",
  applicationId: "capacity",
  name: "Capacity",
  status: "Active",
};
const program = "security.application.effective-access.list";
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Assigned",
    authorizationModel: "group_assignments",
    roles: ["Access Reviewer"],
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  functions: { [program]: {} },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const person = {
  subjectId: "person-one",
  displayName: "Example Planner",
  username: "eplanner",
  directoryStatus: "Active",
  admitted: true,
  applicationRole: null,
  workspaceAdministrator: null,
  originsComplete: true,
  origins: [
    {
      kind: "application_group",
      groupId: "night-team",
      groupName: "Night Team",
      role: "contributor",
      roleName: "Capacity Contributor",
      privileges: [
        {
          action: "facts.write",
          scopeId: "night-shift",
          scopeKind: "dimension_tags",
          selector: { Shift: ["Night"], Machine: ["Press"] },
        },
      ],
      readTags: {},
      writeTags: {},
      rulePermissions: null,
    },
  ],
};
const report = {
  workspaceId: app.workspaceId,
  applicationId: app.applicationId,
  authorizationMode: "group_assignments",
  coverage: "complete_in_application",
  coverageReasons: [],
  asOf: "2026-11-25T08:00:00Z",
  people: [person],
  nextCursor: null,
};
function reply(value: unknown) {
  return new Response(JSON.stringify({ result: value }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => vi.unstubAllGlobals());

it("shows each resource once without merging selectors, origins or action-specific duties", async () => {
  const scope = {
    scopeId: "night-shift",
    scopeName: "Production planning",
    scopeKind: "dimension_tags",
    selector: { Shift: ["Night"], Machine: ["Press"] },
  };
  const origin = {
    ...person.origins[0],
    assignmentId: "night-access",
    privileges: [
      { ...scope, action: "facts.read" },
      { ...scope, action: "facts.write", workflowDuties: ["prepare"] },
      { ...scope, action: "facts.write", workflowDuties: [] },
      { ...scope, action: "facts.read", selector: { Shift: ["Day"] } },
      {
        ...scope,
        action: "views.run",
        scopeKind: "exact_object",
        selector: { objectType: "saved_view", objectId: "production" },
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      reply({
        ...report,
        people: [
          {
            ...person,
            origins: [
              origin,
              {
                ...origin,
                assignmentId: "second-access",
                groupName: "Second team",
                privileges: [origin.privileges[0]],
              },
            ],
          },
        ],
      }),
    ),
  );
  const open = vi.fn();
  render(
    <EffectiveApplicationAccess
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "security.application.authorization.read": {},
        },
      }}
      targetSubjectId={person.subjectId}
      onOpenAssignment={open}
    />,
  );
  await screen.findByRole("heading", { name: "Example Planner" });
  const sources = document.querySelectorAll(".access-origin");
  expect(sources).toHaveLength(2);
  const resources = sources[0].querySelectorAll(
    ".access-origin-privileges > div",
  );
  expect(resources).toHaveLength(3);
  expect(resources[0].querySelector("dt")).toHaveTextContent(
    "Production planning · Shift: Night · Machine: Press (night-shift)",
  );
  const permissions = within(resources[0] as HTMLElement).getAllByRole(
    "listitem",
  );
  expect(permissions).toHaveLength(3);
  expect(permissions[0]).toHaveTextContent("Read planning data");
  expect(permissions[0]).not.toHaveTextContent("Linked planning duties");
  expect(permissions[1]).toHaveTextContent(
    "Write planning dataLinked planning duties · prepare",
  );
  expect(permissions[2]).toHaveTextContent(
    "Write planning dataLinked planning duties · none",
  );
  expect(resources[1]).toHaveTextContent("Shift: Day");
  expect(resources[2]).toHaveTextContent("saved_view · production");
  expect(
    within(sources[1] as HTMLElement).getAllByRole("listitem"),
  ).toHaveLength(1);
  fireEvent.click(
    within(sources[1] as HTMLElement).getByRole("button", {
      name: "Open assignment",
    }),
  );
  expect(open).toHaveBeenCalledWith("second-access", person.subjectId);
  expect(document.querySelector(".access-origin details")).toBeNull();
});

it("reads previous people and assignment pages without mixing their cursors", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    return reply({
      ...report,
      nextCursor: args.cursor
        ? null
        : args.subjectId
          ? "sources-2"
          : "people-2",
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  await screen.findByRole("button", { name: "Example Planner" });
  fireEvent.click(screen.getByRole("button", { name: "Previous people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Example Planner" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Next assignment sources" }),
  );
  await screen.findByRole("heading", { name: "Example Planner" });
  fireEvent.click(
    screen.getByRole("button", { name: "Previous assignment sources" }),
  );
  await screen.findByRole("button", { name: "Next assignment sources" });
  expect(
    fetch.mock.calls.map(
      ([, init]) => JSON.parse(String(init.body)).program.arguments,
    ),
  ).toEqual([
    { limit: 25 },
    { cursor: "people-2", limit: 25 },
    { limit: 25 },
    { subjectId: person.subjectId, limit: 25 },
    { subjectId: person.subjectId, cursor: "sources-2", limit: 25 },
    { subjectId: person.subjectId, limit: 25 },
  ]);
});

it("returns to the current people page after an assignment round trip with fresh reads", async () => {
  const later = {
    ...person,
    subjectId: "later-person",
    displayName: "Later Planner",
    origins: [{ ...person.origins[0], assignmentId: "later-assignment" }],
  };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    return reply({
      ...report,
      people: [args.cursor || args.subjectId ? later : person],
      nextCursor: args.cursor || args.subjectId ? null : "people-2",
    });
  });
  vi.stubGlobal("fetch", fetch);
  const navigate = vi.fn(),
    open = vi.fn();
  const props = {
    app,
    catalog: {
      ...catalog,
      functions: {
        ...catalog.functions,
        "security.application.authorization.read": {},
      },
    },
    onNavigatePerson: navigate,
    onOpenAssignment: open,
  };
  const tree = (visible: boolean, targetSubjectId?: string) => (
    <ViewMemoryProvider identity="reviewer">
      {visible && (
        <EffectiveApplicationAccess
          {...props}
          targetSubjectId={targetSubjectId}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree(true));
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  fireEvent.click(await screen.findByRole("button", { name: "Later Planner" }));
  expect(navigate).toHaveBeenLastCalledWith(later.subjectId);
  view.rerender(tree(true, later.subjectId));
  fireEvent.click(
    await screen.findByRole("button", { name: "Open assignment" }),
  );
  expect(open).toHaveBeenCalledWith("later-assignment", later.subjectId);
  view.rerender(tree(false));
  view.rerender(tree(true, later.subjectId));
  await screen.findByRole("heading", { name: "Later Planner" });
  fireEvent.click(screen.getByRole("button", { name: "Return to people" }));
  expect(navigate).toHaveBeenLastCalledWith();
  view.rerender(tree(true));
  await screen.findByRole("heading", { name: "Application roster" });
  expect(screen.getByRole("button", { name: "Later Planner" })).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Example Planner" })).toBeNull();
  expect(
    JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).program.arguments,
  ).toEqual({ cursor: "people-2", limit: 25 });
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("restores a person's source page across assignment navigation without carrying it to another person", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    return reply({
      ...report,
      people: [{ ...person, subjectId: args.subjectId }],
      nextCursor: args.cursor ? null : "sources-2",
    });
  });
  vi.stubGlobal("fetch", fetch);
  const tree = (subjectId?: string) => (
    <ViewMemoryProvider identity="reviewer">
      {subjectId && (
        <EffectiveApplicationAccess
          app={app}
          catalog={catalog}
          targetSubjectId={subjectId}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree(person.subjectId));
  fireEvent.click(
    await screen.findByRole("button", { name: "Next assignment sources" }),
  );
  await screen.findByRole("heading", { name: person.displayName });
  view.rerender(tree());
  view.rerender(tree(person.subjectId));
  await screen.findByRole("heading", { name: person.displayName });
  expect(
    JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).program.arguments,
  ).toEqual({ subjectId: person.subjectId, cursor: "sources-2", limit: 25 });
  expect(
    screen.getByRole("button", { name: "Previous assignment sources" }),
  ).toBeEnabled();
  view.rerender(tree("another-person"));
  await screen.findByRole("heading", { name: person.displayName });
  expect(
    JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).program.arguments,
  ).toEqual({ subjectId: "another-person", limit: 25 });
  expect(
    screen.getByRole("button", { name: "Previous assignment sources" }),
  ).toBeDisabled();
});

it.each(["security", "policy", "metadata"] as const)(
  "withdraws retained cursors when %s changes",
  async (revision) => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      return reply({ ...report, nextCursor: args.cursor ? null : "people-2" });
    });
    vi.stubGlobal("fetch", fetch);
    const tree = (current: ApplicationCatalog) => (
      <ViewMemoryProvider identity="reviewer">
        <EffectiveApplicationAccess app={app} catalog={current} />
      </ViewMemoryProvider>
    );
    const view = render(tree(catalog));
    fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
    await screen.findByRole("button", { name: person.displayName });
    view.rerender(
      tree({ ...catalog, revisions: { ...catalog.revisions, [revision]: 2 } }),
    );
    await screen.findByRole("button", { name: person.displayName });
    expect(
      JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).program.arguments,
    ).toEqual({ limit: 25 });
    expect(
      screen.getByRole("button", { name: "Previous people" }),
    ).toBeDisabled();
  },
);

it("drops stale cursors and starts the next search from current access", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    return args.cursor
      ? Response.json(
          { code: "EFFECTIVE_ACCESS_CURSOR_STALE" },
          { status: 409 },
        )
      : reply({ ...report, nextCursor: args.query ? null : "people-2" });
  });
  vi.stubGlobal("fetch", fetch);
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Access changed");
  expect(screen.queryByRole("button", { name: person.displayName })).toBeNull();
  expect(screen.queryByRole("navigation", { name: "People pages" })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Current" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find person" }));
  await screen.findByRole("button", { name: person.displayName });
  expect(
    JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).program.arguments,
  ).toEqual({ query: "Current", limit: 25 });
});

it("starts a changed query from its first page and does not revive the previous roster", async () => {
  let finishOld!: (response: Response) => void;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    if (args.cursor)
      return new Promise<Response>((resolve) => {
        finishOld = resolve;
      });
    return reply({
      ...report,
      people: [{ ...person, displayName: args.query || person.displayName }],
      nextCursor: args.query ? null : "people-2",
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "New Planner" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find person" }));
  await screen.findByRole("button", { name: "New Planner" });
  await act(async () => finishOld(reply(report)));
  expect(screen.getByRole("button", { name: "New Planner" })).toBeVisible();
  expect(screen.queryByRole("button", { name: person.displayName })).toBeNull();
  expect(screen.queryByRole("navigation", { name: "People pages" })).toBeNull();
  expect(
    JSON.parse(String(fetch.mock.calls.at(-1)![1].body)).program.arguments,
  ).toEqual({ query: "New Planner", limit: 25 });
});

it("reads an explicit person and opens only the exact native application assignment", async () => {
  const current = {
    ...person,
    origins: [{ ...person.origins[0], assignmentId: "grant-one" }],
  };
  const fetch = vi.fn(async (_path: RequestInfo | URL, _init?: RequestInit) =>
    reply({ ...report, people: [current] }),
  );
  vi.stubGlobal("fetch", fetch);
  const open = vi.fn(),
    navigate = vi.fn();
  const props = {
    app,
    catalog: {
      ...catalog,
      functions: {
        ...catalog.functions,
        "security.application.authorization.read": {},
      },
    },
    targetSubjectId: person.subjectId,
    onOpenAssignment: open,
    onNavigatePerson: navigate,
  };
  const view = render(<EffectiveApplicationAccess {...props} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open assignment" }),
  );
  expect(open).toHaveBeenCalledWith("grant-one", person.subjectId);
  expect(
    JSON.parse(String(fetch.mock.calls[0][1]?.body)).program.arguments,
  ).toEqual({ subjectId: person.subjectId, limit: 25 });
  fireEvent.click(screen.getByRole("button", { name: "Return to people" }));
  expect(navigate).toHaveBeenCalledWith();
  view.rerender(
    <EffectiveApplicationAccess {...props} targetSubjectId="another-person" />,
  );
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(
    JSON.parse(String(fetch.mock.calls[1][1]?.body)).program.arguments
      .subjectId,
  ).toBe("another-person");
  expect(await screen.findByRole("alert")).toHaveTextContent("unavailable");
  expect(
    screen.queryByRole("button", { name: "Open assignment" }),
  ).not.toBeInTheDocument();
});

it.each(["no read capability", "workspace origin", "missing assignment"])(
  "does not offer an assignment link for %s",
  async (reason) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        reply({
          ...report,
          people: [
            {
              ...person,
              origins: [
                {
                  ...person.origins[0],
                  kind:
                    reason === "workspace origin"
                      ? "workspace_group"
                      : "application_group",
                  assignmentId:
                    reason === "missing assignment" ? null : "grant-one",
                },
              ],
            },
          ],
        }),
      ),
    );
    render(
      <EffectiveApplicationAccess
        app={app}
        catalog={
          reason === "no read capability"
            ? catalog
            : {
                ...catalog,
                functions: {
                  ...catalog.functions,
                  "security.application.authorization.read": {},
                },
              }
        }
        targetSubjectId={person.subjectId}
        onOpenAssignment={vi.fn()}
      />,
    );
    await screen.findByRole("heading", { name: person.displayName });
    expect(
      screen.queryByRole("button", { name: "Open assignment" }),
    ).not.toBeInTheDocument();
  },
);

it("finds named people in this application and reads their scoped assignments from the governed read", async () => {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("/api/security");
    const request = JSON.parse(String(init.body));
    expect(request).toMatchObject({
      workspaceId: "operations",
      applicationId: "capacity",
      program: { languageVersion: 2, function: program },
    });
    return reply(report);
  });
  vi.stubGlobal("fetch", fetch);
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(
    JSON.parse(String(fetch.mock.calls[0][1].body)).program.arguments,
  ).toEqual({ limit: 25 });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Name or username" }),
    { target: { value: "  Planner " } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Find person" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Example Planner" }),
  );
  expect(
    await screen.findByText("Application group assignment · Night Team"),
  ).toBeVisible();
  expect(screen.getByText("Capacity Contributor")).toBeVisible();
  expect(screen.getByText("Write planning data")).toBeVisible();
  expect(screen.getByText(/Shift: Night.*Machine: Press/)).toBeVisible();
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Example Planner" }),
    ).toHaveFocus(),
  );
  const params = fetch.mock.calls.map(
    ([, init]) => JSON.parse(String(init.body)).program.arguments,
  );
  expect(params).toEqual([
    { limit: 25 },
    { query: "Planner", limit: 25 },
    { subjectId: "person-one", limit: 25 },
  ]);
});

it("pages roster and person sources with their separate cursor and filter contexts", async () => {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    return reply({
      ...report,
      nextCursor: args.cursor
        ? null
        : args.subjectId
          ? "more-sources"
          : "more-people",
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Example" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find person" }));
  fireEvent.click(await screen.findByRole("button", { name: "Next people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Example Planner" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Next assignment sources" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Return to people" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Application roster" }),
  ).toBeVisible();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Example Planner" }),
    ).toHaveFocus(),
  );
  expect(
    fetch.mock.calls.map(
      ([, init]) => JSON.parse(String(init.body)).program.arguments,
    ),
  ).toEqual([
    { limit: 25 },
    { query: "Example", limit: 25 },
    { query: "Example", cursor: "more-people", limit: 25 },
    { subjectId: "person-one", limit: 25 },
    { subjectId: "person-one", cursor: "more-sources", limit: 25 },
    { query: "Example", cursor: "more-people", limit: 25 },
  ]);
});

it("shows incomplete directory evidence separately from a confirmed empty report", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      reply({
        ...report,
        people: [],
        coverage: "partial",
        coverageReasons: ["unresolved_directory_identities"],
      }),
    ),
  );
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  expect(
    await screen.findByText(/Partial coverage in this application/),
  ).toBeVisible();
  expect(screen.getByText(/available information/)).toBeVisible();
  expect(
    screen.queryByText("No matching access was found in this application."),
  ).toBeNull();
});

it("keeps legacy grant sources and their read and write tags distinct", async () => {
  const legacyPerson = {
    ...person,
    applicationRole: "Editor",
    workspaceAdministrator: false,
    origins: [
      {
        ...person.origins[0],
        kind: "application_direct",
        groupId: null,
        groupName: null,
        role: "Editor",
        roleName: "Editor",
        privileges: [],
        readTags: { Entity: ["region-a"] },
        writeTags: { Account: ["expense"] },
        rulePermissions: { design: true },
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      reply({ ...report, authorizationMode: "legacy", people: [legacyPerson] }),
    ),
  );
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Example Planner" }),
  );
  expect(await screen.findByText("Direct application grant")).toBeVisible();
  expect(screen.getByText("Entity: region-a")).toBeVisible();
  expect(screen.getByText("Account: expense")).toBeVisible();
  expect(screen.getByText("design")).toBeVisible();
});

it("opens only exact legacy application origins and never workspace origins", async () => {
  const base = {
    ...person.origins[0],
    role: "Editor",
    roleName: "Editor",
    privileges: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      reply({
        ...report,
        authorizationMode: "legacy",
        people: [
          {
            ...person,
            applicationRole: "Editor",
            workspaceAdministrator: true,
            origins: [
              {
                ...base,
                kind: "application_direct",
                groupId: null,
                groupName: null,
              },
              { ...base, kind: "application_group" },
              {
                ...base,
                kind: "workspace_direct",
                groupId: null,
                groupName: null,
              },
              { ...base, kind: "workspace_group" },
            ],
          },
        ],
      }),
    ),
  );
  const open = vi.fn();
  render(
    <EffectiveApplicationAccess
      app={app}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          authorizationModel: "legacy",
        },
        functions: {
          ...catalog.functions,
          "security.application.access.list": {},
          "security.application.group-access.list": {},
          "security.application.dimension-access.read": {},
          "security.application.group-dimension-access.read": {},
          "security.application.dimension-tags.read": {},
        },
      }}
      targetSubjectId={person.subjectId}
      onOpenGrant={open}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Open user access" }),
  );
  expect(open).toHaveBeenLastCalledWith(
    "user",
    person.subjectId,
    person.subjectId,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open group access" }));
  expect(open).toHaveBeenLastCalledWith(
    "group",
    "night-team",
    person.subjectId,
  );
  expect(
    screen.getAllByRole("button", { name: /^Open (user|group) access$/ }),
  ).toHaveLength(2);
});

it.each(["no inspector", "no roster", "group mode"])(
  "does not offer legacy grant navigation for %s",
  async (reason) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        reply({
          ...report,
          authorizationMode: "legacy",
          people: [
            {
              ...person,
              applicationRole: "Editor",
              workspaceAdministrator: false,
              origins: [
                {
                  ...person.origins[0],
                  kind: "application_direct",
                  groupId: null,
                  groupName: null,
                },
              ],
            },
          ],
        }),
      ),
    );
    const functions: ApplicationCatalog["functions"] = {
      ...catalog.functions,
      ...(reason !== "no roster"
        ? { "security.application.access.list": {} }
        : {}),
      ...(reason !== "no inspector"
        ? {
            "security.application.dimension-access.read": {},
            "security.application.dimension-tags.read": {},
          }
        : {}),
    };
    render(
      <EffectiveApplicationAccess
        app={app}
        catalog={{
          ...catalog,
          functions,
          applicationAccess: {
            ...catalog.applicationAccess,
            authorizationModel:
              reason === "group mode" ? "group_assignments" : "legacy",
          },
        }}
        targetSubjectId={person.subjectId}
        onOpenGrant={vi.fn()}
      />,
    );
    await screen.findByText("Direct application grant");
    expect(
      screen.queryByRole("button", { name: "Open user access" }),
    ).not.toBeInTheDocument();
  },
);

it("discards a late report when the reviewer's authority changes", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(
    <EffectiveApplicationAccess app={app} catalog={catalog} />,
  );
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const finishOld = finish;
  rerender(
    <EffectiveApplicationAccess
      app={app}
      catalog={{ ...catalog, accessContext: "refreshed" }}
    />,
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => finishOld(reply(report)));
  expect(screen.queryByText("Example Planner")).toBeNull();
  rerender(
    <EffectiveApplicationAccess
      app={app}
      catalog={{ ...catalog, functions: {} }}
    />,
  );
  expect(screen.queryByRole("searchbox")).toBeNull();
});

it("does not render a mismatched scope or a malformed privilege as a decision", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(reply({ ...report, workspaceId: "elsewhere" }))
    .mockResolvedValueOnce(
      reply({
        ...report,
        people: [
          {
            ...person,
            origins: [
              {
                ...person.origins[0],
                privileges: [
                  {
                    action: "facts.write",
                    scopeId: "bad",
                    scopeKind: "dimension_tags",
                    selector: { Shift: "All" },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
  vi.stubGlobal("fetch", fetch);
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  for (const attempt of [1, 2]) {
    if (attempt === 2)
      fireEvent.click(
        screen.getByRole("button", { name: /^(Refresh|Retry) people$/ }),
      );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The access report is unavailable",
    );
    expect(within(document.body).queryByText("Example Planner")).toBeNull();
  }
});

it("populates the roster without moving focus away from an in-progress search", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const workspace = render(
    <EffectiveApplicationAccess app={app} catalog={catalog} />,
  );
  const search = screen.getByRole("searchbox");
  search.focus();
  fireEvent.change(search, { target: { value: "Regional" } });
  await act(async () => finish(reply(report)));
  expect(search).toHaveFocus();
  expect(search).toHaveValue("Regional");
  expect(screen.getByRole("button", { name: "Example Planner" })).toBeVisible();
  workspace.rerender(
    <EffectiveApplicationAccess app={app} catalog={{ ...catalog }} />,
  );
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps a return path after a selected person's access read fails", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      return args.subjectId
        ? Response.json({ code: "TEMPORARILY_UNAVAILABLE" }, { status: 503 })
        : reply(report);
    }),
  );
  render(<EffectiveApplicationAccess app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Example Planner" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "access report is unavailable",
  );
  fireEvent.click(screen.getByRole("button", { name: "Return to people" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Example Planner" }),
    ).toHaveFocus(),
  );
  expect(screen.getByRole("searchbox")).toBeVisible();
});

it("separates investigation tasks, preserves the selected person, and withdraws them when authority changes", async () => {
  const extended = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "security.application.resource-access.list": {},
      "security.application.access.explain": {},
      "metadata.dimension.list": {},
      "metadata.member.list": {},
      "grid.definition.list": {},
    },
  };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const { program: request } = JSON.parse(String(init.body));
    if (request.function === "metadata.dimension.list")
      return reply({
        rows: [
          {
            dimension_id: "Period",
            name: "Period",
            model_role: "Period",
            status: "Active",
          },
        ],
        metadataRevision: 1,
        nextAfterDimensionId: null,
      });
    return reply(
      request.function === "grid.definition.list"
        ? { grids: [], nextAfterGridId: null, collectionToken: "b".repeat(64) }
        : report,
    );
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <EffectiveApplicationAccess app={app} catalog={extended} />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Example Planner" }),
  );
  await screen.findByRole("heading", { name: "Example Planner" });
  const nav = screen.getByRole("navigation", { name: "Access investigation" });
  fireEvent.click(within(nav).getByRole("button", { name: "Data access" }));
  expect(screen.getByLabelText("Access for")).toHaveValue("person-one");
  expect(screen.queryByRole("heading", { name: "Example Planner" })).toBeNull();
  fireEvent.click(
    within(nav).getByRole("button", { name: "Saved view access" }),
  );
  await screen.findByText("No visible saved views on this page.");
  expect(fetch).toHaveBeenCalledTimes(4);
  fireEvent.click(within(nav).getByRole("button", { name: "People" }));
  expect(
    screen.getByRole("heading", { name: "Example Planner" }),
  ).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(4);
  view.rerender(
    <EffectiveApplicationAccess
      app={app}
      catalog={{
        ...extended,
        revisions: { ...extended.revisions, security: 2 },
      }}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Example Planner" }),
  ).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Example Planner" })).toBeNull();
  expect(
    within(
      screen.getByRole("navigation", { name: "Access investigation" }),
    ).getByRole("button", { name: "People" }),
  ).toHaveAttribute("aria-current", "page");
});
