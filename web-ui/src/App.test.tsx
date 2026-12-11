import { browserIdentityFixture } from "./test-setup";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import {
  App,
  applicationPageVisible,
  applicationDestinationTarget,
  browserLogoutPath,
  editableShortcutTarget,
  Overview,
  presentationRouteHash,
  readPresentationRoute,
  runtimeBuildFingerprint,
  shareableViewUrl,
} from "./App";
import { MyWork } from "./MyWork";
import {
  WORKFLOW_LIST,
  WORKFLOW_READ,
  WORKFLOW_START,
} from "./WorkflowStarter";
import { resetUnsavedWorkForTests, setUnsavedWork } from "./unsaved-work";
import {
  resetBrowserLifecycleForTests,
  setBrowserLifecycle,
} from "./browser-lifecycle";
import { resolveWorkflowDestination } from "./workflow-destination";
import type {
  MetadataDestination,
  MetadataNavigationDimension,
  MetadataSection,
} from "./metadata-navigation";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

it("keeps inspected tasks available while assigned work is pending and after its read fails", async () => {
  let finishWork: (value: Response) => void = () => undefined;
  const work = new Promise<Response>((resolve) => {
    finishWork = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (String(url) === "/api/tasks")
        return new Response(
          JSON.stringify({
            tasks: [
              {
                taskId: "one",
                sequence: 1,
                function: "facts.numeric.batch",
                status: "Running",
                progressState: "inProgress",
              },
            ],
            hasMore: false,
            nextSequence: 1,
          }),
        );
      return work;
    }),
  );
  render(
    <Overview
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Reader", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: { "application.workflow.worklist": {} },
        revisions: { metadata: 1, data: 2, policy: 3, security: 4, commit: 5 },
      }}
      go={vi.fn()}
    />,
  );
  await screen.findByText("Update numeric data");
  expect(screen.getByText("Loading assigned work…")).toBeVisible();
  expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
    /^—$/,
  );
  await act(async () =>
    finishWork(
      new Response(JSON.stringify({ error: "WORK_READ_FAILED" }), {
        status: 400,
      }),
    ),
  );
  expect(
    await screen.findByText(
      "Assigned work could not be loaded. Open My Work to retry.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Update numeric data")).toBeVisible();
  expect(
    screen.getByText("In progress").parentElement?.querySelector("strong"),
  ).toHaveTextContent(/^1$/);
});

vi.mock("./MetadataWorkspace", () => ({
  MetadataWorkspace: ({
    app,
    catalog,
    section,
    dimensionId,
    onNavigate,
    onDimensionsChange,
  }: {
    app?: ApplicationSummary;
    catalog: ApplicationCatalog | null;
    section: MetadataSection;
    dimensionId?: string;
    onNavigate: (destination: MetadataDestination) => void;
    onDimensionsChange: (
      dimensions: MetadataNavigationDimension[],
      metadataRevision: number,
    ) => void;
  }) => (
    <section aria-label="Metadata navigation fixture">
      <p>Metadata application: {app?.applicationId || "none"}</p>
      <p>Metadata section: {section}</p>
      <p>Metadata dimension: {dimensionId || "none"}</p>
      <button onClick={() => onNavigate({ section: "reference" })}>
        Function reference
      </button>
      <button
        onClick={() =>
          onNavigate({ section: "members", dimensionId: "Account" })
        }
      >
        Open account members
      </button>
      <button
        onClick={() =>
          onNavigate({ section: "relationships", dimensionId: "Account" })
        }
      >
        Open account relationships
      </button>
      <button
        onClick={() =>
          onDimensionsChange(
            [
              {
                dimension_id: "Account",
                name: "Current catalogue dimension",
                model_role: "Account",
                status: "Active",
              },
            ],
            catalog?.revisions.metadata ?? 0,
          )
        }
      >
        Publish metadata navigation
      </button>
    </section>
  ),
}));

afterEach(() => {
  resetUnsavedWorkForTests();
  resetBrowserLifecycleForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("keeps the Model access directory open when browsable dimensions arrive", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=alpha&metadataSection=access",
  );
  render(<App />);
  await screen.findByText("Metadata application: alpha");
  fireEvent.click(
    screen.getByRole("button", { name: "Publish metadata navigation" }),
  );
  expect(screen.getByText("Metadata section: access")).toBeVisible();
  expect(screen.getByText("Metadata dimension: none")).toBeVisible();
  expect(
    new URLSearchParams(window.location.hash.split("?")[1]).has("dimension"),
  ).toBe(false);
});

it("round-trips an exact saved-view return from a member-list repair", () => {
  const returnView = {
    viewId: "planning-view",
    viewDigest: "a".repeat(64),
    analyticalRead: { semantics: "own" as const },
  };
  const hash = presentationRouteHash("lists", 1, {
    workspaceId: "ws",
    applicationId: "app",
    section: "lists",
    memberListId: "planning-scenarios",
    memberListReturnView: returnView,
  });
  expect(hash).toContain("&returnView=planning-view");
  window.history.replaceState(null, "", hash);
  expect(readPresentationRoute().focus.memberListReturnView).toEqual(
    returnView,
  );
  for (const invalid of [
    hash + "&returnView=other",
    hash.replace("returnRead=own", "returnRead=effective"),
    hash.replace("a".repeat(64), "bad"),
    hash.replace("#/lists/", "#/rules/"),
  ]) {
    window.history.replaceState(null, "", invalid);
    expect(readPresentationRoute().focus.memberListReturnView).toBeUndefined();
  }
});

it.each([
  ["data", "Transfers", "import"],
  ["rules", "Calculations", "rules"],
  ["lists", "Member lists", "lists"],
  ["security", "Access & policies", "security"],
  ["administration", "Application state", "lifecycle"],
])(
  "navigates %s breadcrumb ancestors within the exact application",
  async (page, label, defaultSection) => {
    metadataNavigationFixture();
    window.history.replaceState(
      null,
      "",
      `#/${page}/0?section=reference&workspace=ws&application=beta`,
    );
    render(<App />);
    const trail = within(
      screen.getByRole("navigation", { name: "Breadcrumb" }),
    );
    await waitFor(() =>
      expect(trail.getByRole("link", { name: "Beta model" })).toHaveAttribute(
        "href",
        "#/overview/1?workspace=ws&application=beta",
      ),
    );
    expect(trail.getByText("Function reference")).toHaveAttribute(
      "aria-current",
      "page",
    );
    // Application identity arrives before its current capability catalogue.
    // Wait for the authorized ancestor link, not just the application label.
    fireEvent.click(await trail.findByRole("link", { name: label }));
    await waitFor(() =>
      expect(window.location.hash).toBe(
        `#/${page}/1?section=${defaultSection}&workspace=ws&application=beta`,
      ),
    );
    fireEvent.click(trail.getByRole("link", { name: "Beta model" }));
    await waitFor(() =>
      expect(window.location.hash).toBe(
        "#/overview/1?workspace=ws&application=beta",
      ),
    );
  },
);

it("guards breadcrumb navigation and clears deeper metadata selections only after acceptance", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=alpha&metadataSection=relationships&dimension=Account&member=Revenue",
  );
  render(<App />);
  await screen.findByText("Metadata section: relationships");
  const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
  const original = window.location.hash;
  act(() => setUnsavedWork("breadcrumb-test", "Unsaved hierarchy", true));
  const dimension = trail.getByRole("link", { name: "Account" });
  dimension.focus();
  fireEvent.click(dimension);
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    "Unsaved hierarchy",
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(window.location.hash).toBe(original);
  expect(dimension).toHaveFocus();
  fireEvent.click(dimension);
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  await waitFor(() =>
    expect(window.location.hash).toBe(
      "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account",
    ),
  );
  fireEvent.click(trail.getByRole("link", { name: "Model" }));
  await waitFor(() =>
    expect(window.location.hash).toBe(
      "#/metadata/0?workspace=ws&application=alpha&metadataSection=dimensions",
    ),
  );
  expect(
    trail.queryByRole("link", { name: "Account" }),
  ).not.toBeInTheDocument();
});

it("uses the global home ancestor outside an application", async () => {
  metadataNavigationFixture();
  window.history.replaceState(null, "", "#/applications/0");
  render(<App />);
  await screen.findByRole("button", {
    name: "Choose application; current Application Alpha model ws ws / alpha",
  });
  const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
  expect(trail.queryByText("Alpha model")).not.toBeInTheDocument();
  expect(trail.getByRole("link", { name: "Open EPM" })).toHaveAttribute(
    "href",
    "#/home/0",
  );
  fireEvent.click(trail.getByRole("link", { name: "Open EPM" }));
  await waitFor(() => expect(window.location.hash).toBe("#/home/0"));
});

it("uses the server-side browser gateway logout boundary", () => {
  expect(browserLogoutPath()).toBe("/oidc/sign_out");
});

it("compares only authoritative runtime build identity for release reload", () => {
  expect(
    runtimeBuildFingerprint({
      sourceCommit: "a".repeat(40),
      packagedSchema: 262,
    }),
  ).toBe(
    runtimeBuildFingerprint({
      packagedSchema: 262,
      sourceCommit: "a".repeat(40),
    }),
  );
  expect(runtimeBuildFingerprint({ sourceCommit: "a".repeat(40) })).not.toBe(
    runtimeBuildFingerprint({ sourceCommit: "b".repeat(40) }),
  );
});

it("keeps saved-view navigation available when data-read access is withdrawn", () => {
  const catalog = {
    applicationAccess: {
      role: "Assigned",
      authorizationModel: "group_assignments" as const,
      roles: ["Planning readers"],
      workspaceAdministrator: false,
    },
    enabledCapabilities: [],
    functions: {},
    revisions: { metadata: 1, data: 1, policy: 1, security: 2, commit: 1 },
  };
  expect(
    applicationPageVisible("grid", {
      ...catalog,
      functions: { "grid.definition.list": {}, "grid.definition.read": {} },
    }),
  ).toBe(true);
  for (const functions of [
    {},
    { "grid.definition.list": {} },
    { "grid.definition.read": {} },
    { "grid.definition.save": {} },
  ])
    expect(applicationPageVisible("grid", { ...catalog, functions })).toBe(
      false,
    );
});

it.each(["application.rule.run", "python.program.run", "rules.expression.run"])(
  "shows Calculations to a Reader with an explicit %s capability",
  (operation) => {
    const reader = {
      applicationAccess: { role: "Reader", workspaceAdministrator: false },
      enabledCapabilities: [],
      functions: { [operation]: {} },
      revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    };
    expect(applicationPageVisible("rules", reader)).toBe(true);
    expect(applicationPageVisible("metadata", reader)).toBe(false);
    expect(applicationPageVisible("administration", reader)).toBe(false);
    expect(applicationPageVisible("rules", { ...reader, functions: {} })).toBe(
      false,
    );
  },
);

it.each([
  "application.rule.list",
  "application.rule.read",
  "application.rule.run.read",
  "python.program.read",
  "calculated.member.read",
  "python.schedule.read",
])("calculation inspection follows the granted %s capability", (operation) => {
  const reader = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: { [operation]: {} },
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  expect(applicationPageVisible("rules", reader)).toBe(true);
  expect(applicationDestinationTarget(["rules"], reader)).toEqual({
    target: "rules",
  });
  expect(applicationPageVisible("rules", { ...reader, functions: {} })).toBe(
    false,
  );
  expect(applicationPageVisible("administration", reader)).toBe(false);
  expect(
    applicationPageVisible("rules", {
      ...reader,
      applicationAccess: {
        ...reader.applicationAccess,
        role: "Assigned",
        authorizationModel: "group_assignments" as const,
      },
    }),
  ).toBe(true);
});

it.each(["Reader", "Editor", "Administrator", "Assigned"])(
  "omits the calculation workspace without calculation capabilities for %s",
  (role) => {
    const catalog = {
      applicationAccess: { role, workspaceAdministrator: false },
      enabledCapabilities: [],
      functions: { "metadata.member_list.list": {} },
      revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    };
    expect(applicationPageVisible("rules", catalog)).toBe(false);
    expect(applicationDestinationTarget(["rules"], catalog)).toBeUndefined();
  },
);

it("opens member-list inspection through the granted read capability for a Reader", () => {
  const reader = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: {
      "metadata.member_list.list": {},
      "metadata.member_list.read": {},
      "metadata.member_list.evaluate": {},
    },
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  expect(applicationPageVisible("lists", reader)).toBe(true);
  expect(applicationDestinationTarget(["metadata", "lists"], reader)).toEqual({
    target: "lists",
  });
  expect(applicationPageVisible("metadata", reader)).toBe(false);
  expect(applicationPageVisible("administration", reader)).toBe(false);
  expect(applicationPageVisible("lists", { ...reader, functions: {} })).toBe(
    false,
  );
  expect(
    applicationPageVisible("lists", {
      ...reader,
      applicationAccess: {
        ...reader.applicationAccess,
        role: "Assigned",
        authorizationModel: "group_assignments" as const,
      },
      functions: {},
    }),
  ).toBe(false);
});

