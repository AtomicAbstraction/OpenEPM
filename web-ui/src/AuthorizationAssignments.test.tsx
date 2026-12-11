import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthorizationAssignments } from "./AuthorizationAssignments";
import { operationAdmissionResponse } from "./test-setup";
import { resetUnsavedWorkForTests, setDraftIdentity } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";
import { ViewMemoryProvider } from "./view-memory";

const app = {
  workspaceId: "test",
  applicationId: "capacity",
  name: "Capacity",
  status: "Active",
};
const prefix = "security.application.authorization.";
const catalog: ApplicationCatalog = {
  functions: Object.fromEntries(
    ["read", "preview", "apply"].map((s) => [prefix + s, {}]),
  ),
  applicationAccess: {
    role: "Assigned",
    authorizationModel: "group_assignments",
    roles: ["Access Manager"],
    workspaceAdministrator: false,
  },
  revisions: { metadata: 1, data: 1, policy: 1, security: 4, commit: 1 },
  enabledCapabilities: [],
};
const config = {
  workspaceId: "test",
  applicationId: "capacity",
  revision: 4,
  authorizationMode: "group_assignments",
  complete: true,
  canManageRoles: true,
  canManageScopes: true,
  canManageAssignments: true,
  snapshotToken: "1".repeat(64),
  nextAfter: {
    roles: null,
    scopes: null,
    eligibleGroups: null,
    assignments: null,
  },
  actions: [
    {
      action: "facts.write",
      scopeKinds: ["dimension_tags"],
      canDelegate: true,
    },
    {
      action: "application.enter",
      scopeKinds: ["entire_application"],
      canDelegate: true,
    },
    { action: "views.read", scopeKinds: ["exact_object"], canDelegate: true },
  ],
  roles: [
    {
      roleId: "contributor",
      name: "Contributor",
      actions: ["facts.write", "application.enter"],
    },
  ],
  scopes: [
    {
      scopeId: "night",
      name: "Night shift",
      scopeKind: "dimension_tags",
      selector: { Shift: ["Night"] },
    },
    {
      scopeId: "all",
      name: "Open application",
      scopeKind: "entire_application",
      selector: {},
    },
  ],
  assignments: [],
  eligibleGroups: [
    {
      groupId: "planners",
      groupName: "planners",
      displayName: "Production planners",
    },
  ],
};
const digest = "a".repeat(64);

