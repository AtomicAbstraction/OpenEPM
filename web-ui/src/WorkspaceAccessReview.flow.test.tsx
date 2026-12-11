import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceAccessReview } from "./WorkspaceAccessReview";
import { EffectiveApplicationAccess } from "./EffectiveApplicationAccess";
import { workspacePeople, personApplications } from "./workspace-access";
import type { ApplicationCatalog } from "./types";
const envelope = {
  workspaceId: "w",
  coverage: "complete_in_workspace",
  coverageReasons: [],
  asOf: "2026-11-30T12:00:00Z",
};
const person = {
  subjectId: "alex",
  displayName: "Alex Planner",
  username: "alex",
  directoryStatus: "Active",
  workspaceAdministrator: true,
  originsComplete: true,
  origins: [],
};
const first = { ...person, subjectId: "first", displayName: "Alex First" };
function response(fn: string, result: unknown) {
  return new Response(
    JSON.stringify({ languageVersion: 2, function: fn, result }),
  );
}
afterEach(() => vi.unstubAllGlobals());
it("returns from applications to the exact people page, then pages backward with unchanged filters and current reads", async () => {
  const requests: { fn: string; args: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { program } = JSON.parse(String(init.body));
      const { function: fn, arguments: args } = program;
      requests.push({ fn, args });
      const next = args.cursor
        ? null
        : fn === workspacePeople
          ? "people-2"
          : "apps-2";
      return response(fn, {
        ...envelope,
        nextCursor: next,
        ...(fn === workspacePeople
          ? { people: [args.cursor ? person : first] }
          : {
              applications: [
                {
                  applicationId: args.cursor ? "b" : "a",
                  applicationName: args.cursor ? "Second plan" : "First plan",
                  authorizationMode: "group_assignments",
                  applicationRole: null,
                  roleNames: ["Planner"],
                  rolesComplete: true,
                  workspaceInherited: false,
                },
              ],
            }),
      });
    }),
  );
  render(<WorkspaceAccessReview workspaceId="w" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Review people and administrators" }),
  );
  await screen.findByRole("button", {
    name: "View applications for Alex First",
  });
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Alex" },
  });
  fireEvent.click(screen.getByLabelText("Workspace administrators only"));
  fireEvent.click(
    screen.getByRole("button", { name: "Find person in workspace" }),
  );
  await screen.findByRole("button", { name: "Next people" });
  fireEvent.click(screen.getByRole("button", { name: "Next people" }));
  await screen.findByRole("button", {
    name: "View applications for Alex Planner",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "View applications for Alex Planner" }),
  );
  await screen.findByText("First plan");
  expect(screen.queryByRole("searchbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next applications" }));
  await screen.findByText("Second plan");
  fireEvent.click(
    screen.getByRole("button", { name: "Previous applications" }),
  );
  await screen.findByText("First plan");
  fireEvent.click(screen.getByRole("button", { name: "Back to people" }));
  const target = await screen.findByRole("button", {
    name: "View applications for Alex Planner",
  });
  expect(target).toHaveFocus();
  expect(screen.getByRole("searchbox")).toHaveValue("Alex");
  expect(screen.getByLabelText("Workspace administrators only")).toBeChecked();
  expect(requests.at(-1)).toEqual({
    fn: workspacePeople,
    args: {
      limit: 25,
      cursor: "people-2",
      query: "Alex",
      administratorsOnly: true,
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Previous people" }));
  await screen.findByRole("button", {
    name: "View applications for Alex First",
  });
  expect(requests.at(-1)).toEqual({
    fn: workspacePeople,
    args: { limit: 25, query: "Alex", administratorsOnly: true },
  });
});
it("clears a stale continuation, offers an explicit fresh reload and ignores a late read after closing", async () => {
  let deferred: ((r: Response) => void) | null = null;
  let fresh = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { program } = JSON.parse(String(init.body));
      if (program.arguments.cursor)
        return new Response(
          JSON.stringify({ code: "EFFECTIVE_ACCESS_CURSOR_STALE" }),
          { status: 409 },
        );
      if (fresh)
        return new Promise<Response>((resolve) => {
          deferred = resolve;
        });
      return response(workspacePeople, {
        ...envelope,
        nextCursor: "next",
        people: [person],
      });
    }),
  );
  render(<WorkspaceAccessReview workspaceId="w" />);
  fireEvent.click(
    screen.getByRole("button", { name: "Review people and administrators" }),
  );
  await screen.findByRole("button", { name: "Next people" });
  fireEvent.click(screen.getByRole("button", { name: "Next people" }));
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("button", {
      name: "View applications for Alex Planner",
    }),
  ).toBeNull();
  expect(
    screen.getByRole("heading", { name: "People in this workspace" }),
  ).toHaveFocus();
  fresh = true;
  fireEvent.click(screen.getByRole("button", { name: "Reload people" }));
  await waitFor(() => expect(deferred).not.toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Close access review" }));
  await act(async () =>
    deferred!(
      response(workspacePeople, {
        ...envelope,
        nextCursor: null,
        people: [person],
      }),
    ),
  );
  expect(
    screen.queryByRole("button", {
      name: "View applications for Alex Planner",
    }),
  ).toBeNull();
});
it("does not present uninspected workspace authority as an unconfirmed application decision", async () => {
  const fn = "security.application.effective-access.list";
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              ...envelope,
              applicationId: "a",
              authorizationMode: "group_assignments",
              coverage: "complete_in_application",
              nextCursor: null,
              people: [
                {
                  ...person,
                  workspaceAdministrator: null,
                  applicationRole: null,
                  admitted: true,
                },
              ],
            },
          }),
        ),
    ),
  );
  const catalog = {
    applicationAccess: {
      role: "Assigned",
      authorizationModel: "group_assignments",
      roles: ["Reviewer"],
      workspaceAdministrator: false,
    },
    enabledCapabilities: [],
    functions: { [fn]: {} },
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  } as ApplicationCatalog;
  render(
    <EffectiveApplicationAccess
      app={{
        workspaceId: "w",
        applicationId: "a",
        name: "Plan",
        status: "Active",
      }}
      catalog={catalog}
      targetSubjectId="alex"
    />,
  );
  await screen.findByRole("heading", { name: "Alex Planner" });
  expect(screen.queryByText("Workspace administrator")).toBeNull();
  expect(screen.queryByText("Unconfirmed")).toBeNull();
  expect(
    screen.getByText("Can open application", { selector: "dt" })
      .nextElementSibling,
  ).toHaveTextContent("Yes");
});