it("keeps generic authoring and administration navigation role aware", () => {
  const reader = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: {},
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  expect(applicationPageVisible("metadata", reader)).toBe(false);
  expect(applicationPageVisible("lists", reader)).toBe(false);
  expect(applicationPageVisible("rules", reader)).toBe(false);
  expect(applicationPageVisible("administration", reader)).toBe(false);
  expect(applicationPageVisible("monitor", reader)).toBe(true);
  expect(applicationPageVisible("security", reader)).toBe(false);
  const reviewer = {
    ...reader,
    applicationAccess: {
      role: "Assigned",
      authorizationModel: "group_assignments" as const,
      roles: ["Access Reviewer"],
      workspaceAdministrator: false,
    },
    functions: { "security.application.effective-access.list": {} },
  };
  expect(applicationPageVisible("security", reviewer)).toBe(true);
  for (const page of [
    "metadata",
    "rules",
    "grid",
    "administration",
    "monitor",
  ] as const)
    expect(applicationPageVisible(page, reviewer)).toBe(false);
  expect(
    applicationPageVisible("grid", {
      ...reviewer,
      functions: { "facts.generic.table.list": {} },
    }),
  ).toBe(false);
  expect(
    applicationPageVisible("grid", {
      ...reviewer,
      functions: { "facts.cube.scan": {} },
    }),
  ).toBe(true);
  expect(
    applicationPageVisible("rules", {
      ...reader,
      applicationAccess: { role: "Editor", workspaceAdministrator: false },
    }),
  ).toBe(false);
  expect(
    applicationPageVisible("administration", {
      ...reader,
      applicationAccess: {
        role: "Administrator",
        workspaceAdministrator: false,
      },
    }),
  ).toBe(true);
});

it("creates a canonical view link without cache-busting query data", () => {
  expect(
    shareableViewUrl({
      origin: "https://app.openepm.dev",
      pathname: "/",
      hash: "#/grid/2",
    } as Location),
  ).toBe("https://app.openepm.dev/#/grid/2");
});

it("round-trips the current calculation location without inventing an immutable reference", () => {
  const hash = presentationRouteHash("rules", 2, {
    workspaceId: "north region",
    applicationId: "forecast/2027",
    section: "rules",
    ruleId: "forecast:uplift",
    occurrenceId: "cycle-1",
    activityId: "review",
  });
  expect(hash).toContain("&rule=forecast%3Auplift");
  expect(hash).not.toContain("artifact");
  window.history.replaceState(null, "", hash);
  expect(readPresentationRoute().focus).toMatchObject({
    workspaceId: "north region",
    applicationId: "forecast/2027",
    ruleId: "forecast:uplift",
    occurrenceId: "cycle-1",
    activityId: "review",
  });
});

it("round-trips a scoped current member-list location with its dimension filter", () => {
  const hash = presentationRouteHash("lists", 2, {
    workspaceId: "north region",
    applicationId: "forecast/2027",
    section: "lists",
    listDimensionId: "Account",
    memberListId: "operating:accounts",
  });
  expect(hash).toContain("&memberList=operating%3Aaccounts");
  expect(hash).toContain("&listDimension=Account");
  window.history.replaceState(null, "", hash);
  expect(readPresentationRoute().focus).toMatchObject({
    workspaceId: "north region",
    applicationId: "forecast/2027",
    memberListId: "operating:accounts",
    listDimensionId: "Account",
  });
  for (const invalid of [
    "#/rules/0?memberList=valid",
    "#/lists/0?memberList=bad%00id",
    "#/lists/0?memberList=first&memberList=second",
  ]) {
    window.history.replaceState(null, "", invalid);
    expect(readPresentationRoute().focus.memberListId).toBeUndefined();
  }
});

it.each([
  "artifactKind=ApplicationRule",
  "artifactId=pinned",
  "artifactStateToken=invalid",
  "artifactDigest=invalid",
  "artifactVersion=1",
  "rule=another",
])(
  "does not turn a pinned or ambiguous rule link into a current-object lookup: %s",
  (extra) => {
    window.history.replaceState(
      null,
      "",
      `#/rules/0?section=rules&rule=current&${extra}`,
    );
    expect(readPresentationRoute().focus.ruleId).toBeUndefined();
  },
);

it("limits current rule locations to calculation rules and keeps exact workflow pins", () => {
  for (const hash of [
    "#/rules/0?section=python&rule=forecast",
    "#/metadata/0?rule=forecast",
    "#/rules/0?section=rules&rule=bad%00id",
  ]) {
    window.history.replaceState(null, "", hash);
    expect(readPresentationRoute().focus.ruleId).toBeUndefined();
  }
  const hash = presentationRouteHash("rules", 0, {
    section: "rules",
    ruleId: "current",
    artifactKind: "ApplicationRule",
    artifactId: "pinned",
    artifactStateToken: "a".repeat(64),
    artifactDigest: "b".repeat(64),
  });
  expect(hash).not.toContain("&rule=");
  expect(hash).toContain("artifactId=pinned");
});

it("builds exact generic flow destinations without changing server contracts", () => {
  expect(
    presentationRouteHash("grid", 2, {
      workspaceId: "north region",
      applicationId: "forecast/2027",
    }),
  ).toBe("#/grid/2?workspace=north+region&application=forecast%2F2027");
  expect(
    presentationRouteHash("flows", 1, {
      occurrenceId: "close:2027-03",
      activityId: "review & approve",
    }),
  ).toBe("#/flows/1?occurrence=close%3A2027-03&activity=review+%26+approve");
  expect(
    presentationRouteHash("grid", 1, {
      occurrenceId: "occurrence-1",
      activityId: "review",
      viewId: "review-view",
      viewDigest: "d".repeat(64),
    }),
  ).toBe(
    `#/grid/1?view=review-view&viewDigest=${"d".repeat(64)}&returnOccurrence=occurrence-1&returnActivity=review`,
  );
  window.history.replaceState(
    null,
    "",
    `/#/grid/1?view=review-view&viewDigest=${"d".repeat(64)}&returnOccurrence=occurrence-1&returnActivity=review`,
  );
  expect(readPresentationRoute().focus).toMatchObject({
    occurrenceId: "occurrence-1",
    activityId: "review",
    viewId: "review-view",
    viewDigest: "d".repeat(64),
  });
});

it("keeps person and granting-assignment navigation scoped to their security workspaces", () => {
  const focus = {
    workspaceId: "region north",
    applicationId: "plan/2027",
    section: "assignments",
    accessAssignmentId: "regional-access-0",
    returnAccessPersonId: "person/a",
  };
  const hash = presentationRouteHash("security", 0, focus);
  window.history.replaceState(null, "", "/" + hash);
  expect(readPresentationRoute().focus).toMatchObject(focus);
  const person = presentationRouteHash("security", 0, {
    ...focus,
    section: "effective-access",
    accessPersonId: "person/a",
  });
  expect(person).toContain("accessPerson=person%2Fa");
  expect(person).not.toContain("accessAssignment");
  expect(person).not.toContain("returnAccessPerson");
  window.history.replaceState(null, "", "/" + person);
  expect(readPresentationRoute().focus.accessPersonId).toBe("person/a");
  expect(readPresentationRoute().focus.accessAssignmentId).toBeUndefined();
  expect(presentationRouteHash("grid", 0, focus)).not.toMatch(
    /accessPerson|accessAssignment|returnAccessPerson/,
  );
});

it("resolves only exact authorized workflow destinations", () => {
  const catalog = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: {
      "grid.definition.read": {},
      "application.rule.run": {},
    },
    revisions: { metadata: 1, data: 2, policy: 3, security: 4, commit: 5 },
  };
  expect(
    resolveWorkflowDestination(
      {
        kind: "CubeView",
        viewId: "review-view",
        digest: "d".repeat(64),
      },
      catalog,
    ),
  ).toEqual({
    supported: true,
    page: "grid",
    focus: {
      viewId: "review-view",
      viewDigest: "d".repeat(64),
    },
  });
  for (const [artifactKind, readFunction] of [
    ["ApplicationSchedule", "schedule.read"],
  ] as const) {
    const artifactCatalog = {
      ...catalog,
      functions: {
        ...catalog.functions,
        [readFunction]: {
          availability: {
            version: 1,
            kind: "current-definition-owner",
            ownerFunction: "rules.numeric_sequence.template",
            status: "available",
            code: null,
          },
        },
      },
    };
    expect(
      resolveWorkflowDestination(
        {
          kind: "Artifact",
          artifactKind,
          artifactId: "close.nightly",
          stateToken: "c".repeat(64),
          digest: "b".repeat(64),
        },
        artifactCatalog,
      ),
    ).toEqual({
      supported: true,
      page: "rules",
      focus: {
        artifactKind,
        artifactId: "close.nightly",
        artifactStateToken: "c".repeat(64),
        artifactDigest: "b".repeat(64),
      },
    });
  }
  expect(
    resolveWorkflowDestination(
      {
        kind: "Artifact",
        artifactKind: "ApplicationSequence",
        artifactId: "old-sequence",
        stateToken: "c".repeat(64),
        digest: "b".repeat(64),
      },
      { ...catalog, functions: { "rules.numeric_sequence.read": {} } },
    ),
  ).toMatchObject({ supported: false, code: "APPLICATION_FUNCTION_RETIRED" });
  const calculatedMemberCatalog = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "calculated.member.read": {},
    },
  };
  expect(
    resolveWorkflowDestination(
      {
        kind: "Artifact",
        artifactKind: "CalculatedMember",
        artifactId: "margin.calculated",
        stateToken: "c".repeat(64),
        digest: "a".repeat(64),
      },
      calculatedMemberCatalog,
    ),
  ).toEqual({
    supported: true,
    page: "rules",
    focus: {
      artifactKind: "CalculatedMember",
      artifactId: "margin.calculated",
      artifactStateToken: "c".repeat(64),
      artifactDigest: "a".repeat(64),
    },
  });
  expect(
    resolveWorkflowDestination(
      {
        kind: "Function",
        function: "application.rule.run",
        argumentsDigest: "e".repeat(64),
      },
      catalog,
    ),
  ).toMatchObject({
    supported: false,
    code: "WORKFLOW_FUNCTION_DESTINATION_NOT_INSPECTABLE",
  });
  expect(
    resolveWorkflowDestination(
      {
        kind: "Artifact",
        artifactKind: "ApplicationRule",
        artifactId: "close.rule",
        stateToken: "c".repeat(64),
        digest: "f".repeat(64),
      },
      catalog,
    ),
  ).toMatchObject({
    supported: false,
    code: "WORKFLOW_ARTIFACT_DESTINATION_UNAVAILABLE",
  });
  const applicationRuleCatalog = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "application.rule.read": {},
    },
  };
  expect(
    resolveWorkflowDestination(
      {
        kind: "Artifact",
        artifactKind: "ApplicationRule",
        artifactId: "close.rule",
        stateToken: "c".repeat(64),
        digest: "f".repeat(64),
      },
      applicationRuleCatalog,
    ),
  ).toEqual({
    supported: true,
    page: "rules",
    focus: {
      artifactKind: "ApplicationRule",
      artifactId: "close.rule",
      artifactStateToken: "c".repeat(64),
      artifactDigest: "f".repeat(64),
    },
  });
  expect(
    resolveWorkflowDestination(
      {
        kind: "CubeView",
        viewId: "review-view",
        digest: "not-a-digest",
      },
      catalog,
    ),
  ).toMatchObject({
    supported: false,
    code: "WORKFLOW_CUBE_VIEW_DESTINATION_INVALID",
  });
});

it("does not route retired domain workspace hashes into the generic shell", () => {
  window.history.replaceState(null, "", "/#/plan/0");
  expect(readPresentationRoute().page).toBe("home");
  window.history.replaceState(null, "", "/#/consolidate/0");
  expect(readPresentationRoute().page).toBe("home");
  window.history.replaceState(null, "", "/#/workflow/0");
  expect(readPresentationRoute().page).toBe("flows");
});