it("previews the exact common-scope draft and individual exception through the existing security flow", async () => {
  const grants = ["facts.read", "facts.write", "application.enter"];
  const current = {
    ...config,
    actions: grants.map((action) => ({
      action,
      canDelegate: true,
      scopeKinds: ["entire_application"],
    })),
    roles: [{ roleId: "planner", name: "Planning team", actions: grants }],
  };
  const requests: { function: string; arguments: Record<string, unknown> }[] =
    [];
  const schema = {
    programSchema: {
      properties: {
        arguments: {
          properties: {
            changes: {
              items: {
                oneOf: [
                  {
                    properties: {
                      op: { const: "putAssignment" },
                      privileges: { type: "array", maxItems: 256 },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      expect(path).toBe("/api/security");
      const { program } = JSON.parse(String(init.body));
      requests.push(program);
      if (program.function === prefix + "read")
        return Response.json({ result: current });
      expect(program.function).toBe(prefix + "preview");
      return Response.json({
        result: {
          ...app,
          ...program.arguments,
          authorizationMode: "group_assignments",
          reviewDigest: digest,
          impact: {
            affectedAssignments: [],
            changed: { roles: [], scopes: [], assignments: [] },
          },
        },
      });
    }),
  );
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{
        ...catalog,
        functions: { ...catalog.functions, [prefix + "preview"]: schema },
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "New assignment" }),
  );
  fireEvent.change(screen.getByLabelText("Eligible group"), {
    target: { value: "planners" },
  });
  fireEvent.change(screen.getByLabelText("Application role"), {
    target: { value: "planner" },
  });
  expect(
    screen.getByRole("button", { name: "Preview assignment" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByText("Use a scope for multiple permissions"));
  fireEvent.change(screen.getByLabelText("Common resource scope"), {
    target: { value: "all" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Add scope to 3 permissions" }),
  );
  fireEvent.click(
    within(
      screen.getByRole("group", { name: "Write planning data" }),
    ).getByRole("checkbox"),
  );
  expect(
    requests.every((request) => request.function === prefix + "read"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Preview assignment" }));
  await screen.findByRole("button", { name: "Apply access change" });
  expect(requests.at(-1)).toMatchObject({
    function: prefix + "preview",
    arguments: {
      expectedRevision: 4,
      changes: [
        {
          op: "putAssignment",
          groupId: "planners",
          roleId: "planner",
          privileges: [
            { action: "facts.read", scopeId: "all" },
            { action: "application.enter", scopeId: "all" },
          ],
        },
      ],
    },
  });
});

it.each(["current", "failed", "unmounted"] as const)(
  "refreshes shared authority after a recorded change and handles a %s refresh without repeating the effect",
  async (outcome) => {
    const current = structuredClone(config);
    const calls: string[] = [];
    let savedId = "";
    let resolve!: (value: ApplicationCatalog) => void;
    let reject!: (reason: Error) => void;
    const refreshed = {
      ...catalog,
      accessContext: "current-authority",
      revisions: { ...catalog.revisions, security: 5 },
    };
    const refresh = vi.fn(
      () =>
        new Promise<ApplicationCatalog>((yes, no) => {
          resolve = yes;
          reject = no;
        }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (path === "/api/operation-admission")
          return operationAdmissionResponse("d");
        expect(path).toBe("/api/security");
        const { function: fn, arguments: args } = body.program;
        calls.push(fn);
        let result;
        if (fn === prefix + "read") result = structuredClone(current);
        else if (fn === prefix + "preview")
          result = {
            ...app,
            ...args,
            authorizationMode: "group_assignments",
            reviewDigest: digest,
            impact: {
              affectedAssignments: [],
              changed: { roles: [], scopes: [], assignments: [] },
            },
          };
        else {
          expect(fn).toBe(prefix + "apply");
          expect(body.confirmed).toBe(true);
          const change = args.changes[0];
          savedId = change.roleId;
          current.roles.push({
            roleId: savedId,
            name: change.name,
            actions: change.actions,
          });
          current.revision = 5;
          current.snapshotToken = "5".repeat(64);
          result = { ...app, changed: true, revision: 5 };
        }
        return Response.json({ languageVersion: 2, function: fn, result });
      }),
    );
    const view = render(
      <AuthorizationAssignments
        app={app}
        catalog={catalog}
        onRefreshCatalog={refresh}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
    fireEvent.click(screen.getByRole("button", { name: "New role" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Role name" }), {
      target: { value: "Model builders" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Open the application" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview role" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply access change" }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(calls.filter((fn) => fn === prefix + "read")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Apply access change" }),
    ).toBeNull();
    if (outcome === "failed") {
      await act(async () => reject(new Error("Connection unavailable")));
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The change was saved",
      );
      expect(screen.getByRole("status")).toHaveTextContent(
        "Saved application authorization.",
      );
      expect(calls.filter((fn) => fn === prefix + "read")).toHaveLength(1);
    } else if (outcome === "unmounted") {
      view.unmount();
      await act(async () => resolve(refreshed));
      expect(calls.filter((fn) => fn === prefix + "read")).toHaveLength(1);
    } else {
      await act(async () => resolve(refreshed));
      expect(calls.filter((fn) => fn === prefix + "read")).toHaveLength(1);
      view.rerender(
        <AuthorizationAssignments
          app={app}
          catalog={refreshed}
          onRefreshCatalog={refresh}
        />,
      );
      expect(
        await screen.findByRole("heading", {
          name: "Model builders",
        }),
      ).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Assign to group" }));
      expect(
        screen.getByRole("combobox", { name: "Application role" }),
      ).toHaveValue(savedId);
      expect(calls.filter((fn) => fn === prefix + "read")).toHaveLength(2);
      expect(screen.queryByRole("alert")).toBeNull();
    }
    expect(calls.filter((fn) => fn === prefix + "apply")).toHaveLength(1);
  },
);

it("invalidates a starter preview when the template changes and protects custom-role drafts when switching methods", async () => {
  const templates = [
    {
      templateId: "reader",
      version: 1,
      name: "Reader",
      actions: ["application.enter"],
    },
    {
      templateId: "writer",
      version: 1,
      name: "Writer",
      actions: ["application.enter", "facts.write"],
    },
  ];
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push(body.program.function);
      expect(path).toBe("/api/security");
      const args = body.program.arguments;
      const item = args.changes?.[0];
      const template = templates.find((t) => t.templateId === item?.templateId);
      const result =
        body.program.function === prefix + "read"
          ? { ...config, roleTemplates: templates }
          : {
              workspaceId: app.workspaceId,
              applicationId: app.applicationId,
              authorizationMode: "group_assignments",
              ...args,
              reviewDigest: digest,
              impact: {
                affectedAssignments: [],
                changed: { roles: [item.roleId], scopes: [], assignments: [] },
                reviewedRoleTemplates: [
                  {
                    roleId: item.roleId,
                    name: template!.name,
                    actions: template!.actions,
                    priorVersion: null,
                    addedActions: template!.actions,
                    removedActions: [],
                    origin: {
                      templateId: template!.templateId,
                      version: 1,
                      upstreamName: template!.name,
                      upstreamActions: template!.actions,
                      nameOverridden: false,
                      addedActions: [],
                      removedActions: [],
                    },
                  },
                ],
              },
            };
      return new Response(JSON.stringify({ result }));
    }),
  );
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
  fireEvent.click(screen.getByRole("button", { name: "New role" }));
  expect(screen.queryByLabelText("Role name")).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Preview starter role" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "Reader" }));
  fireEvent.click(screen.getByRole("button", { name: "Preview starter role" }));
  await screen.findByRole("button", { name: "Apply access change" });
  fireEvent.click(screen.getByRole("radio", { name: "Writer" }));
  expect(
    screen.queryByRole("button", { name: "Apply access change" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Custom role" }));
  fireEvent.change(screen.getByLabelText("Role name"), {
    target: { value: "Model builders" },
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Starter role" }));
  expect(screen.getByLabelText("Role name")).toHaveValue("Model builders");
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Starter role" }));
  expect(screen.queryByLabelText("Role name")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("radio", { checked: true }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Custom role" }));
  expect(screen.getByLabelText("Role name")).toHaveValue("");
  expect(
    requests.every((fn) => [prefix + "read", prefix + "preview"].includes(fn)),
  ).toBe(true);
});

it.each([false, true])(
  "opens a recorded role only through the current configuration (missing=%s)",
  async (missing) => {
    const current = structuredClone(config);
    let createdId = "";
    let recorded = false;
    let releaseRead!: () => void;
    const programs: Array<{
      function: string;
      arguments: Record<string, unknown>;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (path === "/api/operation-admission")
          return operationAdmissionResponse("c");
        programs.push(body.program);
        const args = body.program.arguments;
        let result;
        if (body.program.function === prefix + "read") {
          if (recorded)
            await new Promise<void>((resolve) => {
              releaseRead = resolve;
            });
          result = structuredClone(current);
        } else if (body.program.function === prefix + "preview") {
          result = {
            ...app,
            ...args,
            authorizationMode: "group_assignments",
            reviewDigest: digest,
            impact: {
              affectedAssignments: [],
              changed: { roles: [], scopes: [], assignments: [] },
            },
          };
        } else {
          expect(body.program.function).toBe(prefix + "apply");
          expect(body.confirmed).toBe(true);
          const item = args.changes[0];
          expect(item.op).toBe("putRole");
          createdId = item.roleId;
          current.revision = 5;
          current.snapshotToken = "5".repeat(64);
          if (!missing)
            current.roles.push({
              roleId: createdId,
              name: "Planning role — current",
              actions: item.actions,
            });
          recorded = true;
          result = { ...app, changed: true, revision: 5 };
        }
        return new Response(
          JSON.stringify({
            languageVersion: 2,
            function: body.program.function,
            result,
          }),
        );
      }),
    );
    setDraftIdentity("test-access-manager");
    render(<AuthorizationAssignments app={app} catalog={catalog} />);
    fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
    fireEvent.click(screen.getByRole("button", { name: "New role" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Role name" }), {
      target: { value: "Planning role" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Open the application" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview role" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply access change" }),
    );
    await waitFor(() => expect(releaseRead).toBeDefined());
    expect(
      screen.queryByRole("button", { name: "Assign to group" }),
    ).not.toBeInTheDocument();
    await act(async () => releaseRead());
    if (missing) {
      await waitFor(() =>
        expect(
          screen.getByText(/previously open role is no longer available/),
        ).toBeVisible(),
      );
      expect(
        screen.queryByRole("button", { name: "Assign to group" }),
      ).not.toBeInTheDocument();
      return;
    }
    expect(
      await screen.findByRole("heading", { name: "Planning role — current" }),
    ).toHaveFocus();
    expect(screen.getByText("Saved application authorization.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "All roles" }));
    expect(
      screen.queryByText("Saved application authorization."),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Open role Planning role — current" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Assign to group" }));
    expect(
      screen.getByRole("combobox", { name: "Application role" }),
    ).toHaveValue(createdId);
    expect(
      screen.getByRole("combobox", { name: "Eligible group" }),
    ).toHaveValue("");
    expect(
      screen.getByRole("checkbox", { name: /Open application/ }),
    ).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: "Preview assignment" }),
    ).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox", { name: "Eligible group" }), {
      target: { value: "planners" },
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Back to Planning role — current" }),
    );
    expect(
      screen.getByRole("combobox", { name: "Eligible group" }),
    ).toHaveValue("planners");
    confirm.mockReturnValue(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Back to Planning role — current" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Planning role — current" }),
    ).toHaveFocus();
    expect(confirm).toHaveBeenCalledWith(
      "Discard the current assignment draft?",
    );
    expect(
      programs.filter((p) => p.function === prefix + "apply"),
    ).toHaveLength(1);
  },
);

it.each([false, true])(
  "offers role assignment only with native assignment management (canManage=%s)",
  async (canManage) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        configurationResponse({
          ...config,
          canManageRoles: false,
          canManageAssignments: canManage,
        }),
      ),
    );
    render(<AuthorizationAssignments app={app} catalog={catalog} />);
    fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open role Contributor" }),
    );
    expect(screen.getByRole("textbox", { name: "Role name" })).toBeDisabled();
    expect(
      Boolean(screen.queryByRole("button", { name: "Assign to group" })),
    ).toBe(canManage);
  },
);

const benefit = {
  classification: "new_grant_path",
  grantsComplete: true,
  applicationEntry: "requires_entry",
  grants: [
    {
      groupId: "planners",
      assignmentId: "first-self-grant",
      action: "facts.write",
      scopeId: "night",
      scopeRevision: 2,
      scopeKind: "dimension_tags",
      selector: { Region: ["East"] },
      roleId: "contributor",
      reason: "new_grant_path",
    },
  ],
} as const;
function fixture(
  includeBenefit = false,
  loseReply = false,
  dutyReview?: "valid" | "missing",
) {
  const requests: Array<{
    path: string;
    program?: { function: string; arguments: Record<string, unknown> };
    idempotencyKey?: string;
    confirmed?: boolean;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push({ path, ...body });
      if (path === "/api/operation-admission")
        return operationAdmissionResponse("b");
      if (path !== "/api/security") throw new Error("Unexpected endpoint");
      let result;
      switch (body.program.function) {
        case prefix + "read":
          result = dutyReview
            ? {
                ...config,
                canManageWorkflowDuties: true,
                availableWorkflowDuties: ["Forecast:prepare"],
                workflowDutiesComplete: true,
                roles: config.roles.map((role) => ({
                  ...role,
                  actions: [...role.actions, "facts.read"],
                  workflowDuties: [],
                })),
                actions: [
                  ...config.actions,
                  {
                    action: "facts.read",
                    canDelegate: true,
                    scopeKinds: ["dimension_tags"],
                  },
                ],
              }
            : config;
          break;
        case prefix + "preview":
          result = {
            workspaceId: "test",
            applicationId: "capacity",
            authorizationMode: "group_assignments",
            ...body.program.arguments,
            reviewDigest: digest,
            impact: {
              ...(includeBenefit ? { requesterBenefit: benefit } : {}),
              ...(dutyReview === "valid"
                ? {
                    reviewedWorkflowDuties: [
                      {
                        roleId: "contributor",
                        addedDuties: ["Forecast:prepare"],
                        removedDuties: [],
                      },
                    ],
                  }
                : {}),
              changed: { scopes: [], roles: [], assignments: [] },
              affectedAssignments: [],
            },
          };
          break;
        case "security.application.receipt.read":
          result = {
            workspaceId: "test",
            applicationId: "capacity",
            operationId: body.program.arguments.operationId,
            outcome: "Committed",
            action: "application-authorization.apply",
            actorDigest: digest,
            commandDigest: digest,
            payloadDigest: digest,
            committedAt: "2026-11-25T08:00:00Z",
            authorizationMode: "group_assignments",
            requesterBenefit: benefit,
          };
          break;
        case prefix + "apply":
          if (loseReply) throw new TypeError("Network disconnected");
          result = {
            workspaceId: "test",
            applicationId: "capacity",
            changed: true,
            revision: 5,
            ...(includeBenefit
              ? {
                  authorizationMode: "group_assignments",
                  impact: { requesterBenefit: benefit },
                }
              : {}),
          };
          break;
        case "security.application.authorization.tags.list":
          result = {
            workspaceId: "test",
            applicationId: "capacity",
            snapshotToken: "fixture-token",
            nextAfter: null,
            tags: [
              {
                dimensionId: "Shift",
                dimensionName: "Shift",
                tagId: "Night",
                tagName: "Night",
              },
            ],
          };
          break;
        case "security.application.authorization.objects.list":
          result = {
            workspaceId: "test",
            applicationId: "capacity",
            snapshotToken: digest,
            nextAfter: null,
            objects: [
              {
                objectType: "saved_view",
                objectId: "press-capacity",
                objectName: "Press hours",
              },
            ],
          };
          break;
        default:
          throw new Error("Unexpected program");
      }
      return new Response(
        JSON.stringify({
          languageVersion: 2,
          function: body.program.function,
          result,
        }),
      );
    }),
  );
  setDraftIdentity("test-access-manager");
  return requests;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetUnsavedWorkForTests();
});

const savedConfiguration = {
  ...config,
  assignments: [
    {
      assignmentId: "planning-access",
      groupId: "planners",
      roleId: "contributor",
      privileges: [{ action: "facts.write", scopeId: "night" }],
    },
  ],
};
function configurationResponse(value: unknown = savedConfiguration) {
  return new Response(JSON.stringify({ result: value }));
}

it.each([
  "current",
  "changed snapshot",
  "duplicate",
  "wrong application",
  "missing",
])(
  "opens a requested assignment through checked native continuation: %s",
  async (outcome) => {
    const earlier = {
      ...savedConfiguration.assignments[0],
      assignmentId: "earlier-access",
    };
    const first = {
      ...savedConfiguration,
      assignments: [earlier],
      complete: false,
      nextAfter: { ...config.nextAfter, assignments: "earlier-access" },
    };
    const next = {
      ...savedConfiguration,
      ...(outcome === "changed snapshot"
        ? { snapshotToken: "2".repeat(64) }
        : {}),
      ...(outcome === "wrong application"
        ? { applicationId: "another-application" }
        : {}),
      assignments:
        outcome === "duplicate"
          ? [earlier, ...savedConfiguration.assignments]
          : outcome === "missing"
            ? []
            : savedConfiguration.assignments,
    };
    const fetch = vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) =>
      configurationResponse(
        JSON.parse(String(init?.body)).program.arguments.collection
          ? next
          : first,
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const close = vi.fn();
    render(
      <AuthorizationAssignments
        app={app}
        catalog={catalog}
        targetAssignmentId="planning-access"
        onCloseTarget={close}
      />,
    );
    if (outcome === "current") {
      expect(await screen.findByLabelText("Application role")).toHaveValue(
        "contributor",
      );
      fireEvent.click(screen.getByRole("button", { name: "All assignments" }));
      expect(close).toHaveBeenCalledOnce();
    } else if (outcome === "missing")
      await screen.findByText(
        "The requested assignment is no longer available in the current configuration.",
      );
    else
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "could not be loaded",
      );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(String(fetch.mock.calls[1][1]?.body)).program.arguments,
    ).toEqual({
      collection: "assignments",
      after: "earlier-access",
      expectedSnapshot: config.snapshotToken,
      limit: 100,
    });
    if (outcome !== "current")
      expect(
        screen.queryByLabelText("Application role"),
      ).not.toBeInTheDocument();
  },
);

it("automatically reads every collection and exposes only the complete configuration", async () => {
  const keys = {
    roles: "roleId",
    scopes: "scopeId",
    assignments: "assignmentId",
    eligibleGroups: "groupId",
  } as const;
  const first = {
    ...savedConfiguration,
    complete: false,
    nextAfter: {
      roles: "contributor",
      scopes: "night",
      assignments: "planning-access",
      eligibleGroups: "planners",
    },
  };
  const second = {
    roles: [{ ...config.roles[0], roleId: "second-role", name: "Second role" }],
    scopes: [
      { ...config.scopes[0], scopeId: "second-scope", name: "Second scope" },
    ],
    assignments: [
      {
        ...savedConfiguration.assignments[0],
        assignmentId: "second-assignment",
        roleId: "second-role",
        groupId: "second-group",
        privileges: [{ action: "facts.write", scopeId: "second-scope" }],
      },
    ],
    eligibleGroups: [
      {
        groupId: "second-group",
        groupName: "second-group",
        displayName: "Second group",
      },
    ],
  };
  let finish!: (value: Response) => void;
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) => {
      const args = JSON.parse(String(init?.body)).program.arguments;
      requests.push(args);
      if (!args.collection) return configurationResponse(first);
      const collection = args.collection as keyof typeof keys;
      const value = {
        ...config,
        roles: [],
        scopes: [],
        assignments: [],
        eligibleGroups: [],
        [collection]: second[collection],
      };
      if (collection === "eligibleGroups")
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return configurationResponse(value);
    }),
  );
  render(
    <AuthorizationAssignments
      app={app}
      catalog={catalog}
      targetAssignmentId="second-assignment"
    />,
  );
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole("status")).toHaveTextContent(
    "Loading eligible groups",
  );
  expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Load more/ }),
  ).not.toBeInTheDocument();
  await act(async () =>
    finish(
      configurationResponse({
        ...config,
        roles: [],
        scopes: [],
        assignments: [],
        eligibleGroups: second.eligibleGroups,
      }),
    ),
  );
  expect(await screen.findByLabelText("Application role")).toHaveValue(
    "second-role",
  );
  expect(screen.getByLabelText("Application role")).toBeEnabled();
  expect(screen.getByLabelText("Eligible group")).toHaveValue("second-group");
  expect(requests).toEqual([
    { limit: 100 },
    ...Object.keys(keys).map((collection) => ({
      collection,
      after: first.nextAfter[collection as keyof typeof keys],
      expectedSnapshot: config.snapshotToken,
      limit: 100,
    })),
  ]);
});