it.each([true, false, null])(
  "retains legacy workspace authority with an explicit directory explanation for %s",
  async (authority) => {
    const fn = "security.application.effective-access.list";
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              result: {
                ...envelope,
                applicationId: "a",
                authorizationMode: "legacy",
                coverage: "complete_in_application",
                nextCursor: null,
                people: [
                  {
                    ...person,
                    workspaceAdministrator: authority,
                    applicationRole: null,
                    admitted: authority === null ? null : true,
                  },
                ],
              },
            }),
          ),
      ),
    );
    const catalog = {
      applicationAccess: {
        role: "Administrator",
        authorizationModel: "legacy",
        workspaceAdministrator: true,
      },
      enabledCapabilities: [],
      functions: { [fn]: {} },
      revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    } as ApplicationCatalog;
    render(
      <EffectiveApplicationAccess
        app={{
          workspaceId: "w",
          applicationId: "a",
          name: "Plan",
          status: "Active",
        }}
        catalog={catalog}
        targetSubjectId="alex"
      />,
    );
    await screen.findByRole("heading", { name: "Alex Planner" });
    const label = screen.getByText("Workspace administrator");
    expect(label.nextElementSibling).toHaveTextContent(
      authority === null
        ? "Directory identity unresolved"
        : authority
          ? "Yes"
          : "No",
    );
  },
);

it("opens the dedicated view automatically and rereads the same page after returning without stealing focus", async () => {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const { program } = JSON.parse(String(init.body));
      requests.push(program.arguments);
      return response(workspacePeople, {
        ...envelope,
        nextCursor: program.arguments.cursor ? null : "people-2",
        people: [program.arguments.cursor ? person : first],
      });
    }),
  );
  const view = render(
    <>
      <button>Workspace view</button>
      <WorkspaceAccessReview workspaceId="w" autoOpen active />
    </>,
  );
  await screen.findByRole("button", {
    name: "View applications for Alex First",
  });
  expect(
    screen.queryByRole("button", { name: "Review people and administrators" }),
  ).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Alex" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Find person in workspace" }),
  );
  await screen.findByRole("button", { name: "Next people" });
  fireEvent.click(screen.getByRole("button", { name: "Next people" }));
  await screen.findByRole("button", {
    name: "View applications for Alex Planner",
  });
  view.rerender(
    <>
      <button>Workspace view</button>
      <WorkspaceAccessReview workspaceId="w" autoOpen active={false} />
    </>,
  );
  screen.getByRole("button", { name: "Workspace view" }).focus();
  view.rerender(
    <>
      <button>Workspace view</button>
      <WorkspaceAccessReview workspaceId="w" autoOpen active />
    </>,
  );
  await screen.findByRole("button", {
    name: "View applications for Alex Planner",
  });
  expect(requests.at(-1)).toEqual({
    limit: 25,
    cursor: "people-2",
    query: "Alex",
    administratorsOnly: false,
  });
  expect(screen.getByRole("button", { name: "Workspace view" })).toHaveFocus();
});