it("opens each My Work item at its exact generic flow identity", async () => {
  const open = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (String(input) === "/api/tasks")
        return new Response(
          JSON.stringify({
            tasks: [
              {
                taskId: "h:11111111111111111111111111111111/approve",
                sourceFamily: "ApplicationWorkflowActivity",
                sourceId: "occ-7/approve",
                status: "Waiting",
              },
              {
                taskId: "h:11111111111111111111111111111111/post",
                sourceFamily: "ApplicationWorkflowActivity",
                sourceId: "occ-7/post",
                status: "Waiting",
              },
              {
                taskId: "j:22222222222222222222222222222222",
                sourceFamily: "Job",
                sourceId: "22222222222222222222222222222222",
                status: "Waiting",
              },
            ],
            hasMore: false,
            nextSequence: 0,
          }),
        );
      if (body.program.function === "application.workflow.worklist")
        return new Response(
          JSON.stringify({
            result: {
              items: [
                {
                  occurrenceId: "occ-7",
                  activityId: "approve",
                  name: "Approve forecast",
                  flowId: "forecast-close",
                  version: 3,
                },
              ],
            },
          }),
        );
      throw new Error(`Unexpected function ${body.program.function}`);
    }),
  );
  render(
    <MyWork
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Planner", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: {
          "application.workflow.worklist": {},
        },
        revisions: { metadata: 1, data: 2, policy: 3, security: 4, commit: 5 },
      }}
      open={open}
    />,
  );

  await screen.findByText("Approve forecast");
  fireEvent.click(
    screen.getByRole("button", { name: "Open activity Approve forecast" }),
  );
  expect(open).toHaveBeenCalledWith("flows", {
    workspaceId: "ws",
    applicationId: "app",
    occurrenceId: "occ-7",
    activityId: "approve",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Open activity Workflow activity" }),
  );
  expect(open).toHaveBeenCalledWith("flows", {
    workspaceId: "ws",
    applicationId: "app",
    occurrenceId: "occ-7",
    activityId: "post",
  });
  expect(
    screen.getByText("Waiting on an earlier workflow dependency"),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("approve", { selector: "strong" }),
  ).not.toBeInTheDocument();
});

it("prefers generic programmable workflow work over retained planning flows", async () => {
  const open = vi.fn();
  const occurrence = "1".repeat(32);
  const functions: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (String(input) === "/api/tasks")
        return new Response(
          JSON.stringify({
            tasks: [
              {
                taskId: `y:${occurrence}/prepare`,
                sourceFamily: "ApplicationWorkflowActivity",
                sourceId: `${occurrence}/prepare`,
                status: "Waiting",
              },
              {
                taskId: `y:${occurrence}/review`,
                sourceFamily: "ApplicationWorkflowActivity",
                sourceId: `${occurrence}/review`,
                status: "Waiting",
              },
            ],
            hasMore: false,
            nextSequence: 0,
          }),
        );
      functions.push(body.program.function);
      if (body.program.function === "application.workflow.worklist")
        return new Response(
          JSON.stringify({
            result: {
              items: [
                {
                  occurrenceId: occurrence,
                  activityId: "prepare",
                  name: "Prepare selected cube slice",
                  flowId: "generic-review",
                  version: 1,
                },
              ],
            },
          }),
        );
      throw new Error(`Unexpected function ${body.program.function}`);
    }),
  );
  render(
    <MyWork
      app={{
        workspaceId: "ws",
        applicationId: "cube",
        name: "Cube",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Reader", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: {
          "application.workflow.worklist": {},
          "cube.write.scope.worklist": {},
        },
        revisions: { metadata: 1, data: 2, policy: 3, security: 4, commit: 5 },
      }}
      open={open}
    />,
  );

  await screen.findByText("Prepare selected cube slice");
  expect(functions).toEqual(["application.workflow.worklist"]);
  expect(
    screen.getByText("Workflow activity", { selector: "strong" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("review")).not.toBeInTheDocument();
  expect(screen.queryByText(/planning assignment/i)).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", {
      name: "Open activity Prepare selected cube slice",
    }),
  );
  expect(open).toHaveBeenCalledWith("flows", {
    workspaceId: "ws",
    applicationId: "cube",
    occurrenceId: occurrence,
    activityId: "prepare",
  });
});

it("does not intercept command shortcuts from editable controls", () => {
  expect(editableShortcutTarget(document.createElement("input"))).toBe(true);
  expect(editableShortcutTarget(document.createElement("textarea"))).toBe(true);
  expect(editableShortcutTarget(document.createElement("select"))).toBe(true);
  expect(editableShortcutTarget(document.createElement("button"))).toBe(false);
});

it("keeps business work prominent and technical revisions in details", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/tasks")
        return new Response(
          JSON.stringify({
            tasks: [
              {
                taskId: "task-1",
                sequence: 2,
                function: "facts.cube.aggregate.request",
                status: "Running",
                progressState: "inProgress",
                initiatorKind: "MCP agent",
              },
              {
                taskId: "task-2",
                sequence: 1,
                function: "facts.source.begin",
                status: "Failed",
                progressState: "attention",
                initiatorKind: "Human",
              },
            ],
            nextSequence: 1,
            hasMore: false,
          }),
        );
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "cube.write.scope.worklist")
        return new Response(
          JSON.stringify({
            result: {
              assignmentItems: [{ assignmentId: "a" }],
              assignedReviewItems: [{ lockId: "l" }],
            },
          }),
        );
      return new Response(
        JSON.stringify({ result: { items: [{ activityId: "w" }] } }),
      );
    }),
  );
  render(
    <Overview
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Planner", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: {
          "cube.write.scope.worklist": {},
        },
        revisions: { metadata: 1, data: 2, policy: 3, security: 4, commit: 5 },
      }}
      go={vi.fn()}
    />,
  );
  expect(screen.queryByText("Ready for you")).not.toBeInTheDocument();
  expect(screen.queryByText("Reviews waiting")).not.toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Aggregate cube data" }),
  ).toBeVisible();
  expect(
    screen.queryByText(
      "The current application catalogue does not include assigned work.",
    ),
  ).not.toBeInTheDocument();
  expect(screen.getByText("In progress")).toBeInTheDocument();
  expect(screen.getByText("Needs attention")).toBeInTheDocument();
  expect(screen.getByText("Application details")).toBeInTheDocument();
  expect(screen.queryByText("Authorized functions")).not.toBeInTheDocument();
  expect(screen.queryByText("Current revision")).not.toBeInTheDocument();
});