it("stops configuration loading and ignores a late page before starting a fresh read", async () => {
  let finish!: (value: Response) => void;
  let signal: AbortSignal | undefined;
  const fetch = vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) => {
    const args = JSON.parse(String(init?.body)).program.arguments;
    if (args.collection) {
      signal = init?.signal as AbortSignal;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }
    return configurationResponse({
      ...config,
      complete: false,
      nextAfter: { ...config.nextAfter, roles: "contributor" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Stop loading" }));
  expect(signal?.aborted).toBe(true);
  await act(async () => finish(configurationResponse()));
  expect(screen.getByRole("status")).toHaveTextContent("Loading stopped.");
  expect(
    screen.queryByRole("searchbox", { name: "Find assignments" }),
  ).not.toBeInTheDocument();
  fetch.mockResolvedValueOnce(configurationResponse());
  fireEvent.click(screen.getByRole("button", { name: "Load assignments" }));
  await screen.findByRole("button", {
    name: "Open assignment planning-access",
  });
  expect(screen.queryByText("Loading stopped.")).not.toBeInTheDocument();
  expect(
    JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body)).program.arguments,
  ).toEqual({ limit: 100 });
});

it.each(["roles", "scopes", "assignments", "eligibleGroups"])(
  "rejects changed capabilities in the %s continuation",
  async (collection) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) => {
        const args = JSON.parse(String(init?.body)).program.arguments;
        return configurationResponse(
          args.collection
            ? { ...config, canManageAssignments: false }
            : {
                ...config,
                complete: false,
                nextAfter: { ...config.nextAfter, [collection]: "last-id" },
              },
        );
      }),
    );
    render(<AuthorizationAssignments app={app} catalog={catalog} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be loaded",
    );
    expect(
      screen.queryByRole("searchbox", { name: "Find assignments" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Stop loading" }),
    ).not.toBeInTheDocument();
  },
);