it("renders scoped navigation and protects unsaved work during release updates", async () => {
  const writeText = vi.fn(async () => undefined);
  let runtimeCommit = "a".repeat(40);
  let sessionSubject = "owner";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/applications"))
        return new Response(
          JSON.stringify({
            applications: [
              {
                workspaceId: "ws-pilot",
                applicationId: "pilot-fpna",
                name: "Pilot FP&A",
                status: "active",
                kind: "blank",
              },
            ],
            nextAfter: null,
          }),
        );
      if (url === "/api/session-identity")
        return new Response(
          JSON.stringify({
            ...browserIdentityFixture(sessionSubject),
            displayIdentity: `${sessionSubject}@example.com`,
            applicationMcpEndpoint: "https://mcp.example/epu_personal",
          }),
        );
      if (url === "/api/runtime")
        return new Response(
          JSON.stringify({
            readOnlyReview: false,
            build: { sourceCommit: runtimeCommit, packagedSchema: 262 },
          }),
        );
      if (url === "/api/catalog")
        return new Response(
          JSON.stringify({
            applicationAccess: {
              role: "Administrator",
              workspaceAdministrator: true,
            },
            enabledCapabilities: [],
            functions: { "facts.cube.scan": {} },
            revisions: {
              metadata: 1,
              data: 2,
              policy: 3,
              security: 4,
              commit: 5,
            },
          }),
        );
      return new Response("{}", { status: 404 });
    }),
  );
  render(<App />);
  await waitFor(() =>
    expect(screen.getAllByText("Pilot FP&A").length).toBeGreaterThan(0),
  );
  await waitFor(() =>
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([input]) => String(input) === "/api/runtime"),
    ).toBe(true),
  );
  runtimeCommit = "b".repeat(40);
  fireEvent(document, new Event("visibilitychange"));
  expect(
    await screen.findByText("A newer Open EPM release is ready"),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Account" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Account" })).toHaveAttribute(
    "aria-controls",
    "account-card",
  );
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  expect(
    screen.getByRole("region", { name: "Your account" }),
  ).toBeInTheDocument();
  fireEvent.pointerDown(document.body);
  expect(
    screen.queryByRole("region", { name: "Your account" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Collapse sidebar" }),
  ).toHaveAttribute("aria-controls", "primary-navigation");
  expect(
    screen.getByRole("button", { name: "Collapse sidebar" }),
  ).toHaveAttribute("aria-expanded", "true");
  expect(
    screen.getByRole("link", { name: "Skip to main content" }),
  ).toHaveAttribute("href", "#main-content");
  expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("button", { name: "Data views" })).toBeEnabled();
  expect(screen.queryByText("Plan")).not.toBeInTheDocument();
  expect(screen.queryByText("Consolidate")).not.toBeInTheDocument();
  act(() =>
    setUnsavedWork("test/editor", "Unsaved metadata attribute value", true),
  );
  const beforeUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(true);
  const reloadRelease = screen.getByRole("button", {
    name: "Review and reload",
  });
  reloadRelease.focus();
  fireEvent.click(reloadRelease);
  expect(
    screen.getByRole("alertdialog", { name: "Discard changes and reload?" }),
  ).toBeInTheDocument();
  const keepEditing = screen.getByRole("button", { name: "Keep editing" });
  const discard = screen.getByRole("button", {
    name: "Discard and reload",
  });
  expect(keepEditing).toHaveFocus();
  discard.focus();
  fireEvent.keyDown(discard, { key: "Tab" });
  expect(keepEditing).toHaveFocus();
  fireEvent.keyDown(keepEditing, { key: "Escape" });
  expect(
    screen.queryByRole("alertdialog", { name: "Discard changes and reload?" }),
  ).not.toBeInTheDocument();
  expect(reloadRelease).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Account" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(
    screen.getByRole("alertdialog", { name: "Discard changes and sign out?" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  fireEvent.click(screen.getByRole("button", { name: "Data views" }));
  expect(
    screen.getByRole("alertdialog", { name: "Discard unsaved changes?" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  expect(screen.getByRole("button", { name: "Data views" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  act(() =>
    setUnsavedWork("test/editor", "Unsaved metadata attribute value", true),
  );
  act(() => {
    window.history.replaceState(null, "", "#/home/0");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(screen.getByRole("button", { name: "Home" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  act(() => setUnsavedWork("test/editor", "", false));
  fireEvent.click(screen.getByRole("button", { name: "Data views" }));
  const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
  fireEvent.click(screen.getByRole("button", { name: "View actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Print current view" }));
  expect(print).toHaveBeenCalledOnce();
  vi.useFakeTimers();
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Copy link to this view" }),
    );
    await Promise.resolve();
  });
  expect(
    screen.getByText(
      "Page link copied. Unsaved or unresolved grid context is not included.",
    ),
  ).toBeInTheDocument();
  expect(writeText).toHaveBeenCalledWith(
    `${window.location.origin}/#/grid/0?workspace=ws-pilot&application=pilot-fpna`,
  );
  act(() => vi.advanceTimersByTime(2500));
  expect(screen.queryByText("Link copied")).not.toBeInTheDocument();
  vi.useRealTimers();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const searchInput = screen.getByPlaceholderText(
    "Search applications, pages or authorized functions",
  );
  expect(searchInput).toBeInTheDocument();
  const searchDialog = screen.getByRole("dialog", { name: "Search Open EPM" });
  const lastSearchChoice = within(searchDialog).getAllByRole("button").at(-1)!;
  lastSearchChoice.focus();
  fireEvent.keyDown(window, { key: "Tab" });
  expect(screen.getByRole("button", { name: "Close search" })).toHaveFocus();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    screen.queryByPlaceholderText(
      "Search applications, pages or authorized functions",
    ),
  ).not.toBeInTheDocument();
  fireEvent.keyDown(window, { key: "?" });
  expect(
    screen.getByRole("dialog", { name: "Keyboard help" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Move through Open EPM efficiently"),
  ).toBeInTheDocument();
  expect(screen.getByText("Move between visible cells")).toBeInTheDocument();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    screen.queryByRole("dialog", { name: "Keyboard help" }),
  ).not.toBeInTheDocument();
  const editable = document.createElement("input");
  document.body.append(editable);
  editable.focus();
  fireEvent.keyDown(editable, { key: "?" });
  expect(
    screen.queryByRole("dialog", { name: "Keyboard help" }),
  ).not.toBeInTheDocument();
  editable.remove();
  const searchButton = screen.getByRole("button", { name: "Search" });
  searchButton.focus();
  fireEvent.click(searchButton);
  fireEvent.click(screen.getByRole("button", { name: "Close search" }));
  expect(searchButton).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Work" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "My Work" }),
  ).not.toBeInTheDocument();
  act(() => setUnsavedWork("test/offline-draft", "Unsaved grid value", true));
  sessionSubject = "replacement-owner";
  fireEvent(document, new Event("visibilitychange"));
  expect(await screen.findByText("Identity changed")).toBeInTheDocument();
  expect(
    screen.queryByRole("list", { name: "Unpublished browser work" }),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Discard drafts and continue" }),
  );
  await waitFor(() =>
    expect(document.querySelector(".shell")).not.toHaveAttribute("inert"),
  );
  expect(
    screen.queryByRole("list", { name: "Unpublished browser work" }),
  ).not.toBeInTheDocument();
  act(() => setUnsavedWork("test/offline-draft", "Unsaved grid value", true));
  act(() => setBrowserLifecycle("unavailable", "HTTP_503"));
  expect(
    await screen.findByText("Open EPM is temporarily unavailable"),
  ).toBeInTheDocument();
  expect(screen.getAllByText("Pilot FP&A").length).toBeGreaterThan(0);
  expect(document.querySelector(".shell")).toHaveAttribute("inert");
  expect(document.querySelector(".shell")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  expect(
    screen.getByRole("list", { name: "Unpublished browser work" }),
  ).toHaveTextContent("Unsaved grid value");
  expect(
    screen.getByRole("button", { name: "Retry connection" }),
  ).toBeInTheDocument();
  const recoveryLayer = screen.getByRole("dialog", {
    name: "Open EPM is temporarily unavailable",
  });
  const cancelRecovery = new Event("cancel", { cancelable: true });
  fireEvent(recoveryLayer, cancelRecovery);
  expect(cancelRecovery.defaultPrevented).toBe(true);
  expect(recoveryLayer).toHaveAttribute("open");
  fireEvent.keyDown(recoveryLayer, { key: "Tab" });
  expect(
    screen.getByRole("button", { name: "Retry connection" }),
  ).toHaveFocus();
  fireEvent.keyDown(recoveryLayer, { key: "Tab", shiftKey: true });
  expect(
    screen.getByRole("button", { name: "Retry connection" }),
  ).toHaveFocus();
  act(() => setBrowserLifecycle("offline", "NETWORK_UNAVAILABLE"));
  expect(await screen.findByText("You are offline")).toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "You are offline" })).toBe(
    recoveryLayer,
  );
  expect(
    screen.getByText(
      /If a change or run was interrupted, check its status before trying again/,
    ),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(/nothing has been published/),
  ).not.toBeInTheDocument();
});

it("round-trips metadata pages with exact application, dimension and member identity", () => {
  const route = presentationRouteHash("metadata", 9, {
    workspaceId: "ws north",
    applicationId: "forecast-2027",
    metadataSection: "relationships",
    dimensionId: "Account",
    memberId: "Sales & services",
  });
  window.history.replaceState(null, "", route);
  expect(readPresentationRoute()).toMatchObject({
    page: "metadata",
    applicationIndex: 9,
    focus: {
      workspaceId: "ws north",
      applicationId: "forecast-2027",
      metadataSection: "relationships",
      dimensionId: "Account",
      memberId: "Sales & services",
    },
  });
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?metadataSection=invalid&dimension=Account&member=Sales",
  );
  expect(readPresentationRoute().focus).toMatchObject({
    metadataSection: "dimensions",
    dimensionId: undefined,
    memberId: undefined,
  });
});

function metadataNavigationFixture(
  catalogRead?: (
    scope: { workspaceId: string; applicationId: string },
    signal?: AbortSignal,
  ) => Promise<Response>,
) {
  const applications = [
    {
      workspaceId: "ws",
      applicationId: "alpha",
      name: "Alpha model",
      status: "Active",
    },
    {
      workspaceId: "ws",
      applicationId: "beta",
      name: "Beta model",
      status: "Active",
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/applications"))
        return new Response(JSON.stringify({ applications, nextAfter: null }));
      if (url === "/api/session-identity")
        return new Response(
          JSON.stringify({
            ...browserIdentityFixture("designer"),
            displayIdentity: "designer@example.com",
          }),
        );
      if (url === "/api/runtime")
        return new Response(
          JSON.stringify({
            build: { sourceCommit: "a".repeat(40), packagedSchema: 281 },
          }),
        );
      if (url === "/api/catalog" && catalogRead)
        return catalogRead(
          JSON.parse(String(init?.body)),
          init?.signal || undefined,
        );
      if (url === "/api/tasks")
        return Response.json({ tasks: [], nextSequence: 0, hasMore: false });
      if (url === "/api/catalog")
        return new Response(
          JSON.stringify({
            applicationAccess: {
              role: "Administrator",
              workspaceAdministrator: false,
            },
            enabledCapabilities: [],
            functions: {
              "security.application.access.list": {},
              "metadata.dimension.list": {},
              "metadata.member.list": {},
              "application.rule.list": {},
            },
            revisions: {
              metadata: 1,
              data: 1,
              policy: 1,
              security: 1,
              commit: 1,
            },
          }),
        );
      if (url === "/api/platform/browser/catalog")
        return new Response("{}", { status: 403 });
      return new Response("{}", { status: 404 });
    }),
  );
}

it.each([650, 651, 684, 950, 951])(
  "keeps sidebar state and metadata destinations coherent at %ipx",
  async (width) => {
    metadataNavigationFixture();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1]),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    window.history.replaceState(
      null,
      "",
      "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account",
    );
    render(<App />);
    await screen.findByText("Metadata application: alpha");
    const compact = width <= 950;
    const toggle = screen.getByRole("button", {
      name: compact ? "Expand sidebar" : "Collapse sidebar",
    });
    expect(toggle).toHaveAttribute("aria-expanded", String(!compact));
    if (compact) fireEvent.click(toggle);
    const model = screen.getByRole("button", { name: "Model" });
    expect(model).toHaveAttribute("aria-current", "page");
    // The application rail stays flat; dimension navigation belongs to Model.
    expect(
      within(
        screen.getByRole("navigation", { name: "Application navigation" }),
      ).queryByRole("button", { name: "Dimensions" }),
    ).toBeNull();
    if (width === 650) {
      const close = screen.getByRole("button", { name: "Close sidebar" });
      close.focus();
      fireEvent.click(close);
      expect(
        screen.getByRole("button", { name: "Expand sidebar" }),
      ).toHaveFocus();
      fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
    }
    model.focus();
    fireEvent.click(model);
    await screen.findByText("Metadata section: dimensions");
    expect(window.location.hash).toContain("application=alpha");
    expect(
      screen.getByRole("button", {
        name: compact ? "Expand sidebar" : "Collapse sidebar",
      }),
    ).toHaveAttribute("aria-expanded", String(!compact));
    if (compact)
      expect(
        screen.getByRole("button", { name: "Expand sidebar" }),
      ).toHaveFocus();
  },
);

it.each([
  {
    statuses: ["Cancelled", "Completed"],
    states: ["other", "other"],
    hasMore: true,
    running: "0",
    attention: "0",
  },
  {
    statuses: ["Running", "Failed"],
    states: ["inProgress", "attention"],
    hasMore: true,
    running: "1",
    attention: "1",
  },
  {
    statuses: ["InterruptRequested", "NeedsInspection"],
    states: ["attention", "attention"],
    hasMore: false,
    running: "0",
    attention: "2",
  },
])(
  "reports only inspected status counts for $statuses with hasMore=$hasMore",
  async ({ statuses, states, hasMore, running, attention }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (input: RequestInfo | URL) =>
          new Response(
            JSON.stringify(
              String(input) === "/api/tasks"
                ? {
                    hasMore,
                    nextSequence: 1,
                    tasks: statuses.map((status, index) => ({
                      taskId: `task-${index}`,
                      sequence: statuses.length - index,
                      function: "example.read",
                      status,
                      progressState: states[index],
                    })),
                  }
                : {
                    result: {
                      items: [
                        {
                          occurrenceId: "run",
                          activityId: "assigned",
                          flowId: "forecast",
                          name: "Prepare forecast",
                        },
                      ],
                      nextCursor: {
                        afterOccurrenceId: "run",
                        afterActivityId: "assigned",
                      },
                    },
                  },
            ),
          ),
      ),
    );
    render(
      <Overview
        app={{
          workspaceId: "ws",
          applicationId: "app",
          name: "Plan",
          status: "Active",
        }}
        catalog={{
          applicationAccess: { role: "Planner", workspaceAdministrator: false },
          enabledCapabilities: [],
          functions: { "application.workflow.worklist": {} },
          revisions: {
            metadata: 1,
            data: 1,
            policy: 1,
            security: 1,
            commit: 1,
          },
        }}
        go={vi.fn()}
      />,
    );
    await screen.findByText(/Within 2 loaded operations/);
    expect(
      screen.getByText("In progress").parentElement?.querySelector("strong"),
    ).toHaveTextContent(new RegExp(`^${running}$`));
    expect(
      screen
        .getByText("Needs attention")
        .parentElement?.querySelector("strong"),
    ).toHaveTextContent(new RegExp(`^${attention}$`));
    expect(screen.getByLabelText("Ready activity count")).toHaveTextContent(
      /^1\+$/,
    );
    expect(
      screen.getByText(
        hasMore
          ? /^Within 2 loaded operations; more available\.$/
          : /^Within 2 loaded operations\.$/,
      ),
    ).toBeInTheDocument();
  },
);

it("resolves metadata application identity rather than a stale positional index", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=beta&metadataSection=members&dimension=Account",
  );
  render(<App />);
  expect(
    await screen.findByText("Metadata application: beta"),
  ).toBeInTheDocument();
  expect(
    screen.queryByText("Metadata application: alpha"),
  ).not.toBeInTheDocument();
  await waitFor(() => expect(window.location.hash).toContain("#/metadata/1?"));
});

it("does not render fallback metadata for an unknown explicit application", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=missing&metadataSection=members&dimension=Account",
  );
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "Application unavailable" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Metadata navigation fixture" }),
  ).not.toBeInTheDocument();
});

it("keeps an unavailable metadata destination at its exact application and restores it after revalidation", async () => {
  let role = "Reader";
  metadataNavigationFixture(async () => {
    const value = await catalogResponse().json();
    value.applicationAccess.role = role;
    value.functions["metadata.dimension.list"] = {};
    return Response.json(value);
  });
  const destination =
    "#/metadata/1?workspace=ws&application=beta&metadataSection=members&dimension=Account";
  window.history.replaceState(null, "", destination);
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "Model unavailable" }),
  ).toBeVisible();
  expect(window.location.hash).toBe(destination);
  expect(
    screen.getByRole("button", { name: "Open application overview" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Metadata navigation fixture" }),
  ).toBeNull();

  role = "Administrator";
  act(() => window.dispatchEvent(new Event("online")));
  expect(await screen.findByText("Metadata application: beta")).toBeVisible();
  expect(screen.getByText("Metadata dimension: Account")).toBeVisible();
  expect(window.location.hash).toBe(destination);
});

it.each(["security revision", "current access context"] as const)(
  "withdraws previous dimension names when the %s changes",
  async (change) => {
    let refreshed = false;
    metadataNavigationFixture(async () => {
      const value = await catalogResponse().json();
      value.functions["metadata.dimension.list"] = {};
      value.revisions.security =
        refreshed && change === "security revision" ? 2 : 1;
      value.accessContext =
        refreshed && change === "current access context"
          ? "b".repeat(64)
          : "a".repeat(64);
      return Response.json(value);
    });
    const destination =
      "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account";
    window.history.replaceState(null, "", destination);
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Publish metadata navigation",
      }),
    );
    const breadcrumb = within(
      screen.getByRole("navigation", { name: "Breadcrumb" }),
    );
    expect(
      breadcrumb.getByRole("link", { name: "Current catalogue dimension" }),
    ).toBeVisible();

    refreshed = true;
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(breadcrumb.getByText("Account")).toBeVisible());
    expect(breadcrumb.queryByText("Current catalogue dimension")).toBeNull();
    expect(breadcrumb.getByRole("link", { name: "Account" })).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: "Collapse Current catalogue dimension metadata",
      }),
    ).toBeNull();
    expect(window.location.hash).toBe(destination);
    fireEvent.click(
      screen.getByRole("button", { name: "Publish metadata navigation" }),
    );
    expect(
      breadcrumb.getByRole("link", { name: "Current catalogue dimension" }),
    ).toBeVisible();
  },
);

it.each([
  "overview",
  "grid",
  "data",
  "rules",
  "flows",
  "monitor",
  "security",
  "administration",
])(
  "rejects an unknown explicit application on %s instead of reading the selected fallback",
  async (page) => {
    metadataNavigationFixture();
    window.history.replaceState(
      null,
      "",
      `#/${page}/0?workspace=ws&application=missing`,
    );
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: "Application unavailable" }),
    ).toBeInTheDocument();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url) === "/api/catalog"),
    ).toHaveLength(0);
  },
);