it("reveals matching permissions and resource scopes beyond the collapsed summary", async () => {
  const actions = ["views.read", "views.run", "views.delete"];
  const scopes = Array.from({ length: 4 }, (_, index) => ({
    scopeId: `publication-${index}`,
    name: `Publication ${index + 1}`,
    scopeKind: "exact_object",
    selector: {
      objectType: "saved_view",
      objectId: index === 3 ? "Forecast_2027" : `Plan_${index}`,
    },
  }));
  const current = {
    ...config,
    scopes,
    roles: [{ roleId: "viewer", name: "View manager", actions }],
    assignments: [
      {
        assignmentId: "view-access",
        groupId: "planners",
        roleId: "viewer",
        privileges: scopes.flatMap((scope) =>
          actions.map((action) => ({ action, scopeId: scope.scopeId })),
        ),
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => configurationResponse(current)),
  );
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{ ...catalog, functions: { [prefix + "read"]: {} } }}
    />,
  );
  const search = await screen.findByRole("searchbox", {
    name: "Find assignments",
  });
  const hiddenScope = () =>
    screen.getByText("Publication 4", { selector: "strong" });
  expect(hiddenScope()).not.toBeVisible();
  expect(
    screen
      .getByRole("list", {
        name: "Permissions for Publication 1",
        hidden: true,
      })
      .closest("details"),
  ).not.toHaveAttribute("open");
  fireEvent.change(search, { target: { value: "Forecast_2027" } });
  expect(hiddenScope()).toBeVisible();
  expect(screen.getByText("saved_view · Forecast_2027")).toBeVisible();
  expect(
    screen.getByText("Publication 1", { selector: "strong" }),
  ).not.toBeVisible();
  expect(
    screen.getByText("3 other resource scopes", { selector: "summary" }),
  ).toBeVisible();
  fireEvent.change(search, { target: { value: "views.delete" } });
  for (const scope of scopes) {
    const list = screen.getByRole("list", {
      name: `Matching permissions for ${scope.name}`,
    });
    expect(list).toBeVisible();
    expect(within(list).getByText("Delete view definitions")).toBeVisible();
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(
      screen
        .getByRole("list", {
          name: `Other permissions for ${scope.name}`,
          hidden: true,
        })
        .closest("details"),
    ).not.toHaveAttribute("open");
  }
  fireEvent.change(search, { target: { value: "view-access" } });
  expect(hiddenScope()).not.toBeVisible();
  expect(
    screen.getByRole("button", { name: "Open assignment view-access" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Roles" }));
  const roleSearch = screen.getByRole("searchbox", { name: "Find roles" });
  fireEvent.change(roleSearch, { target: { value: "views.delete" } });
  expect(screen.getByText("Delete view definitions")).toBeVisible();
  expect(screen.getByText("Read saved view definitions")).not.toBeVisible();
  expect(
    screen.getByText("2 other actions", { selector: "summary" }),
  ).toBeVisible();
  fireEvent.change(roleSearch, { target: { value: "View manager" } });
  expect(screen.getByText("Read saved view definitions")).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("finds assignments by current displayed resource selectors without inferring unavailable scopes", async () => {
  const current = {
    ...config,
    canManageAssignments: false,
    scopes: [
      {
        scopeId: "publication",
        name: "Publication",
        scopeKind: "exact_object",
        selector: { objectType: "saved_view", objectId: "Forecast_2027" },
      },
      {
        scopeId: "allocated",
        name: "Allocated work",
        scopeKind: "dimension_tags",
        selector: { Entity: ["Zurich"], Account: ["Expense"] },
      },
      { ...config.scopes[1], name: "Global work" },
    ],
    assignments: [
      ["exact-access", "views.read", "publication"],
      ["tag-access", "facts.write", "allocated"],
      ["all-access", "application.enter", "all"],
      ["unavailable-access", "views.read", "missing-scope"],
    ].map(([assignmentId, action, scopeId]) => ({
      assignmentId,
      groupId: "planners",
      roleId: "contributor",
      privileges: [{ action, scopeId }],
    })),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => configurationResponse(current)),
  );
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{ ...catalog, functions: { [prefix + "read"]: {} } }}
    />,
  );
  const search = await screen.findByRole("searchbox", {
    name: "Find assignments",
  });
  for (const [query, assignmentId] of [
    ["Publication", "exact-access"],
    ["forecast_2027", "exact-access"],
    ["saved_view", "exact-access"],
    ["Entity", "tag-access"],
    ["zurich", "tag-access"],
    ["Expense", "tag-access"],
    ["Entire application", "all-access"],
    ["missing-scope", "unavailable-access"],
  ]) {
    fireEvent.change(search, { target: { value: query } });
    const openers = screen.getAllByRole("button", {
      name: /^Open assignment /,
    });
    expect(openers).toHaveLength(1);
    expect(openers[0]).toHaveAccessibleName(`Open assignment ${assignmentId}`);
    fireEvent.click(openers[0]);
    expect(screen.getByText(`Assignment · ${assignmentId}`)).toBeVisible();
    expect(screen.getByLabelText("Application role")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Preview assignment" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All assignments" }));
    expect(search).toHaveValue(query);
    expect(openers[0]).toHaveFocus();
  }
  fireEvent.change(search, { target: { value: "Unknown resource" } });
  expect(
    screen.queryByRole("button", { name: /^Open assignment / }),
  ).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("allows a read-only administrator to search assignment scopes without enabling fields or preview", async () => {
  const large = {
    ...savedConfiguration,
    scopes: [
      ...savedConfiguration.scopes,
      ...Array.from({ length: 20 }, (_, index) => ({
        ...savedConfiguration.scopes[0],
        scopeId: `scope-${index}`,
        name: `Scope ${index}`,
      })),
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => configurationResponse(large)),
  );
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{
        ...catalog,
        functions: { "security.application.authorization.read": {} },
      }}
      targetAssignmentId="planning-access"
    />,
  );
  expect(await screen.findByLabelText("Application role")).toBeDisabled();
  expect(screen.getByLabelText("Eligible group")).toBeDisabled();
  const work = within(
    screen.getByRole("group", { name: "Write planning data" }),
  );
  fireEvent.click(work.getByRole("button", { name: "Change scopes" }));
  expect(work.getByRole("searchbox")).toBeEnabled();
  fireEvent.change(work.getByRole("searchbox"), {
    target: { value: "Night shift" },
  });
  expect(work.getByRole("checkbox")).toBeDisabled();
  expect(
    screen.queryByRole("button", { name: "Preview assignment" }),
  ).not.toBeInTheDocument();
});

it("cancels a requested-assignment continuation when its application is left", async () => {
  let finish!: (value: Response) => void;
  let pendingSignal: AbortSignal | undefined;
  const fetch = vi.fn(async (_path: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.applicationId === "another-application")
      return configurationResponse({
        ...config,
        applicationId: "another-application",
      });
    if (body.program.arguments.collection) {
      pendingSignal = init?.signal as AbortSignal;
      return new Promise<Response>((done) => {
        finish = done;
      });
    }
    return configurationResponse({
      ...config,
      complete: false,
      nextAfter: { ...config.nextAfter, assignments: "earlier-access" },
    });
  });
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <AuthorizationAssignments
      app={app}
      catalog={catalog}
      targetAssignmentId="planning-access"
    />,
  );
  await waitFor(() => expect(finish).toBeDefined());
  view.rerender(
    <AuthorizationAssignments
      app={{ ...app, applicationId: "another-application" }}
      catalog={catalog}
      targetAssignmentId="planning-access"
    />,
  );
  expect(pendingSignal?.aborted).toBe(true);
  await act(async () => finish(configurationResponse()));
  await screen.findByText(
    "The requested assignment is no longer available in the current configuration.",
  );
  expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
});
function navigationView() {
  function surface(visible: boolean, currentCatalog = catalog) {
    return (
      <ViewMemoryProvider identity="access-manager">
        {visible && (
          <AuthorizationAssignments app={app} catalog={currentCatalog} />
        )}
      </ViewMemoryProvider>
    );
  }
  const mounted = render(surface(true));
  return {
    leave: () => mounted.rerender(surface(false)),
    return: (currentCatalog = catalog) =>
      mounted.rerender(surface(true, currentCatalog)),
  };
}

it.each(["generic expiry", "unrelated refusal"])(
  "keeps the original request unresolved after %s",
  async (kind) => {
    fixture();
    const transport = vi.mocked(fetch).getMockImplementation()!;
    let effects = 0;
    let checks = 0;
    vi.mocked(fetch).mockImplementation(async (path, init) => {
      const body = JSON.parse(String(init?.body));
      if (
        path === "/api/security" &&
        body.program.function === prefix + "apply"
      ) {
        if (++effects === 1) throw new TypeError("Reply lost");
        return Response.json(
          { code: "OPERATION_ADMISSION_EXPIRED" },
          { status: 400 },
        );
      }
      if (body.program.function === "security.application.receipt.read") {
        checks++;
        if (kind === "generic expiry")
          return Response.json(
            { code: "SECURITY_RECEIPT_UNAVAILABLE" },
            { status: 400 },
          );
        return Response.json({
          languageVersion: 2,
          function: body.program.function,
          result: {
            ...app,
            operationId: body.program.arguments.operationId,
            outcome: "NotApplied",
            action: "application-group-access.set",
            refusalCode: "APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED",
            actorDigest: digest,
            commandDigest: digest,
            payloadDigest: digest,
            committedAt: "2026-12-01T20:00:00Z",
          },
        });
      }
      return transport(path, init);
    });
    const view = navigationView();
    fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open role Contributor" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview role" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply access change" }),
    );
    await screen.findByText("The reply did not confirm the security change.");
    view.leave();
    view.return({
      ...catalog,
      functions: {
        ...catalog.functions,
        "security.application.receipt.read": {},
      },
    });
    const check = await screen.findByRole("button", {
      name: "Check original security change",
    });
    await waitFor(() => expect(check).toBeEnabled());
    fireEvent.click(check);
    if (kind === "generic expiry") {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Retry original security change",
        }),
      );
      await screen.findByText(
        "The retry could not confirm the original security change.",
      );
    } else
      await screen.findByText(
        "The receipt could not confirm the original security change.",
      );
    expect(checks).toBe(1);
    expect(
      screen.queryByRole("button", { name: "Review change again" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Original security change" }),
    ).toBeVisible();
  },
);

it.each([
  [
    "Roles",
    "Open role Contributor",
    "Role name",
    "Retained role",
    "Preview role",
    "receipt",
  ],
  [
    "Resource scopes",
    "Open resource scope Night shift",
    "Scope name",
    "Retained scope",
    "Preview scope",
    "reply",
  ],
  [
    "Assignments",
    "Open assignment planning-access",
    "Eligible group",
    "planners",
    "Preview assignment",
    "receipt",
  ],
])(
  "restores an expired %s proposal after navigation and requires fresh review",
  async (panel, open, field, value, preview, recovery) => {
    fixture();
    const transport = vi.mocked(fetch).getMockImplementation()!;
    const effects: Array<{
      idempotencyKey: string;
      program: { arguments: { changes: unknown[] } };
    }> = [];
    let admissions = 0;
    let checks = 0;
    let reviewedAgain = false;
    let readFailure = false;
    vi.mocked(fetch).mockImplementation(async (path, init) => {
      const body = JSON.parse(String(init?.body));
      const fn = body.program?.function;
      if (path === "/api/operation-admission")
        return operationAdmissionResponse((++admissions).toString(16));
      if (fn === prefix + "read") {
        if (readFailure)
          return Response.json({ code: "READ_FAILED" }, { status: 503 });
        return configurationResponse();
      }
      if (fn === prefix + "apply") {
        effects.push(body);
        if (reviewedAgain)
          return Response.json({
            languageVersion: 2,
            function: fn,
            result: { ...app, changed: true, revision: 5 },
          });
        if (effects.length === 1 || recovery === "receipt")
          throw new TypeError("Reply lost");
        return Response.json(
          { code: "APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED" },
          { status: 400 },
        );
      }
      if (fn === "security.application.receipt.read") {
        if (++checks === 1)
          return Response.json(
            { code: "SECURITY_RECEIPT_UNAVAILABLE" },
            { status: 400 },
          );
        return Response.json({
          languageVersion: 2,
          function: fn,
          result: {
            ...app,
            operationId: body.program.arguments.operationId,
            action: "application-authorization.apply",
            outcome: "NotApplied",
            refusalCode: "APPLICATION_AUTHORIZATION_ADMISSION_EXPIRED",
            committedAt: "2026-12-01T20:00:00Z",
            actorDigest: digest,
            commandDigest: digest,
            payloadDigest: digest,
          },
        });
      }
      return transport(path, init);
    });
    const current = {
      ...catalog,
      functions: {
        ...catalog.functions,
        "security.application.receipt.read": {},
      },
    };
    const view = navigationView();
    fireEvent.click(await screen.findByRole("button", { name: panel }));
    fireEvent.click(screen.getByRole("button", { name: open }));
    if (field !== "Eligible group")
      fireEvent.change(screen.getByLabelText(field), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: preview }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply access change" }),
    );
    await screen.findByRole("region", { name: "Original security change" });
    view.leave();
    view.return(current);
    const check = await screen.findByRole("button", {
      name: "Check original security change",
    });
    await waitFor(() => expect(check).toBeEnabled());
    fireEvent.click(check);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Retry original security change",
      }),
    );
    await waitFor(() => expect(effects).toHaveLength(2));
    expect(effects[1]).toEqual(effects[0]);
    if (recovery === "receipt") {
      await waitFor(() =>
        expect(
          screen.getByRole("button", {
            name: "Check original security change",
          }),
        ).toBeEnabled(),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Check original security change" }),
      );
    }
    await screen.findByRole("button", { name: "Review change again" });
    view.leave();
    view.return(current);
    const review = await screen.findByRole("button", {
      name: "Review change again",
    });
    await waitFor(() => expect(review).toBeEnabled());
    // A failed fresh configuration read must retain the proposal and old outcome.
    readFailure = true;
    fireEvent.click(review);
    await screen.findByText(
      "The access configuration could not be loaded. Retry to read the current configuration.",
    );
    expect(
      screen.getByRole("button", { name: "Review change again" }),
    ).toBeEnabled();
    readFailure = false;
    fireEvent.click(
      screen.getByRole("button", { name: "Review change again" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(field)).toHaveValue(value),
    );
    expect(effects).toHaveLength(2);
    expect(admissions).toBe(1);
    expect(
      screen.queryByRole("button", { name: "Apply access change" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: preview }));
    reviewedAgain = true;
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply access change" }),
    );
    await waitFor(() => expect(effects).toHaveLength(3));
    expect(admissions).toBe(2);
    expect(effects[2].idempotencyKey).not.toBe(effects[0].idempotencyKey);
    expect(effects[2].program.arguments.changes).toEqual(
      effects[0].program.arguments.changes,
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Original security change" }),
      ).not.toBeInTheDocument(),
    );
  },
);