it("rechecks the same Monitor reference when application authority changes", async () => {
  let downgraded = false;
  let holdPrevious = false;
  metadataNavigationFixture(async () => {
    const value = await catalogResponse().json();
    value.applicationAccess.role = downgraded ? "Reader" : "Administrator";
    value.functions["application.operation.receipt.read"] = {};
    value.revisions.security = downgraded ? 2 : 1;
    return new Response(JSON.stringify(value));
  });
  const fixture = vi.mocked(fetch).getMockImplementation()!;
  const task = {
    taskId: "a".repeat(32),
    sourceId: "a".repeat(32),
    sequence: 1,
    sourceFamily: "Job",
    function: "previously.visible.task",
    status: "Running",
    progressState: "inProgress",
    latestEvent: null,
  };
  const held: Array<{ signal?: AbortSignal | null; settle: () => void }> = [];
  const currentReads: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    if (!["/api/tasks", "/api/task", "/api/job"].includes(path))
      return fixture(input, init);
    const body = JSON.parse(String(init?.body));
    expect(body.applicationId).toBe("alpha");
    const result = () =>
      new Response(
        JSON.stringify(
          path === "/api/tasks"
            ? {
                tasks: [task],
                nextSequence: 1,
                hasMore: false,
              }
            : path === "/api/job"
              ? {
                  job_id: task.taskId,
                  status: "published",
                  receipt_revision: 7,
                }
              : task,
        ),
      );
    if (!downgraded && holdPrevious)
      return new Promise<Response>((resolve) => {
        held.push({ signal: init?.signal, settle: () => resolve(result()) });
      });
    if (!downgraded) return result();
    currentReads.push(path);
    return path === "/api/tasks"
      ? new Response(
          JSON.stringify({ tasks: [], nextSequence: 0, hasMore: false }),
        )
      : new Response(JSON.stringify({ code: "TASK_UNAVAILABLE" }), {
          status: 403,
        });
  });
  window.history.replaceState(
    null,
    "",
    `#/monitor/0?workspace=ws&application=alpha&task=${task.taskId}`,
  );
  render(<App />);
  await screen.findByRole("heading", { name: task.function });
  // Wait for the selected job and its reference context before opening actions.
  await screen.findByRole("button", { name: "View publication outcome" });
  fireEvent.click(screen.getByRole("button", { name: "View actions" }));
  expect(
    screen.getByRole("button", { name: "Copy client references" }),
  ).toBeVisible();
  holdPrevious = true;

  const refresh = screen.getByRole("button", { name: "Refresh" });
  refresh.focus();
  fireEvent.click(refresh);
  await waitFor(() => expect(held).toHaveLength(3));
  downgraded = true;
  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() =>
    expect(currentReads).toEqual(["/api/tasks", "/api/task"]),
  );
  expect(window.location.hash).toContain(`task=${task.taskId}`);
  expect(held.every(({ signal }) => signal?.aborted)).toBe(true);
  await act(async () => held.forEach(({ settle }) => settle()));
  expect(await screen.findByText("TASK_UNAVAILABLE")).toBeVisible();
  expect(screen.queryByText(task.function)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "View publication outcome" }),
  ).toBeNull();
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  expect(document.getElementById("main-content")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "View actions" }));
  expect(
    screen.queryByRole("button", { name: "Copy client references" }),
  ).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: "View actions" }), {
    key: "Escape",
  });
});

it("guards leaving a non-metadata workspace and preserves the route on cancel", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/overview/0?workspace=ws&application=alpha",
  );
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha model" });
  act(() => setUnsavedWork("test/rule", "Unsaved calculation", true));
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    "Unsaved calculation",
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(window.location.hash).toContain("#/overview/");
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  await waitFor(() => expect(window.location.hash).toContain("#/home/"));
});

it.each([
  { surface: "search", removed: false },
  { surface: "search", removed: true },
  { surface: "workspace selector", removed: false },
  { surface: "workspace selector", removed: true },
])(
  "preserves the application chosen in $surface before inventory revalidation (target removed: $removed)",
  async ({ surface, removed }) => {
    metadataNavigationFixture();
    const original = vi.mocked(fetch).getMockImplementation()!;
    const current = {
      workspaceId: "a",
      applicationId: "plan",
      name: "Current model",
      status: "Active",
    };
    const target = { ...current, workspaceId: "c", name: "Requested model" };
    const alternative = { ...current, workspaceId: "b", name: "Another model" };
    let holdListing = false;
    let releaseListing: (() => void) | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) !== "/api/applications") return original(input, init);
      const result = (applications: (typeof current)[]) =>
        new Response(JSON.stringify({ applications, nextAfter: null }));
      if (!holdListing) return result([current, target]);
      return new Promise<Response>((resolve) => {
        releaseListing = () =>
          resolve(
            result(
              removed ? [current, alternative] : [current, alternative, target],
            ),
          );
      });
    });
    window.history.replaceState(
      null,
      "",
      "#/overview/0?workspace=a&application=plan",
    );
    render(<App />);
    await screen.findByRole("heading", { name: current.name });
    if (surface === "workspace selector")
      fireEvent.click(screen.getByRole("button", { name: "Applications" }));
    act(() => setUnsavedWork("exact-switch", "Unsubmitted calculation", true));
    if (surface === "search") {
      fireEvent.click(screen.getByRole("button", { name: "Search" }));
      const search = screen.getByRole("dialog", { name: "Search Open EPM" });
      fireEvent.change(within(search).getByRole("textbox"), {
        target: { value: target.name },
      });
      fireEvent.click(
        within(search).getByRole("button", { name: /Requested model/ }),
      );
    } else {
      fireEvent.change(await screen.findByLabelText("Workspace selector"), {
        target: { value: target.workspaceId },
      });
    }
    const confirm = await screen.findByRole("button", {
      name: "Discard and continue",
    });
    holdListing = true;
    act(() => window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(releaseListing).toBeDefined());
    await act(async () => releaseListing!());

    const previousRequests = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(confirm);
    if (!removed && surface === "workspace selector") {
      expect(
        await screen.findByRole("combobox", { name: "Workspace selector" }),
      ).toHaveValue(target.workspaceId);
      expect(
        screen.getByRole("button", {
          name: /^Open Requested model c \/ plan Active(?: Most recent| Recent)?$/,
        }),
      ).toBeVisible();
    } else {
      expect(
        await screen.findByRole("heading", {
          name: removed ? "Application unavailable" : target.name,
        }),
      ).toBeVisible();
    }
    expect(readPresentationRoute().focus).toMatchObject({
      workspaceId: target.workspaceId,
      applicationId: target.applicationId,
    });
    if (!removed) expect(readPresentationRoute().applicationIndex).toBe(2);
    expect(
      screen.queryByRole("heading", { name: alternative.name }),
    ).toBeNull();
    const catalogCalls = vi
      .mocked(fetch)
      .mock.calls.slice(previousRequests)
      .filter(([url]) => String(url) === "/api/catalog")
      .map(([, init]) => JSON.parse(String(init?.body)).workspaceId);
    expect(catalogCalls).toEqual(removed ? [] : [target.workspaceId]);
    if (surface === "search")
      expect(document.getElementById("main-content")).toHaveFocus();
    if (removed) {
      fireEvent.click(
        within(screen.getByRole("main")).getByRole("button", {
          name: "Choose application",
        }),
      );
      expect(await screen.findByLabelText("Workspace selector")).toBeVisible();
      expect(readPresentationRoute().focus.workspaceId).toBeUndefined();
    }
  },
);