it.each([
  [
    "Assignments",
    "Find assignments",
    "planning-access",
    "Open assignment planning-access",
    "Application role",
    "",
    "contributor",
    "All assignments",
  ],
  [
    "Roles",
    "Find roles",
    "contributor",
    "Open role Contributor",
    "Role name",
    "Unsaved role",
    "Current contributor",
    "All roles",
  ],
  [
    "Resource scopes",
    "Find resource scopes",
    "night",
    "Open resource scope Night shift",
    "Scope name",
    "Unsaved scope",
    "Current night shift",
    "All resource scopes",
  ],
])(
  "returns to the current %s object and catalogue search without retaining edits",
  async (panel, search, query, opener, field, draft, current, close) => {
    fixture();
    vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
    const view = navigationView();
    fireEvent.click(await screen.findByRole("button", { name: panel }));
    fireEvent.change(screen.getByRole("searchbox", { name: search }), {
      target: { value: query },
    });
    fireEvent.click(screen.getByRole("button", { name: opener }));
    fireEvent.change(screen.getByLabelText(field), {
      target: { value: draft },
    });
    view.leave();
    let finish!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    view.return();
    expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
    await act(async () =>
      finish(
        configurationResponse({
          ...savedConfiguration,
          roles: [{ ...config.roles[0], name: "Current contributor" }],
          scopes: config.scopes.map((scope) =>
            scope.scopeId === "night"
              ? { ...scope, name: "Current night shift" }
              : scope,
          ),
        }),
      ),
    );
    expect(await screen.findByLabelText(field)).toHaveValue(current);
    fireEvent.click(screen.getByRole("button", { name: close }));
    expect(screen.getByRole("searchbox", { name: search })).toHaveValue(query);
    expect(screen.getByRole("searchbox", { name: search })).toHaveFocus();
    view.leave();
    vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
    view.return();
    await screen.findByRole("searchbox", { name: search });
    expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.map(
          ([, init]) => JSON.parse(String(init?.body)).program.function,
        ),
    ).toEqual([prefix + "read", prefix + "read", prefix + "read"]);
  },
);

it("forgets a removed assignment after a fresh complete read", async () => {
  fixture();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  const view = navigationView();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open assignment planning-access",
    }),
  );
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse(config));
  view.return();
  expect(
    await screen.findByText(
      /previously open assignment is no longer available/,
    ),
  ).toBeVisible();
  expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse(config));
  view.return();
  await screen.findByRole("button", { name: "New assignment" });
  expect(
    screen.queryByText(/previously open assignment/),
  ).not.toBeInTheDocument();
});

it("reads the remaining snapshot before reopening a remembered assignment", async () => {
  fixture();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  const view = navigationView();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open assignment planning-access",
    }),
  );
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(
    configurationResponse({
      ...config,
      complete: false,
      nextAfter: { ...config.nextAfter, assignments: "earlier-access" },
    }),
  );
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  view.return();
  expect(await screen.findByLabelText("Application role")).toHaveValue(
    "contributor",
  );
  expect(
    JSON.parse(String(vi.mocked(fetch).mock.calls[2][1]?.body)).program
      .arguments,
  ).toEqual({
    collection: "assignments",
    after: "earlier-access",
    expectedSnapshot: config.snapshotToken,
    limit: 100,
  });
});

it("does not reuse another authority's selection or search", async () => {
  fixture();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  const view = navigationView();
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find assignments" }),
    { target: { value: "planning" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Open assignment planning-access" }),
  );
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  view.return({ ...catalog, revisions: { ...catalog.revisions, security: 5 } });
  expect(
    await screen.findByRole("searchbox", { name: "Find assignments" }),
  ).toHaveValue("");
  expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
});

it("withholds remembered assignment fields when the return read is denied", async () => {
  fixture();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  const view = navigationView();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open assignment planning-access",
    }),
  );
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ code: "ACCESS_DENIED" }), { status: 403 }),
  );
  view.return();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "could not be loaded",
  );
  expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
  expect(screen.queryByText("planning-access")).not.toBeInTheDocument();
});

it.each([
  ["Assignments", "New assignment", "Eligible group"],
  ["Roles", "New role", "Role name"],
  ["Resource scopes", "New resource scope", "Scope name"],
])(
  "does not treat a new %s draft as a remembered object",
  async (panel, create, field) => {
    fixture();
    const view = navigationView();
    fireEvent.click(await screen.findByRole("button", { name: panel }));
    fireEvent.click(screen.getByRole("button", { name: create }));
    expect(screen.getByLabelText(field)).toBeVisible();
    view.leave();
    view.return();
    await screen.findByRole("button", { name: create });
    expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
  },
);

it("retains the loaded catalogue page and clamps it to a shorter fresh result", async () => {
  fixture();
  const many = {
    ...config,
    assignments: Array.from({ length: 55 }, (_, index) => ({
      ...savedConfiguration.assignments[0],
      assignmentId: `assignment-${index}`,
    })),
  };
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse(many));
  const view = navigationView();
  fireEvent.click(
    await screen.findByRole("button", { name: "Next assignments" }),
  );
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse(many));
  view.return();
  expect(
    await screen.findByRole("button", {
      name: "Open assignment assignment-54",
    }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Open assignment assignment-0" }),
  ).not.toBeInTheDocument();
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  view.return();
  expect(
    await screen.findByRole("button", {
      name: "Open assignment planning-access",
    }),
  ).toBeVisible();
});

it("keeps unconfirmed security recovery ahead of remembered assignment inspection", async () => {
  const requests = fixture(true, true);
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  const view = navigationView();
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open assignment planning-access",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview assignment" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Apply access change" }),
  );
  await screen.findByRole("region", { name: "Original security change" });
  view.leave();
  vi.mocked(fetch).mockResolvedValueOnce(configurationResponse());
  view.return();
  await screen.findByRole("searchbox", { name: "Find assignments" });
  expect(
    screen.getByText(/original security change is unconfirmed/),
  ).toBeVisible();
  expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
  expect(
    requests.filter(
      (request) =>
        request.path === "/api/security" &&
        request.program?.function === prefix + "apply",
    ),
  ).toHaveLength(1);
});