it("opens the exact newly created application rather than the previous model", async () => {
  metadataNavigationFixture(async () => {
    const value = await catalogResponse().json();
    value.applicationAccess.workspaceAdministrator = true;
    return new Response(JSON.stringify(value));
  });
  const original = vi.mocked(fetch).getMockImplementation()!;
  const created = {
    workspaceId: "ws",
    applicationId: "scenario",
    name: "New scenario",
    status: "Active",
    kind: "multidimensional",
    enabledCapabilities: [],
    capabilityRevision: 0,
  };
  let committed = false;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input) === "/api/workspace-application") {
      committed = true;
      return new Response(JSON.stringify(created));
    }
    const response = await original(input, init);
    if (committed && String(input).startsWith("/api/applications")) {
      const value = await response.json();
      value.applications.push(created);
      return new Response(JSON.stringify(value));
    }
    return response;
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Applications" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Create application" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByLabelText("Stable application ID"), {
    target: { value: "scenario" },
  });
  fireEvent.change(screen.getByLabelText("Application name"), {
    target: { value: "New scenario" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
  expect(
    await screen.findByRole("heading", { name: "New scenario" }),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(window.location.hash).toBe(
      "#/overview/2?workspace=ws&application=scenario",
    ),
  );
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  confirm.mockRestore();
});

it("guards section changes and leaving metadata before unmounting dirty work", async () => {
  metadataNavigationFixture();
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Model" }));
  expect(
    await screen.findByText("Metadata section: dimensions"),
  ).toBeInTheDocument();
  const original = window.location.hash;
  act(() =>
    setUnsavedWork("metadata-test", "Unsaved account properties", true),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open account members" }));
  expect(
    screen.getByRole("alertdialog", { name: "Discard unsaved changes?" }),
  ).toBeInTheDocument();
  expect(window.location.hash).toBe(original);
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByText("Metadata section: dimensions")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open account members" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  expect(
    await screen.findByText("Metadata section: members"),
  ).toBeInTheDocument();
  expect(window.location.hash).toContain(
    "workspace=ws&application=alpha&metadataSection=members&dimension=Account",
  );
  act(() => setUnsavedWork("metadata-test", "Unsaved member changes", true));
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(
    screen.getByRole("alertdialog", { name: "Discard unsaved changes?" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Metadata section: members")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByText("Metadata section: members")).toBeInTheDocument();
});

it("restores the current metadata URL on cancelled Back and resumes Back after explicit discard", async () => {
  metadataNavigationFixture();
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Model" }));
  expect(
    await screen.findByText("Metadata section: dimensions"),
  ).toBeInTheDocument();
  const dimensionsRoute = window.location.hash;
  fireEvent.click(screen.getByRole("button", { name: "Open account members" }));
  expect(
    await screen.findByText("Metadata section: members"),
  ).toBeInTheDocument();
  const membersRoute = window.location.hash;
  act(() => setUnsavedWork("metadata-test", "Unsaved member changes", true));
  act(() => window.history.back());
  expect(
    await screen.findByRole("alertdialog", {
      name: "Discard unsaved changes?",
    }),
  ).toBeInTheDocument();
  await waitFor(() => expect(window.location.hash).toBe(membersRoute));
  expect(screen.getByText("Metadata section: members")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  act(() => window.history.back());
  expect(
    await screen.findByRole("alertdialog", {
      name: "Discard unsaved changes?",
    }),
  ).toBeInTheDocument();
  await waitFor(() => expect(window.location.hash).toBe(membersRoute));
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  await waitFor(() => expect(window.location.hash).toBe(dimensionsRoute));
  expect(
    await screen.findByText("Metadata section: dimensions"),
  ).toBeInTheDocument();
});

type PendingCatalogRead = {
  applicationId: string;
  signal?: AbortSignal;
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
};

function deferredCatalogFixture() {
  const reads: PendingCatalogRead[] = [];
  metadataNavigationFixture(
    (scope, signal) =>
      new Promise<Response>((resolve, reject) => {
        reads.push({
          applicationId: scope.applicationId,
          signal,
          resolve,
          reject,
        });
      }),
  );
  return reads;
}

function catalogResponse(role = "Administrator") {
  return new Response(
    JSON.stringify({
      applicationAccess: { role, workspaceAdministrator: false },
      enabledCapabilities: [],
      functions: { "metadata.dimension.list": {}, "metadata.member.list": {} },
      revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    }),
  );
}

function openMetadataHash(application: string) {
  act(() => {
    window.history.replaceState(
      null,
      "",
      `#/metadata/0?workspace=ws&application=${application}&metadataSection=dimensions`,
    );
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

it.each(["cancelled request", "late error", "late success"])(
  "does not expose a superseded catalogue %s after switching application",
  async (outcome) => {
    const reads = deferredCatalogFixture();
    render(<App />);
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(reads[0].applicationId).toBe("alpha");
    openMetadataHash("beta");
    await waitFor(() => expect(reads).toHaveLength(2));
    expect(reads[0].signal?.aborted).toBe(true);
    expect(reads[1].applicationId).toBe("beta");
    await act(async () => reads[1].resolve(catalogResponse()));
    expect(
      await screen.findByRole("button", { name: "Model" }),
    ).toBeInTheDocument();
    await act(async () => {
      if (outcome === "cancelled request")
        reads[0].reject(
          new DOMException("signal is aborted without reason", "AbortError"),
        );
      else if (outcome === "late error")
        reads[0].resolve(
          new Response(
            JSON.stringify({ code: "OLD_APPLICATION_CATALOG_ERROR" }),
            { status: 400 },
          ),
        );
      else reads[0].resolve(catalogResponse("Reader"));
    });
    expect(screen.getByText("Metadata application: beta")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Model" })).toBeInTheDocument();
    expect(
      screen.queryByText("signal is aborted without reason"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("OLD_APPLICATION_CATALOG_ERROR"),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

it("shows a current catalogue error and removes its scope when another application opens", async () => {
  const reads = deferredCatalogFixture();
  render(<App />);
  await waitFor(() => expect(reads).toHaveLength(1));
  await act(async () =>
    reads[0].resolve(
      new Response(JSON.stringify({ code: "CURRENT_CATALOG_ERROR" }), {
        status: 400,
      }),
    ),
  );
  expect(
    (await screen.findByText("CURRENT_CATALOG_ERROR")).closest(
      '[role="alert"]',
    ),
  ).not.toBeNull();
  openMetadataHash("beta");
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(screen.queryByText("CURRENT_CATALOG_ERROR")).not.toBeInTheDocument();
  await act(async () => reads[1].resolve(catalogResponse()));
  expect(
    await screen.findByRole("button", { name: "Model" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it.each([
  ["an invalid successful response", () => new Response("{}")],
  ["a malformed response", () => new Response("<html>upstream error</html>")],
  [
    "a service failure",
    () =>
      new Response(JSON.stringify({ code: "WEB_OPERATION_OUTCOME_UNKNOWN" }), {
        status: 503,
      }),
  ],
  [
    "a gateway refusal",
    () =>
      new Response(JSON.stringify({ code: "WEB_ORIGIN_REQUIRED" }), {
        status: 403,
      }),
  ],
] as const)("offers an exact context retry after %s", async (_, failure) => {
  const reads = deferredCatalogFixture();
  openMetadataHash("alpha");
  render(<App />);
  await waitFor(() => expect(reads).toHaveLength(1));
  expect(screen.getByText("Checking the application context…")).toBeVisible();
  expect(screen.queryByText("Metadata application: alpha")).toBeNull();
  await act(async () => reads[0].resolve(failure()));
  expect(
    await screen.findByRole("heading", {
      name: "Application context unavailable",
    }),
  ).toBeVisible();
  expect(screen.queryByText("Checking the application context…")).toBeNull();
  expect(screen.queryByText(/linked application is unavailable/)).toBeNull();
  expect(window.location.hash).toContain("application=alpha");
  fireEvent.click(screen.getByRole("button", { name: "Retry context check" }));
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads[1].applicationId).toBe("alpha");
  expect(screen.getByText("Checking the application context…")).toBeVisible();
  await act(async () => reads[1].resolve(catalogResponse()));
  expect(await screen.findByText("Metadata application: alpha")).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  [
    "service failure",
    () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ code: "WEB_OPERATION_OUTCOME_UNKNOWN" }),
          { status: 503 },
        ),
      ),
  ],
  [
    "malformed response",
    () => Promise.resolve(new Response("<html>upstream error</html>")),
  ],
  [
    "online network failure",
    () => Promise.reject(new TypeError("fetch failed")),
  ],
] as const)(
  "blocks work when required session verification has a %s",
  async (_, failure) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => failure()),
    );
    render(<App />);
    expect(
      await screen.findByRole("heading", {
        name: "Open EPM is temporarily unavailable",
      }),
    ).toBeVisible();
    expect(document.querySelector(".shell")).toHaveAttribute("inert");
    expect(
      screen.getByRole("button", { name: "Retry connection" }),
    ).toBeEnabled();
  },
);

it("keeps the current workspace usable after a delayed optional runtime probe fails", async () => {
  const reads = deferredCatalogFixture();
  const original = vi.mocked(fetch).getMockImplementation()!;
  let reply!: (response: Response) => void;
  const runtime = new Promise<Response>((resolve) => {
    reply = resolve;
  });
  vi.mocked(fetch).mockImplementation((input, init) =>
    String(input) === "/api/runtime" ? runtime : original(input, init),
  );
  openMetadataHash("alpha");
  render(<App />);
  await waitFor(() => expect(reads).toHaveLength(1));
  await act(async () => reads[0].resolve(catalogResponse()));
  expect(await screen.findByText("Metadata application: alpha")).toBeVisible();
  await act(async () =>
    reply(
      new Response(JSON.stringify({ code: "WEB_OPERATION_OUTCOME_UNKNOWN" }), {
        status: 503,
      }),
    ),
  );
  expect(document.querySelector(".shell")).not.toHaveAttribute("inert");
  expect(
    screen.queryByText("Open EPM is temporarily unavailable"),
  ).not.toBeInTheDocument();
  expect(screen.getByText("Metadata application: alpha")).toBeVisible();
});

it("ignores an initial session identity cancellation during StrictMode remount", async () => {
  metadataNavigationFixture();
  const original = vi.mocked(fetch).getMockImplementation()!;
  let sessionReads = 0;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (String(input) === "/api/session-identity" && ++sessionReads === 1) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () =>
            reject(
              new DOMException(
                "signal is aborted without reason",
                "AbortError",
              ),
            ),
          { once: true },
        );
      });
    }
    return original(input, init);
  });
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  expect(
    await screen.findByRole("button", { name: "Model" }),
  ).toBeInTheDocument();
  expect(sessionReads).toBe(2);
  expect(
    screen.queryByText("signal is aborted without reason"),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("hides server administration for an explicit unauthorized catalogue", async () => {
  metadataNavigationFixture();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (String(input) === "/api/platform/browser/catalog")
      return Promise.resolve(
        new Response(
          JSON.stringify({
            languageVersion: 2,
            authorized: false,
            functions: {},
          }),
        ),
      );
    return original(input, init);
  });
  render(<App />);
  expect(
    await screen.findByRole("button", { name: "Model" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Server Administration" }),
  ).not.toBeInTheDocument();
});

it("offers only server and global destinations to a directory operator with no application grants", async () => {
  metadataNavigationFixture();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (String(input) === "/api/applications")
      return Promise.resolve(
        Response.json({ applications: [], nextAfter: null }),
      );
    if (String(input) === "/api/platform/browser/catalog")
      return Promise.resolve(
        Response.json({
          languageVersion: 2,
          authorized: true,
          functions: { "identity.native-user.list": {} },
        }),
      );
    return original(input, init);
  });
  render(<App />);
  expect(
    await screen.findByRole("heading", { name: "No applications available" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Open Server Administration" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("navigation", { name: "Application navigation" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Notifications" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Data views/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  const query = screen.getByRole("textbox", {
    name: "Search applications, pages or authorized functions",
  });
  const dialog = screen.getByRole("dialog", { name: "Search Open EPM" });
  const status = within(dialog).getByRole("status");
  fireEvent.change(query, { target: { value: "Grid" } });
  expect(status).toHaveTextContent("No accessible result matches your search.");
  fireEvent.change(query, { target: { value: "Server Administration" } });
  expect(status).toBeEmptyDOMElement();
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Search Open EPM" })).getByRole(
      "button",
      { name: /Server Administration/ },
    ),
  );
  expect(
    await screen.findByRole("heading", { name: "Identity directory" }),
  ).toBeVisible();
  expect(document.querySelector("#main-content")).toHaveFocus();
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).not.toContain(
    "/api/tasks",
  );
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).not.toContain(
    "/api/catalog",
  );
});

it("restarts open notifications on a same-application change in authority", async () => {
  let downgraded = false;
  metadataNavigationFixture(async () => {
    const value = await catalogResponse(
      downgraded ? "Reader" : "Administrator",
    ).json();
    value.revisions.security = downgraded ? 2 : 1;
    return Response.json(value);
  });
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input) !== "/api/tasks") return original(input, init);
    if (JSON.parse(String(init?.body)).attentionOnly !== true)
      return original(input, init);
    if (downgraded)
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return Response.json({
      tasks: [
        {
          taskId: "old-admin-notice",
          function: "admin-only notice",
          sourceFamily: "Job",
          status: "Failed",
          progressState: "attention",
          sequence: 9,
        },
      ],
      nextSequence: 9,
      hasMore: false,
    });
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Notifications" }));
  expect(await screen.findByText("admin-only notice")).toBeVisible();
  downgraded = true;
  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(finish).toBeDefined());
  const panel = await screen.findByRole("dialog", { name: "Notifications" });
  expect(within(panel).queryByText("admin-only notice")).toBeNull();
  expect(within(panel).getByRole("status")).toHaveTextContent(
    "Reading task status",
  );
  await act(async () =>
    finish(Response.json({ tasks: [], nextSequence: 0, hasMore: false })),
  );
  expect(
    await screen.findByText("No task currently needs attention"),
  ).toBeVisible();
});

it("retains named hierarchy identity through refresh and same-dimension breadcrumbs", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    presentationRouteHash("metadata", 0, {
      workspaceId: "ws",
      applicationId: "alpha",
      metadataSection: "relationships",
      dimensionId: "Account",
      memberId: "Revenue",
      hierarchyId: "H_REPORTING",
    }),
  );
  expect(readPresentationRoute().focus.hierarchyId).toBe("H_REPORTING");
  render(<App />);
  await screen.findByText("Metadata section: relationships");
  const trail = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
  expect(trail.getByRole("link", { name: "Account" })).toHaveAttribute(
    "href",
    expect.stringContaining("hierarchy=H_REPORTING"),
  );
  fireEvent.click(trail.getByRole("link", { name: "Account" }));
  await waitFor(() =>
    expect(readPresentationRoute().focus).toMatchObject({
      metadataSection: "members",
      hierarchyId: "H_REPORTING",
      memberId: undefined,
    }),
  );
  fireEvent.click(trail.getByRole("link", { name: "Model" }));
  await waitFor(() => expect(window.location.hash).not.toContain("hierarchy="));
});

it("keeps a visible application cue in the compact rail and names every shell destination", async () => {
  metadataNavigationFixture();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 950px)",
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account",
  );
  const { container } = render(<App />);
  await screen.findByText("Metadata application: alpha");
  expect(
    container.querySelector(".application-switcher-compact-label"),
  ).toHaveTextContent("Choose application");
  expect(container.querySelector(".sidebar-toggle-label")).toHaveTextContent(
    "Menu",
  );
  for (const control of container.querySelectorAll(
    ".sidebar button, .topbar button, .topbar nav a",
  )) {
    expect(control).toHaveAccessibleName();
  }
});

it("returns compact-rail focus before crossing into the off-canvas sidebar", async () => {
  metadataNavigationFixture();
  const listeners = new Map<string, (event: { matches: boolean }) => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 950px)",
    media: query,
    addEventListener: (
      _event: string,
      listener: (event: { matches: boolean }) => void,
    ) => listeners.set(query, listener),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account",
  );
  render(<App />);
  await screen.findByText("Metadata application: alpha");
  const destination = within(
    screen.getByRole("navigation", { name: "Global navigation" }),
  ).getByRole("button", { name: "Applications" });
  destination.focus();
  expect(destination).toHaveFocus();
  act(() => listeners.get("(max-width: 650px)")?.({ matches: true }));
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toHaveFocus();
  expect(window.location.hash).toContain("#/metadata/");
});

it("reconciles a viewport change between initial render and media-query subscription", async () => {
  metadataNavigationFixture();
  let narrow = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return narrow;
    },
    media: query,
    addEventListener: () => {
      // The initial desktop snapshot is stale before the listener is attached.
      narrow = true;
    },
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account",
  );
  render(<App />);
  await screen.findByText("Metadata application: alpha");
  const toggle = screen.getByRole("button", { name: "Expand sidebar" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(
    screen.getByRole("dialog", { name: "Application navigation" }),
  ).toBeVisible();
  fireEvent.keyDown(screen.getByRole("button", { name: "Close sidebar" }), {
    key: "Escape",
  });
  expect(toggle).toHaveFocus();
});

function mobileNavigationFixture() {
  metadataNavigationFixture();
  const listeners = new Map<string, (event: { matches: boolean }) => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: (
      _event: string,
      listener: (event: { matches: boolean }) => void,
    ) => listeners.set(query, listener),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=alpha&metadataSection=members&dimension=Account",
  );
  return listeners;
}

it("mobile navigation moves focus inside, isolates background and contains keyboard focus", async () => {
  mobileNavigationFixture();
  const { container } = render(<App />);
  await screen.findByText("Metadata application: alpha");
  const menu = screen.getByRole("button", { name: "Expand sidebar" });
  menu.focus();
  fireEvent.click(menu);
  const modal = screen.getByRole("dialog", { name: "Application navigation" });
  expect(modal).toHaveAttribute("aria-modal", "true");
  const close = within(modal).getByRole("button", { name: "Close sidebar" });
  expect(close).toHaveFocus();
  for (const node of container.querySelectorAll(".topbar, main, .skip-link"))
    expect(node).toHaveAttribute("inert");
  const controls = within(modal).getAllByRole("button");
  const last = controls.at(-1)!;
  fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(close).toHaveFocus();
  fireEvent.keyDown(close, { key: "k", ctrlKey: true });
  expect(
    screen.queryByRole("dialog", { name: "Search Open EPM" }),
  ).not.toBeInTheDocument();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(menu).toHaveFocus();
  expect(
    screen.queryByRole("dialog", { name: "Application navigation" }),
  ).not.toBeInTheDocument();
  for (const node of container.querySelectorAll(".topbar, main, .skip-link"))
    expect(node).not.toHaveAttribute("inert");
});