it.each(["current", "removed"])(
  "reads the %s assignment after receipt recovery across navigation",
  async (state) => {
    const requests = fixture(true, true);
    const transport = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((path, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program?.function === prefix + "read") {
        const recovered = requests.some(
          (request) =>
            request.program?.function === "security.application.receipt.read",
        );
        return Promise.resolve(
          configurationResponse(
            state === "removed" && recovered
              ? { ...savedConfiguration, assignments: [] }
              : savedConfiguration,
          ),
        );
      }
      return transport(path, init);
    });
    const view = navigationView();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Open assignment planning-access",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview assignment" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply access change" }),
    );
    await screen.findByRole("region", { name: "Original security change" });
    view.leave();
    view.return({
      ...catalog,
      functions: {
        ...catalog.functions,
        "security.application.receipt.read": {},
      },
    });
    const check = await screen.findByRole("button", {
      name: "Check original security change",
    });
    await waitFor(() => expect(check).toBeEnabled());
    expect(screen.queryByLabelText("Application role")).not.toBeInTheDocument();
    fireEvent.click(check);
    if (state === "current") {
      expect(await screen.findByLabelText("Application role")).toHaveValue(
        "contributor",
      );
    } else {
      expect(
        await screen.findByText(
          "The previously open assignment is no longer available in the current configuration.",
        ),
      ).toBeVisible();
      expect(
        screen.queryByLabelText("Application role"),
      ).not.toBeInTheDocument();
    }
    expect(
      screen.queryByRole("region", { name: "Original security change" }),
    ).not.toBeInTheDocument();
    expect(
      requests.filter(
        (request) =>
          request.path === "/api/security" &&
          request.program?.function === prefix + "apply",
      ),
    ).toHaveLength(1);
  },
);

it("preserves the role catalogue filter and returns keyboard focus after inspection", async () => {
  fixture();
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
  const search = screen.getByRole("searchbox", { name: "Find roles" });
  fireEvent.change(search, { target: { value: "Contributor" } });
  const open = screen.getByRole("button", { name: "Open role Contributor" });
  fireEvent.click(open);
  expect(screen.getByRole("heading", { name: "Contributor" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "All roles" }));
  expect(search).toHaveValue("Contributor");
  expect(open).toHaveFocus();
});

it("retains a role draft after access context changes and requires explicit discard before reload", async () => {
  const requests = fixture();
  const view = render(<AuthorizationAssignments app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Open role Contributor" }),
  );
  fireEvent.change(screen.getByLabelText("Role name"), {
    target: { value: "Production planner" },
  });
  view.rerender(
    <AuthorizationAssignments
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 5 } }}
    />,
  );
  expect(screen.getByLabelText("Role name")).toHaveValue("Production planner");
  expect(screen.getByLabelText("Role name")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Preview role" })).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent("Access context changed");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Refresh assignments" }));
  expect(confirm).toHaveBeenCalledWith(
    "Discard the current role draft and reload?",
  );
  expect(requests).toHaveLength(1);
  expect(screen.getByLabelText("Role name")).toHaveValue("Production planner");
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh assignments" }));
  await screen.findByRole("button", { name: "Open role Contributor" });
  expect(requests).toHaveLength(2);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("ignores a delayed first read after access context changes and allows retry", async () => {
  fixture();
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(<AuthorizationAssignments app={app} catalog={catalog} />);
  view.rerender(
    <AuthorizationAssignments
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 5 } }}
    />,
  );
  await act(async () =>
    finish(
      new Response(
        JSON.stringify({
          languageVersion: 2,
          function: prefix + "read",
          result: config,
        }),
      ),
    ),
  );
  expect(
    screen.queryByRole("button", { name: "New assignment" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry assignments" }));
  expect(
    await screen.findByRole("button", { name: "New assignment" }),
  ).toBeEnabled();
});

it("keeps perform and delegate permissions independent in a grouped role edit", async () => {
  const requests = fixture();
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        languageVersion: 2,
        function: prefix + "read",
        result: {
          ...config,
          actions: [
            ...config.actions,
            {
              action: "delegate.facts.write",
              scopeKinds: ["dimension_tags"],
              canDelegate: true,
            },
            {
              action: "roles.manage",
              scopeKinds: ["entire_application"],
              canDelegate: false,
            },
          ],
        },
      }),
    ),
  );
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Open role Contributor" }),
  );
  expect(screen.getByLabelText("Write planning data")).toBeChecked();
  expect(
    screen.getByLabelText("Delegate permission: Write planning data"),
  ).not.toBeChecked();
  expect(screen.getByLabelText("Manage role definitions")).toBeDisabled();
  fireEvent.click(
    screen.getByLabelText("Delegate permission: Write planning data"),
  );
  fireEvent.click(screen.getByLabelText("Write planning data"));
  fireEvent.click(screen.getByRole("button", { name: "Preview role" }));
  await screen.findByRole("button", { name: "Apply access change" });
  expect(
    requests.find((row) => row.program?.function === prefix + "preview")
      ?.program?.arguments.changes,
  ).toEqual([
    {
      op: "putRole",
      roleId: "contributor",
      name: "Contributor",
      actions: ["application.enter", "delegate.facts.write"],
    },
  ]);
  expect(requests.some((row) => row.path === "/api/operation-admission")).toBe(
    false,
  );
});

it.each(["valid", "missing"] as const)(
  "requires the server to review a linked duty before apply (%s)",
  async (review) => {
    const requests = fixture(false, false, review);
    render(<AuthorizationAssignments app={app} catalog={catalog} />);
    fireEvent.click(
      screen.getByRole("button", { name: /^(Refresh|Retry) assignments$/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open role Contributor" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Forecast:prepare" }));
    fireEvent.click(screen.getByRole("button", { name: "Preview role" }));
    if (review === "valid") {
      expect(
        await screen.findByText("Planning duties to add · Forecast:prepare"),
      ).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Apply access change" }),
      ).toBeEnabled();
    } else {
      expect(await screen.findByRole("alert")).toHaveTextContent(
        /could not approve/,
      );
      expect(
        screen.queryByRole("button", { name: "Apply access change" }),
      ).not.toBeInTheDocument();
    }
    expect(
      requests.find((r) => r.program?.function === prefix + "preview")?.program
        ?.arguments.changes,
    ).toMatchObject([
      {
        op: "putRole",
        roleId: "contributor",
        workflowDuties: ["Forecast:prepare"],
      },
    ]);
    expect(requests.some((r) => r.path === "/api/operation-admission")).toBe(
      false,
    );
  },
);