it("mobile navigation closes on resize with focus restored and desktop rail unchanged", async () => {
  const listeners = mobileNavigationFixture();
  const { container } = render(<App />);
  await screen.findByText("Metadata application: alpha");
  const menu = screen.getByRole("button", { name: "Expand sidebar" });
  fireEvent.click(menu);
  expect(screen.getByRole("button", { name: "Close sidebar" })).toHaveFocus();
  act(() => listeners.get("(max-width: 650px)")?.({ matches: false }));
  expect(menu).toHaveFocus();
  expect(
    screen.queryByRole("dialog", { name: "Application navigation" }),
  ).not.toBeInTheDocument();
  fireEvent.click(menu);
  expect(container.querySelector(".shell")).not.toHaveClass("collapsed");
  expect(container.querySelector(".sidebar")).not.toHaveAttribute("aria-modal");
  expect(container.querySelector("main")).not.toHaveAttribute("inert");
});

it("mobile navigation gives discard confirmation priority and restores a valid trigger", async () => {
  const listeners = mobileNavigationFixture();
  const { container } = render(<App />);
  await screen.findByText("Metadata application: alpha");
  const menu = screen.getByRole("button", { name: "Expand sidebar" });
  fireEvent.click(menu);
  act(() => setUnsavedWork("mobile-guard", "Unsaved navigation fixture", true));
  const target = within(
    screen.getByRole("navigation", { name: "Global navigation" }),
  ).getByRole("button", { name: "Applications" });
  target.focus();
  fireEvent.click(target);
  const dialog = await screen.findByRole("alertdialog");
  const keep = within(dialog).getByRole("button", { name: "Keep editing" });
  expect(keep).toHaveFocus();
  expect(container.querySelector(".sidebar")).toHaveAttribute("inert");
  expect(container.querySelector(".sidebar")).not.toHaveAttribute("aria-modal");
  fireEvent.keyDown(keep, { key: "Tab", shiftKey: true });
  expect(
    within(dialog).getByRole("button", { name: "Discard and continue" }),
  ).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(target).toHaveFocus();
  expect(container.querySelector(".sidebar")).not.toHaveAttribute("inert");
  expect(container.querySelector(".sidebar")).toHaveAttribute(
    "aria-modal",
    "true",
  );
  fireEvent.click(target);
  act(() => listeners.get("(max-width: 650px)")?.({ matches: false }));
  expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(menu).toHaveFocus();
  act(() => listeners.get("(max-width: 650px)")?.({ matches: true }));
  fireEvent.click(menu);
  target.focus();
  fireEvent.click(target);
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  await waitFor(() =>
    expect(window.location.hash).toContain("#/applications/"),
  );
  expect(menu).toHaveFocus();
  expect(container.querySelector("main")).not.toHaveAttribute("inert");
  expect(container.querySelector(".shell")).toHaveClass("collapsed");
});

it("preserves the exact placement in a scoped metadata route and clears it in unrelated navigation", () => {
  for (const metadataSection of ["relationships", "tree"] as const) {
    const focus = {
      workspaceId: "ws north",
      applicationId: "forecast-2027",
      metadataSection,
      dimensionId: "Account",
      memberId: "Cash",
      hierarchyId: "Reporting & legal",
      relationshipId: "Cash / Flow",
    };
    window.history.replaceState(
      null,
      "",
      presentationRouteHash("metadata", 0, focus),
    );
    expect(readPresentationRoute().focus).toMatchObject(focus);
    window.history.replaceState(
      null,
      "",
      presentationRouteHash("metadata", 1, {
        workspaceId: "ws south",
        applicationId: "other",
        metadataSection: "relationships",
        dimensionId: "Entity",
      }),
    );
    expect(readPresentationRoute().focus.relationshipId).toBeUndefined();
    expect(window.location.hash).not.toContain("relationship=");
  }
});

it("opens an administered workspace route when the identity has zero admitted applications", async () => {
  metadataNavigationFixture();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    const url = String(input);
    if (url === "/api/applications")
      return Promise.resolve(
        Response.json({ applications: [], nextAfter: null }),
      );
    if (url === "/api/applications?view=managedWorkspaces")
      return Promise.resolve(
        Response.json({
          workspaces: [
            { workspaceId: "empty", workspaceName: "Empty workspace" },
          ],
          nextAfter: null,
        }),
      );
    if (url === "/api/workspace-catalog")
      return Promise.resolve(
        Response.json({
          workspaceId: "empty",
          functions: [
            "security.workspace.people.list",
            "security.workspace.person-applications.list",
            "security.workspace.bootstrap-groups.list",
            "workspace.application.create",
          ],
        }),
      );
    return original(input, init);
  });
  window.history.replaceState({}, "", "#/applications/0?workspace=empty");
  render(<App />);
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: "Workspace selector" }),
    ).toHaveDisplayValue("Empty workspace (empty)"),
  );
  expect(
    await screen.findByRole("button", {
      name: "Workspace administration",
    }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("heading", { name: "Application unavailable" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Create application" }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: /Choose application;/ }),
  ).toBeNull();
  expect(
    screen.queryByRole("navigation", { name: "Application navigation" }),
  ).toBeNull();
  expect(
    vi.mocked(fetch).mock.calls.map((call) => String(call[0])),
  ).not.toContain("/api/catalog");
});

it("routes each Work entry to a readable workspace without inventing grants", () => {
  const base = {
    applicationAccess: {
      role: "Assigned",
      authorizationModel: "group_assignments" as const,
      workspaceAdministrator: false,
    },
    enabledCapabilities: [],
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  const catalog = (names: string[]) => ({
    ...base,
    functions: Object.fromEntries(names.map((name) => [name, {}])),
  });
  for (const role of ["Assigned", "Administrator", "Reader"]) {
    const c = {
      ...catalog([]),
      applicationAccess: { ...base.applicationAccess, role },
    };
    expect(applicationPageVisible("work", c)).toBe(false);
    expect(applicationPageVisible("work", c, "decisions")).toBe(false);
    expect(applicationDestinationTarget(["work", "flows"], c)).toBeUndefined();
  }
  const decisions = catalog([
    "application.decision.list",
    "application.decision.read",
  ]);
  expect(applicationPageVisible("work", decisions)).toBe(false);
  expect(applicationPageVisible("work", decisions, "decisions")).toBe(true);
  expect(applicationPageVisible("tasks", decisions, "decisions")).toBe(true);
  expect(applicationPageVisible("flows", decisions)).toBe(false);
  expect(applicationDestinationTarget(["work", "flows"], decisions)).toEqual({
    target: "work",
    section: "decisions",
  });
  const workflow = catalog(["application.workflow.occurrence.read"]);
  expect(applicationDestinationTarget(["work", "flows"], workflow)).toEqual({
    target: "flows",
  });
  const assigned = catalog([
    "application.workflow.worklist",
    "application.decision.list",
  ]);
  expect(applicationDestinationTarget(["work", "flows"], assigned)).toEqual({
    target: "work",
  });
  expect(applicationDestinationTarget(["work", "flows"], null)).toBeUndefined();
});

it("keeps workflow occurrence readers and starters reachable without assigned work", () => {
  const base = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  for (const names of [
    ["application.workflow.occurrence.read"],
    [WORKFLOW_LIST, WORKFLOW_READ, WORKFLOW_START],
  ]) {
    const c = {
      ...base,
      functions: Object.fromEntries(names.map((name) => [name, {}])),
    };
    expect(applicationPageVisible("work", c)).toBe(false);
    expect(applicationDestinationTarget(["work", "flows"], c)).toEqual({
      target: "flows",
    });
  }
  for (const name of [
    "application.assignment.list",
    "application.decision.list",
    "application.workflow.read",
  ]) {
    expect(
      applicationPageVisible("flows", { ...base, functions: { [name]: {} } }),
    ).toBe(false);
  }
});

it("closes compact navigation when selecting the current page without discarding work", async () => {
  mobileNavigationFixture();
  render(<App />);
  await screen.findByText("Metadata application: alpha");
  const menu = screen.getByRole("button", { name: "Expand sidebar" });
  fireEvent.click(menu);
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Application navigation" }),
    ).getByRole("button", { name: "Overview" }),
  );
  const route = window.location.hash;
  const historyState = window.history.state;
  act(() => setUnsavedWork("navigation/same-page", "Unsaved input", true));
  fireEvent.click(menu);
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Application navigation" }),
    ).getByRole("button", { name: "Overview" }),
  );
  expect(
    screen.queryByRole("dialog", { name: "Application navigation" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(menu).toHaveFocus();
  expect(window.location.hash).toBe(route);
  expect(window.history.state).toEqual(historyState);
  const beforeUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(true);
});

it("round trips an exact workspace administration route without applying it to another area", () => {
  const focus = {
    section: "workspace",
    workspaceId: "north region",
    applicationId: "plan-2027",
  };
  const hash = presentationRouteHash("applications", 3, focus);
  window.history.replaceState({}, "", hash);
  expect(readPresentationRoute()).toMatchObject({
    page: "applications",
    applicationIndex: 3,
    focus,
  });
  window.history.replaceState(
    {},
    "",
    "#/applications/0?section=other&workspace=empty",
  );
  expect(readPresentationRoute().focus.section).toBeUndefined();
  expect(presentationRouteHash("overview", 0, focus)).not.toContain(
    "section=workspace",
  );
});

it("guards an application creation draft before workspace navigation and clears it only after discard", async () => {
  metadataNavigationFixture(async () => {
    const value = await catalogResponse().json();
    value.applicationAccess.workspaceAdministrator = true;
    return Response.json(value);
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Applications" }));
  const create = await screen.findByRole("button", {
    name: "Create application",
  });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  fireEvent.change(screen.getByLabelText("Application name"), {
    target: { value: "Unfinished model" },
  });
  const target = within(
    screen.getByRole("navigation", { name: "Workspace views" }),
  ).getByRole("button", { name: "Workspace administration" });
  const origin = window.location.hash;
  fireEvent.click(target);
  expect(
    screen.getByRole("alertdialog", { name: "Discard unsaved changes?" }),
  ).toBeInTheDocument();
  expect(window.location.hash).toBe(origin);
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByLabelText("Application name")).toHaveValue(
    "Unfinished model",
  );
  fireEvent.click(target);
  fireEvent.click(screen.getByRole("button", { name: "Discard and continue" }));
  await screen.findByRole("heading", {
    name: "Workspace administration",
    level: 1,
  });
  expect(window.location.hash).toContain("section=workspace");
  expect(
    screen.queryByRole("searchbox", { name: "Search applications" }),
  ).toBeNull();
  fireEvent.click(
    within(
      screen.getByRole("navigation", { name: "Workspace views" }),
    ).getByRole("button", { name: "Applications" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  expect(screen.getByLabelText("Application name")).toHaveValue("");
});

it("preserves a calculation-run link without interpreting it as a generic task", () => {
  const workflowId = "a".repeat(32);
  const focus = {
    workspaceId: "ws",
    applicationId: "alpha",
    section: "calculations",
    calculationRunId: workflowId,
  };
  const hash = presentationRouteHash("monitor", 0, focus);
  expect(hash).toContain(`section=calculations`);
  expect(hash).toContain(`run=${workflowId}`);
  expect(hash).not.toContain("task=");
  window.history.replaceState({}, "", hash);
  expect(readPresentationRoute().focus).toMatchObject(focus);
  expect(presentationRouteHash("grid", 0, focus)).not.toContain("run=");
  const group = {
    applicationAccess: {
      role: "Editor",
      workspaceAdministrator: false,
      authorizationModel: "group_assignments" as const,
    },
    enabledCapabilities: [],
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
    functions: {
      "application.rule.run.list": {},
      "application.rule.run.read": {},
    },
  };
  expect(applicationPageVisible("monitor", group)).toBe(true);
  expect(applicationPageVisible("monitor", group, "calculations")).toBe(true);
  expect(applicationPageVisible("monitor", group, "changes")).toBe(false);
});

it("keeps calculation list and keyboard focus across run URL changes, but resets them when authority changes", async () => {
  let revoked = false;
  metadataNavigationFixture(async () => {
    const value = await catalogResponse().json();
    value.applicationAccess.authorizationModel = "group_assignments";
    value.applicationAccess.role = "Assigned";
    value.applicationAccess.roles = ["Planner"];
    value.functions["application.rule.run.list"] = {};
    value.functions["application.rule.run.read"] = {};
    value.revisions.security = revoked ? 2 : 1;
    return Response.json(value);
  });
  const fixture = vi.mocked(fetch).getMockImplementation()!;
  const run = {
    sequence: 30,
    workflowId: "a".repeat(32),
    ruleId: "budget-uplift",
    status: "published",
    unitCount: 1,
    committedUnits: 1,
    remainingUnits: 0,
    createdAt: "2026-12-04T00:00:00Z",
    updatedAt: "2026-12-04T00:01:00Z",
  };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input) !== "/api/read") return fixture(input, init);
    const fn = JSON.parse(String(init?.body)).program.function;
    if (fn === "application.rule.run.list")
      return revoked
        ? Response.json({ code: "APPLICATION_ACCESS_DENIED" }, { status: 403 })
        : Response.json({
            result: { runs: [run], nextSequence: 30, hasMore: false },
          });
    // Detail availability does not change the drawer's keyboard destination.
    return Response.json({ code: "RUN_UNAVAILABLE" }, { status: 403 });
  });
  window.history.replaceState(
    null,
    "",
    "#/monitor/0?workspace=ws&application=alpha&section=calculations",
  );
  render(<App />);
  await screen.findByRole("button", { name: "Open budget-uplift run #30" });
  const search = screen.getByRole("searchbox", { name: "Find rule" });
  fireEvent.change(search, { target: { value: "budget" } });
  const opener = await screen.findByRole("button", {
    name: "Open budget-uplift run #30",
  });
  opener.focus();
  fireEvent.click(opener);
  const close = await screen.findByRole("button", {
    name: "Close calculation result",
  });
  await waitFor(() => expect(close).toHaveFocus());
  expect(window.location.hash).toContain(`run=${run.workflowId}`);
  expect(screen.getByRole("searchbox", { name: "Find rule" })).toBe(search);
  fireEvent.click(close);
  await waitFor(() => expect(opener).toHaveFocus());
  expect(window.location.hash).not.toContain("run=");
  fireEvent.click(opener);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Close calculation result" }),
    ).toHaveFocus(),
  );
  revoked = true;
  act(() => window.dispatchEvent(new Event("online")));
  await screen.findByText("APPLICATION_ACCESS_DENIED");
  expect(
    screen.queryByRole("complementary", { name: "Selected calculation run" }),
  ).toBeNull();
  expect(opener.isConnected).toBe(false);
  expect(window.location.hash).not.toContain("run=");
});