it("reviews one group, role and exact scopes before sending an admitted effect", async () => {
  const requests = fixture(true);
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  fireEvent.click(
    screen.getByRole("button", { name: /^(Refresh|Retry) assignments$/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "New assignment" }),
  );
  fireEvent.change(screen.getByLabelText("Eligible group"), {
    target: { value: "planners" },
  });
  fireEvent.change(screen.getByLabelText("Application role"), {
    target: { value: "contributor" },
  });
  expect(
    screen.getByRole("button", { name: "Preview assignment" }),
  ).toBeDisabled();
  fireEvent.click(
    within(
      screen.getByRole("group", { name: "Write planning data" }),
    ).getByRole("checkbox", { name: /Night shift/ }),
  );
  fireEvent.click(
    within(
      screen.getByRole("group", { name: "Open the application" }),
    ).getByRole("checkbox", { name: /Open application/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview assignment" }));
  expect(
    await screen.findByRole("heading", { name: "Proposed assignment" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "Effect on your own access" }),
  ).not.toBeInTheDocument();
  expect(requests.some((r) => r.program?.function === prefix + "apply")).toBe(
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply access change" }));
  await waitFor(() =>
    expect(
      requests.filter(
        (r) =>
          r.path === "/api/security" &&
          r.program?.function === prefix + "apply",
      ),
    ).toHaveLength(1),
  );
  expect(
    await screen.findByText("Saved application authorization."),
  ).toBeVisible();
  expect(
    screen.queryByRole("heading", {
      name: "Effect on the requesting administrator",
    }),
  ).not.toBeInTheDocument();
  const args = requests.find((r) => r.program?.function === prefix + "preview")!
    .program!.arguments;
  expect(args).toMatchObject({
    expectedRevision: 4,
    changes: [
      {
        op: "putAssignment",
        groupId: "planners",
        roleId: "contributor",
        privileges: [
          { action: "facts.write", scopeId: "night" },
          { action: "application.enter", scopeId: "all" },
        ],
      },
    ],
  });
  expect(
    requests.find((r) => r.path === "/api/operation-admission")!.program
      ?.arguments,
  ).toEqual({ ...args, reviewDigest: digest });
  expect(
    requests.find(
      (r) =>
        r.path === "/api/security" && r.program?.function === prefix + "apply",
    ),
  ).toMatchObject({
    confirmed: true,
    idempotencyKey: expect.stringMatching(/^oa1_/),
    program: { arguments: { ...args, reviewDigest: digest } },
  });
});

it("invalidates reviewed changes when a role or scope changes and never auto-activates a staged model", async () => {
  const requests = fixture();
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  fireEvent.click(
    screen.getByRole("button", { name: /^(Refresh|Retry) assignments$/ }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Roles" }));
  fireEvent.click(screen.getByRole("button", { name: "New role" }));
  fireEvent.change(screen.getByLabelText("Role name"), {
    target: { value: "Machine planner" },
  });
  fireEvent.click(screen.getByLabelText("Write planning data"));
  fireEvent.click(screen.getByRole("button", { name: "Preview role" }));
  expect(
    await screen.findByRole("button", { name: "Apply access change" }),
  ).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Role name"), {
    target: { value: "Production planner" },
  });
  expect(
    screen.queryByRole("button", { name: "Apply access change" }),
  ).toBeNull();
  expect(
    requests.filter((r) => r.path === "/api/operation-admission"),
  ).toHaveLength(0);
});

it("reviews and removes named tags selected on an earlier page without changing other dimensions", async () => {
  const requests = fixture();
  const baseFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const program = JSON.parse(String(init.body)).program;
      if (program?.function !== prefix + "tags.list")
        return baseFetch(path, init);
      const after = program.arguments.after;
      return new Response(
        JSON.stringify({
          result: {
            workspaceId: app.workspaceId,
            applicationId: app.applicationId,
            snapshotToken: "a".repeat(64),
            tags: after
              ? [
                  {
                    dimensionId: "Shift",
                    dimensionName: "Working shift",
                    tagId: "Night",
                    tagName: "Night operations",
                  },
                ]
              : [
                  {
                    dimensionId: "Entity",
                    dimensionName: "Business unit",
                    tagId: "EMEA",
                    tagName: "Regional operations",
                  },
                ],
            nextAfter: after ? null : { dimensionId: "Entity", tagId: "EMEA" },
          },
        }),
      );
    }),
  );
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{
        ...catalog,
        functions: { ...catalog.functions, [prefix + "tags.list"]: {} },
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Resource scopes" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "New resource scope" }));
  fireEvent.change(screen.getByLabelText("Scope name"), {
    target: { value: "Regional night planning" },
  });
  fireEvent.change(screen.getByLabelText("Selection type"), {
    target: { value: "dimension_tags" },
  });
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Next eligible tags" }));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Night operations · Night" }),
  );
  const selected = screen.getByRole("region", { name: "Selected tags" });
  expect(selected).toHaveTextContent("Regional operations");
  expect(selected).toHaveTextContent("Night operations");
  fireEvent.click(
    within(selected).getByRole("button", {
      name: "Remove Regional operations · EMEA from Business unit · Entity",
    }),
  );
  expect(selected).not.toHaveTextContent("Regional operations");
  expect(selected).toHaveTextContent("Night operations");
  fireEvent.click(screen.getByRole("button", { name: "Preview scope" }));
  await screen.findByRole("button", { name: "Apply access change" });
  expect(
    requests.find((r) => r.program?.function === prefix + "preview")?.program
      ?.arguments,
  ).toMatchObject({
    changes: [
      {
        op: "putScope",
        name: "Regional night planning",
        scopeKind: "dimension_tags",
        selector: { Shift: ["Night"] },
      },
    ],
  });
});

it("uses scoped tag choices to build a typed dimensional scope", async () => {
  const requests = fixture();
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "security.application.authorization.tags.list": {},
        },
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /^(Refresh|Retry) assignments$/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Resource scopes" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "New resource scope" }));
  fireEvent.change(screen.getByLabelText("Scope name"), {
    target: { value: "Night coverage" },
  });
  fireEvent.change(screen.getByLabelText("Selection type"), {
    target: { value: "dimension_tags" },
  });
  expect(screen.getByRole("button", { name: "Preview scope" })).toBeDisabled();
  fireEvent.click(await screen.findByRole("checkbox", { name: "Night" }));
  fireEvent.click(screen.getByRole("button", { name: "Preview scope" }));
  await screen.findByRole("button", { name: "Apply access change" });
  expect(
    requests.find((r) => r.program?.function === prefix + "preview")!.program!
      .arguments,
  ).toMatchObject({
    changes: [
      {
        op: "putScope",
        name: "Night coverage",
        scopeKind: "dimension_tags",
        selector: { Shift: ["Night"] },
      },
    ],
  });
});

it("creates the first exact scope from an eligible saved view", async () => {
  const requests = fixture();
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          [prefix + "objects.list"]: {},
        },
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /^(Refresh|Retry) assignments$/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Resource scopes" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "New resource scope" }));
  fireEvent.change(screen.getByLabelText("Scope name"), {
    target: { value: "Press view" },
  });
  fireEvent.change(screen.getByLabelText("Selection type"), {
    target: { value: "exact_object" },
  });
  await screen.findByRole("option", { name: "Press hours · press-capacity" });
  fireEvent.change(screen.getByLabelText("Saved view"), {
    target: { value: "press-capacity" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview scope" }));
  await screen.findByRole("button", { name: "Apply access change" });
  expect(
    requests.find((r) => r.program?.function === prefix + "preview")?.program
      ?.arguments,
  ).toMatchObject({
    changes: [
      {
        op: "putScope",
        name: "Press view",
        scopeKind: "exact_object",
        selector: { objectType: "saved_view", objectId: "press-capacity" },
      },
    ],
  });
});

it("keeps a partial configuration read-only and drops it if continuation becomes stale", async () => {
  const fetch = vi.fn(async (_path: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    if (args.collection)
      return new Response(
        JSON.stringify({ code: "AUTHORIZATION_CONFIGURATION_STALE" }),
        { status: 409 },
      );
    return new Response(
      JSON.stringify({
        result: {
          ...config,
          complete: false,
          nextAfter: { ...config.nextAfter, roles: "contributor" },
        },
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);
  render(<AuthorizationAssignments app={app} catalog={catalog} />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "could not be loaded",
  );
  expect(
    screen.queryByRole("button", { name: "Preview assignment" }),
  ).toBeNull();
  expect(
    JSON.parse(String(fetch.mock.calls[1][1].body)).program.arguments,
  ).toEqual({
    collection: "roles",
    after: "contributor",
    expectedSnapshot: config.snapshotToken,
    limit: 100,
  });
});

it("recovers one access change and clears its completion when starting another task", async () => {
  const requests = fixture(true, true);
  render(
    <AuthorizationAssignments
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "security.application.receipt.read": {},
        },
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /^(Refresh|Retry) assignments$/ }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "New assignment" }),
  );
  fireEvent.change(screen.getByLabelText("Eligible group"), {
    target: { value: "planners" },
  });
  fireEvent.change(screen.getByLabelText("Application role"), {
    target: { value: "contributor" },
  });
  fireEvent.click(
    within(
      screen.getByRole("group", { name: "Write planning data" }),
    ).getByRole("checkbox", { name: /Night shift/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview assignment" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Apply access change" }),
  );
  const check = await screen.findByRole("button", {
    name: "Check original security change",
  });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  const notice = "The original application authorization change was recorded.";
  expect(await screen.findByText(notice)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Check original security change" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", {
      name: "Effect on the requesting administrator",
    }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Resource scopes" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "New resource scope" }),
  );
  expect(screen.getByLabelText("Scope name")).toHaveValue("");
  expect(screen.queryByText(notice)).not.toBeInTheDocument();
  expect(
    requests.filter(
      (r) =>
        r.path === "/api/security" && r.program?.function === prefix + "apply",
    ),
  ).toHaveLength(1);
});