it("keeps an owned data change in the URL through navigation and reload, without remounting on selection", async () => {
  let revoked = false;
  metadataNavigationFixture(async () => {
    const value = await catalogResponse().json();
    value.applicationAccess.authorizationModel = "group_assignments";
    value.applicationAccess.role = "Assigned";
    value.applicationAccess.roles = ["Planner"];
    value.ownedJobOperations = ["list", "read"];
    value.revisions.security = revoked ? 2 : 1;
    return Response.json(value);
  });
  const base = vi.mocked(fetch).getMockImplementation()!;
  const jobId = "b".repeat(32);
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input) === "/api/jobs")
      return revoked
        ? Response.json({ code: "APPLICATION_ACCESS_DENIED" }, { status: 403 })
        : Response.json({
            jobs: [
              {
                sequence: 30,
                job_id: jobId,
                function_name: "facts.numeric.batch",
                status: "published",
                cell_count: 1,
                created_at: "2026-12-07T00:00:00Z",
                updated_at: "2026-12-07T00:01:00Z",
              },
            ],
            nextSequence: 30,
            hasMore: false,
          });
    if (String(input) === "/api/job")
      return Response.json({
        job_id: jobId,
        status: "published",
        receipt_revision: 7,
        result: { changedCount: 1, committedRevision: 7 },
      });
    return base(input, init);
  });
  window.history.replaceState(
    null,
    "",
    "#/monitor/0?workspace=ws&application=alpha&section=changes",
  );
  const initial = render(<App />);
  const opener = await screen.findByRole("button", { name: "Open 1 cell #30" });
  opener.focus();
  fireEvent.click(opener);
  const close = await screen.findByRole("button", {
    name: "Close data change",
  });
  await waitFor(() => expect(close).toHaveFocus());
  expect(window.location.hash).toContain(`task=${jobId}`);
  expect(screen.getByRole("button", { name: "Open 1 cell #30" })).toBe(opener);
  const selectedRoute = window.location.hash;
  fireEvent.click(
    within(
      screen.getByRole("navigation", { name: "Application navigation" }),
    ).getByRole("button", { name: "Model" }),
  );
  expect(window.location.hash).not.toBe(selectedRoute);
  act(() => {
    window.history.replaceState(null, "", selectedRoute);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await screen.findByText("Published 1 cell");
  const returned = await screen.findByRole("button", {
    name: "Open 1 cell #30",
  });
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  await waitFor(() => expect(returned).toHaveFocus());
  expect(window.location.hash).not.toContain("task=");
  fireEvent.click(returned);
  await waitFor(() => expect(window.location.hash).toContain(`task=${jobId}`));
  initial.unmount();
  render(<App />);
  await screen.findByText("Published 1 cell");
  const reloaded = await screen.findByRole("button", {
    name: "Open 1 cell #30",
  });
  fireEvent.click(screen.getByRole("button", { name: "Close data change" }));
  await waitFor(() => expect(reloaded).toHaveFocus());
  fireEvent.click(reloaded);
  revoked = true;
  act(() => window.dispatchEvent(new Event("online")));
  await screen.findByText("APPLICATION_ACCESS_DENIED");
  expect(
    screen.queryByRole("complementary", { name: "Selected data change" }),
  ).toBeNull();
  expect(reloaded.isConnected).toBe(false);
  expect(window.location.hash).not.toContain("task=");
});

it("reads full application context without leaving unsaved work and preserves the switch guard", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/overview/0?workspace=ws&application=alpha",
  );
  const { container } = render(<App />);
  await screen.findByRole("heading", { name: "Alpha model" });
  act(() => setUnsavedWork("test/context", "Unsaved calculation", true));
  const route = window.location.hash;
  const details = screen.getByRole("button", {
    name: "Application details",
  });
  details.focus();
  fireEvent.click(details);
  const panel = screen.getByRole("dialog", { name: "Application details" });
  expect(panel).toHaveTextContent("Alpha model");
  expect(panel).toHaveTextContent("Application IDalpha");
  expect(panel).toHaveTextContent("Workspace IDws");
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(window.location.hash).toBe(route);
  for (const node of container.querySelectorAll(
    ".sidebar, .topbar, main, .skip-link",
  ))
    expect(node).toHaveAttribute("inert");
  const close = within(panel).getByRole("button", {
    name: "Close application details",
  });
  expect(close).toHaveFocus();
  fireEvent.keyDown(close, { key: "Tab" });
  expect(close).toHaveFocus();
  fireEvent.keyDown(close, { key: "Escape" });
  expect(details).toHaveFocus();
  expect(window.location.hash).toBe(route);
  fireEvent.click(screen.getByRole("button", { name: /^Choose application;/ }));
  expect(await screen.findByRole("alertdialog")).toHaveTextContent(
    "Unsaved calculation",
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(window.location.hash).toBe(route);
});

it("returns from mobile application details to the open navigation, then to the page", async () => {
  mobileNavigationFixture();
  render(<App />);
  await screen.findByText("Metadata application: alpha");
  const toggle = screen.getByRole("button", { name: "Expand sidebar" });
  fireEvent.click(toggle);
  const details = screen.getByRole("button", {
    name: "Application details",
  });
  details.focus();
  fireEvent.click(details);
  const panel = screen.getByRole("dialog", { name: "Application details" });
  fireEvent.keyDown(within(panel).getByRole("button"), { key: "Escape" });
  expect(details).toHaveFocus();
  expect(
    screen.getByRole("dialog", { name: "Application navigation" }),
  ).toBeVisible();
  fireEvent.keyDown(details, { key: "Escape" });
  expect(toggle).toHaveFocus();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("closes application details when session validation blocks the shell and does not reopen them", async () => {
  metadataNavigationFixture();
  window.history.replaceState(
    null,
    "",
    "#/overview/0?workspace=ws&application=alpha",
  );
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha model" });
  fireEvent.click(screen.getByRole("button", { name: "Application details" }));
  expect(
    screen.getByRole("dialog", { name: "Application details" }),
  ).toBeVisible();
  act(() => setBrowserLifecycle("expired"));
  expect(document.querySelector("#application-context-panel")).toBeNull();
  act(() => setBrowserLifecycle("authenticated"));
  expect(document.querySelector("#application-context-panel")).toBeNull();
});

it("returns to Menu when resizing hides the application details trigger", async () => {
  metadataNavigationFixture();
  let narrow = false;
  const listeners = new Map<string, (event: { matches: boolean }) => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 950px)" || narrow,
    media: query,
    addEventListener: (
      _event: string,
      listener: (event: { matches: boolean }) => void,
    ) => listeners.set(query, listener),
    removeEventListener: vi.fn(),
  }));
  window.history.replaceState(
    null,
    "",
    "#/overview/0?workspace=ws&application=alpha",
  );
  render(<App />);
  await screen.findByRole("heading", { name: "Alpha model" });
  fireEvent.click(screen.getByRole("button", { name: "Application details" }));
  const panel = screen.getByRole("dialog", { name: "Application details" });
  // CSS/media matches can change before the queued change event reaches React.
  narrow = true;
  expect(panel).toBeVisible();
  fireEvent.keyDown(within(panel).getByRole("button"), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toHaveFocus();
  act(() => listeners.get("(max-width: 650px)")?.({ matches: true }));
  expect(screen.getByRole("button", { name: "Expand sidebar" })).toHaveFocus();
});

it("retains a legacy task address across reload and closes without losing row focus", async () => {
  metadataNavigationFixture();
  const base = vi.mocked(fetch).getMockImplementation()!;
  const task = {
    taskId: "c".repeat(32),
    sourceId: "c".repeat(32),
    sequence: 2,
    sourceFamily: "Job",
    function: "original.calculation",
    status: "Succeeded",
    progressState: "succeeded",
    latestEvent: null,
  };
  const older = {
    ...task,
    taskId: "d".repeat(32),
    sourceId: "d".repeat(32),
    sequence: 1,
    function: "older.calculation",
  };
  let finishOlder: (() => void) | null = null;
  let olderSignal: AbortSignal | null | undefined;
  let failDetail = false;
  let listReads = 0,
    detailReads = 0;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    if (path === "/api/tasks") {
      listReads += 1;
      const body = JSON.parse(String(init?.body));
      if (body.afterSequence > 0)
        return new Promise<Response>((resolve) => {
          olderSignal = init?.signal;
          finishOlder = () =>
            resolve(
              Response.json({
                tasks: [older],
                nextSequence: 1,
                hasMore: false,
              }),
            );
        });
      return Response.json({
        tasks: body.attentionOnly ? [] : [task],
        nextSequence: 2,
        hasMore: !body.attentionOnly,
      });
    }
    if (path === "/api/task") {
      detailReads += 1;
      return failDetail
        ? Response.json({ code: "TASK_UNAVAILABLE" }, { status: 403 })
        : Response.json(task);
    }
    if (path === "/api/job")
      return Response.json({
        job_id: task.taskId,
        status: "published",
        receipt_revision: 7,
      });
    return base(input, init);
  });
  window.history.replaceState(
    null,
    "",
    "#/monitor/0?workspace=ws&application=alpha",
  );
  const initial = render(<App />);
  const opener = await screen.findByRole("button", {
    name: task.function,
  });
  opener.focus();
  fireEvent.click(opener);
  const close = await screen.findByRole("button", {
    name: "Close task detail",
  });
  await waitFor(() => expect(close).toHaveFocus());
  expect(window.location.hash).toContain(`task=${task.taskId}`);
  expect(screen.getByRole("button", { name: task.function })).toBe(opener);
  expect(listReads).toBe(1);
  expect(detailReads).toBe(1);
  fireEvent.click(close);
  await waitFor(() => expect(opener).toHaveFocus());
  expect(window.location.hash).not.toContain("task=");
  expect(listReads).toBe(1);
  fireEvent.click(opener);
  await waitFor(() =>
    expect(window.location.hash).toContain(`task=${task.taskId}`),
  );
  initial.unmount();
  render(<App />);
  await screen.findByRole("heading", { name: task.function });
  const returned = screen.getByRole("button", {
    name: task.function,
  });
  fireEvent.click(screen.getByRole("button", { name: "Close task detail" }));
  await waitFor(() => expect(returned).toHaveFocus());
  expect(window.location.hash).not.toContain("task=");
  fireEvent.click(returned);
  await screen.findByRole("heading", { name: task.function });
  const beforeFilter = listReads;
  fireEvent.click(screen.getByRole("button", { name: "Needs attention" }));
  await waitFor(() => expect(listReads).toBe(beforeFilter + 1));
  expect(window.location.hash).not.toContain("task=");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: task.function })).toBeNull(),
  );
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all operations" }));
  const retryRow = await screen.findByRole("button", { name: task.function });
  failDetail = true;
  fireEvent.click(retryRow);
  await screen.findByText("TASK_UNAVAILABLE");
  expect(window.location.hash).toContain(`task=${task.taskId}`);
  expect(
    screen.queryByRole("complementary", { name: "Selected task detail" }),
  ).toBeNull();
  failDetail = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("heading", { name: task.function });
  expect(window.location.hash).toContain(`task=${task.taskId}`);
  const beforeOlder = listReads;
  fireEvent.click(screen.getByRole("button", { name: "Load older tasks" }));
  await waitFor(() => expect(finishOlder).not.toBeNull());
  expect(olderSignal?.aborted).toBe(false);
  await act(async () => {
    finishOlder!();
  });
  await screen.findByRole("button", { name: older.function });
  expect(listReads).toBe(beforeOlder + 1);
  expect(window.location.hash).not.toContain("task=");
});
