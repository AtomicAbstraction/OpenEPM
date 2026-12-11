import { ViewMemoryProvider } from "./view-memory";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  Applications,
  applicationCreateProgram,
  applicationPreferenceKey,
  readApplicationPreferences,
} from "./Applications";
import { applicationPurgeRecoveryKey } from "./ApplicationPurge";
import type { ApplicationCatalog } from "./types";
import {
  resetUnsavedWorkForTests,
  setUnsavedWork,
  unsavedWorkSnapshot,
} from "./unsaved-work";

const preferenceBinding = "a".repeat(64);
const applications = [
  {
    workspaceId: "ws-pilot",
    applicationId: "pilot-fpna",
    name: "Pilot FP&A",
    status: "Active",
    kind: "blank",
  },
];

const catalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: true,
  },
  enabledCapabilities: [],
  functions: {},
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};

afterEach(() => {
  resetUnsavedWorkForTests();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("passes the verified issuer through to workspace deletion recovery", () => {
  const issuer = "https://authority.example";
  const key = applicationPurgeRecoveryKey(issuer, "same-subject", "ws-pilot")!;
  const witness = JSON.stringify({
    workspaceId: "ws-pilot",
    idempotencyKey: "original-purge-operation",
    program: {
      languageVersion: 2,
      function: "workspace.application.purge.apply",
      arguments: {
        applicationId: "original-target",
        createdAt: "2026-11-08T11:00:00Z",
      },
    },
  });
  localStorage.setItem(key, witness);
  const props = {
    applications,
    selected: 0,
    catalog,
    issuer,
    subject: "same-subject",
    section: "workspace" as const,
    choose: vi.fn(),
    created: vi.fn(),
    deleted: vi.fn(),
  };
  const view = render(<Applications {...props} />);
  expect(screen.getByLabelText("Application ID to delete")).toHaveValue(
    "original-target",
  );
  view.rerender(
    <Applications {...props} issuer="https://other-authority.example" />,
  );
  expect(screen.getByLabelText("Application ID to delete")).toHaveValue(
    "pilot-fpna",
  );
  expect(screen.getByLabelText("Application ID to delete")).toBeEnabled();
  expect(screen.queryByText(/original-target/)).not.toBeInTheDocument();
  expect(localStorage.getItem(key)).toBe(witness);
});

it("retains the committed application when opening fails and retries without another create", async () => {
  const application = {
    workspaceId: "ws-pilot",
    applicationId: "model-2027",
    name: "Model 2027",
    kind: "multidimensional",
    status: "Active",
    enabledCapabilities: [],
    capabilityRevision: 0,
  };
  const otherDraft = { id: "another-editor", label: "Unsaved grid values" };
  setUnsavedWork(otherDraft.id, otherDraft.label, true);
  const created = vi.fn(async () => {
    expect(unsavedWorkSnapshot()).toEqual([otherDraft]);
    if (created.mock.calls.length === 1)
      throw new Error("Catalogue refresh unavailable");
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const fetch = vi.fn(async () => new Response(JSON.stringify(application)));
  vi.stubGlobal("fetch", fetch);
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={catalog}
      choose={vi.fn()}
      created={created}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByLabelText("Stable application ID"), {
    target: { value: "model-2027" },
  });
  fireEvent.change(screen.getByLabelText("Application name"), {
    target: { value: "Model 2027" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The application was created, but it could not be opened: Catalogue refresh unavailable",
  );
  expect(
    screen.getByRole("heading", { name: "Application created" }),
  ).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    "Model 2027 (ws-pilot / model-2027) was created successfully.",
  );
  expect(
    screen.queryByRole("button", { name: "Create and open" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Create application" }),
  ).toBeDisabled();
  expect(unsavedWorkSnapshot()).toEqual([otherDraft]);
  fireEvent.click(screen.getByRole("button", { name: "Refresh and open" }));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent(
      "Model 2027 was created and opened.",
    ),
  );
  expect(created).toHaveBeenCalledTimes(2);
  expect(created).toHaveBeenNthCalledWith(
    1,
    application,
    expect.any(AbortSignal),
    true,
  );
  expect(created).toHaveBeenNthCalledWith(
    2,
    application,
    expect.any(AbortSignal),
    true,
  );
  expect(fetch).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Create application" }),
  ).toBeEnabled();
});

it("restores an unconfirmed creation after navigation and replays only its original request", async () => {
  const application = {
    workspaceId: "ws-pilot",
    applicationId: "capacity",
    name: "Capacity planning",
    kind: "multidimensional",
    status: "Active",
    enabledCapabilities: [],
    capabilityRevision: 0,
  };
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const sent: unknown[] = [];
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe("/api/workspace-application");
    sent.push(JSON.parse(String(init.body)));
    if (sent.length === 1) throw new TypeError("Response interrupted");
    if (sent.length === 2)
      return Response.json({ ...application, applicationId: "other" });
    return Response.json(application);
  });
  vi.stubGlobal("fetch", fetch);
  const props = {
    applications,
    selected: 0,
    catalog,
    issuer: "https://authority.example",
    subject: "original-owner",
    choose: vi.fn(),
    created: vi.fn(async () => {}),
  };
  const first = render(<Applications {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByLabelText("Stable application ID"), {
    target: { value: "capacity" },
  });
  fireEvent.change(screen.getByLabelText("Application name"), {
    target: { value: "Capacity planning" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
  expect(
    await screen.findByRole("heading", {
      name: "Application creation unconfirmed",
    }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Create application" }),
  ).toBeDisabled();
  expect(
    screen.queryByRole("textbox", { name: "Application name" }),
  ).not.toBeInTheDocument();
  first.rerender(<Applications {...props} section="workspace" />);
  expect(
    screen.queryByRole("button", { name: "Retry original creation" }),
  ).toBeNull();
  expect(sent).toHaveLength(1);
  first.rerender(<Applications {...props} section="applications" />);
  expect(
    await screen.findByRole("button", { name: "Retry original creation" }),
  ).toBeEnabled();
  first.unmount();

  const other = render(
    <Applications {...props} issuer="https://other-authority.example" />,
  );
  expect(
    screen.queryByText("Capacity planning (capacity)"),
  ).not.toBeInTheDocument();
  other.unmount();
  const returned = render(<Applications {...props} />);
  const replay = await screen.findByRole("button", {
    name: "Retry original creation",
  });
  fireEvent.click(replay);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "could not confirm the original application",
  );
  expect(props.created).not.toHaveBeenCalled();
  returned.rerender(
    <Applications
      {...props}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          workspaceAdministrator: false,
        },
      }}
    />,
  );
  expect(replay).toBeDisabled();
  returned.rerender(<Applications {...props} />);
  fireEvent.click(replay);
  await waitFor(() => expect(props.created).toHaveBeenCalledOnce());
  expect(props.created).toHaveBeenCalledWith(
    application,
    expect.any(AbortSignal),
    false,
  );
  expect(
    screen.queryByRole("button", { name: "Retry original creation" }),
  ).not.toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();
  expect(sent).toHaveLength(3);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[2]).toEqual(sent[0]);
});

it("requires another review and a new identity after a definitive creation refusal", async () => {
  const send = vi.fn(async (_path: string, _init: RequestInit) =>
    Response.json({ code: "APPLICATION_ID_OR_NAME_EXISTS" }, { status: 409 }),
  );
  vi.stubGlobal("fetch", send);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={catalog}
      choose={vi.fn()}
      created={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByLabelText("Stable application ID"), {
    target: { value: "capacity" },
  });
  const name = () => screen.getByLabelText("Application name");
  const review = () => screen.getByRole("button", { name: "Create and open" });
  const submit = () => screen.getByRole("button", { name: "Create and open" });
  fireEvent.change(name(), { target: { value: "Capacity A" } });
  fireEvent.click(submit());
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "APPLICATION_ID_OR_NAME_EXISTS",
  );
  expect(
    screen.queryByRole("button", { name: "Retry original creation" }),
  ).not.toBeInTheDocument();
  fireEvent.change(name(), { target: { value: "Capacity B" } });
  expect(submit()).toBeEnabled();
  fireEvent.click(submit());
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "APPLICATION_ID_OR_NAME_EXISTS",
  );
  const [first, second] = send.mock.calls.map(([, init]) =>
    JSON.parse(String(init.body)),
  );
  expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
  expect(second.program.arguments.name).toBe("Capacity B");
});

it("filters the authoritative application catalogue without changing access", () => {
  render(
    <Applications
      applications={[
        ...applications,
        {
          workspaceId: "ws-forecast",
          applicationId: "rolling-plan",
          name: "Rolling Forecast",
          status: "Active",
          kind: "blank",
        },
      ]}
      selected={1}
      catalog={catalog}
      subject="owner-subject"
      identityBinding={preferenceBinding}
      choose={vi.fn()}
      created={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("Search applications"), {
    target: { value: "forecast" },
  });
  expect(
    screen.getByRole("button", { name: /^Open Rolling Forecast / }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /^Open Pilot FP&A / }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/1 of 1 applications shown/)).toBeInTheDocument();
});

it("stores identity-scoped favorites without opening the application", () => {
  const choose = vi.fn();
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={catalog}
      subject="owner-subject"
      identityBinding={preferenceBinding}
      choose={choose}
      created={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Add Pilot FP&A to favorites" }),
  );
  expect(choose).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Remove Pilot FP&A from favorites" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    JSON.parse(
      window.localStorage.getItem(
        applicationPreferenceKey(preferenceBinding),
      ) || "{}",
    ),
  ).toEqual({ favorites: ["ws-pilot/pilot-fpna"], recent: [] });
  fireEvent.click(screen.getByRole("button", { name: "Favorites (1)" }));
  expect(
    screen.getByRole("button", { name: /^Open Pilot FP&A / }),
  ).toBeVisible();
});

it("records an explicit open as recent and preserves the original catalogue index", () => {
  const choose = vi.fn();
  const expanded = [
    ...applications,
    {
      workspaceId: "ws-forecast",
      applicationId: "rolling-plan",
      name: "Rolling Forecast",
      status: "Active",
      kind: "blank",
    },
  ];
  render(
    <Applications
      applications={expanded}
      selected={1}
      catalog={catalog}
      subject="owner-subject"
      identityBinding={preferenceBinding}
      choose={choose}
      created={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /^Open Rolling Forecast / }),
  );
  expect(choose).toHaveBeenCalledWith(1);
  expect(
    JSON.parse(
      window.localStorage.getItem(
        applicationPreferenceKey(preferenceBinding),
      ) || "{}",
    ),
  ).toEqual({ favorites: [], recent: ["ws-forecast/rolling-plan"] });
});

it("uses the workspace selector to choose the first accessible application", () => {
  const choose = vi.fn();
  render(
    <Applications
      applications={[
        ...applications,
        {
          workspaceId: "ws-forecast",
          applicationId: "rolling-plan",
          name: "Rolling Forecast",
          status: "Active",
        },
      ]}
      selected={0}
      catalog={catalog}
      choose={choose}
      created={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("Workspace selector"), {
    target: { value: "ws-forecast" },
  });
  expect(choose).toHaveBeenCalledWith(1);
});

it("builds the single programmable multidimensional lifecycle program", () => {
  expect(applicationCreateProgram("model-2027", "Model 2027")).toEqual({
    languageVersion: 2,
    function: "workspace.application.create",
    arguments: {
      applicationId: "model-2027",
      name: "Model 2027",
      kind: "multidimensional",
    },
  });
});

it("keeps application creation out of the reader's directory", () => {
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={{
        ...catalog,
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: false,
        },
      }}
      choose={vi.fn()}
      created={vi.fn()}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Create application" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText(/requires Workspace Administrator access/),
  ).not.toBeInTheDocument();
});

it("submits the reviewed contract then hands the result to catalogue refresh", async () => {
  const created = vi.fn(async () => undefined);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  vi.stubGlobal("crypto", { randomUUID: () => "create-app-1" });
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          workspaceId: "ws-pilot",
          applicationId: "model-2027",
          name: "Model 2027",
          kind: "multidimensional",
          status: "Active",
          enabledCapabilities: [],
          capabilityRevision: 0,
          blueprintVersion: 2,
          metadataRevision: 1,
          dimensions: [
            "Account",
            "Entity",
            "Year",
            "Period",
            "View",
            "Value",
            "Scenario",
            "DataType",
          ],
        }),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={catalog}
      choose={vi.fn()}
      created={created}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByLabelText(/Stable application ID/), {
    target: { value: "model-2027" },
  });
  fireEvent.change(screen.getByLabelText("Application name"), {
    target: { value: "Model 2027" },
  });
  const review = screen.getByRole("button", { name: "Create and open" });
  expect(review).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "Create and open" }));

  await waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect(confirm).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith(
    "/api/workspace-application",
    expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      body: JSON.stringify({
        workspaceId: "ws-pilot",
        confirmed: true,
        idempotencyKey: "application-ui-create-app-1",
        program: applicationCreateProgram("model-2027", "Model 2027"),
      }),
    }),
  );
});

it("invalidates approval when a reviewed field changes", () => {
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={catalog}
      choose={vi.fn()}
      created={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  const id = screen.getByLabelText(/Stable application ID/);
  fireEvent.change(id, { target: { value: "plan-2027" } });
  fireEvent.change(screen.getByLabelText("Application name"), {
    target: { value: "Plan 2027" },
  });
  const review = screen.getByRole("button", { name: "Create and open" });

  fireEvent.change(id, { target: { value: "plan-2028" } });

  expect(screen.getByRole("button", { name: "Create and open" })).toBeEnabled();
});

it("uses the current blueprint preview without changing creation approval", () => {
  const props = {
    applications: [{ ...applications[0], workspaceName: "Pilot Workspace" }],
    selected: 0,
    choose: vi.fn(),
    created: vi.fn(),
  };
  const blueprint: ApplicationCatalog["applicationBlueprint"] = {
    version: 2,
    dimensions: [
      {
        dimensionId: "Entity",
        name: "Operating units",
        modelRole: "Entity",
        semanticRole: "Core entity",
        density: "Sparse",
        shortDescription: "The business objects being modeled.",
        detailedDescription: "Define their relationships with hierarchies.",
      },
    ],
  };
  const { rerender } = render(
    <Applications
      {...props}
      catalog={{ ...catalog, applicationBlueprint: blueprint }}
    />,
  );
  expect(
    screen.getByRole("combobox", { name: "Workspace selector" }),
  ).toHaveDisplayValue("Pilot Workspace (ws-pilot)");
  fireEvent.click(screen.getByText("Workspace details"));
  expect(screen.getByText(/Workspace ID:/)).toHaveTextContent("ws-pilot");
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(
    screen.getByRole("textbox", { name: "Stable application ID" }),
    {
      target: { value: "operating-model" },
    },
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Application name" }), {
    target: { value: "Operating Model" },
  });
  const review = screen.getByRole("button", { name: "Create and open" });
  const create = screen.getByRole("button", { name: "Create and open" });
  const help = screen.getByRole("button", {
    name: "What is created automatically?",
  });
  expect(help).toHaveTextContent("What is created automatically?");
  expect(help.closest("label")).toBeNull();
  const helpContent = document.getElementById(
    help.getAttribute("aria-controls")!,
  );
  expect(helpContent).not.toBeVisible();
  expect(help).toHaveAttribute("aria-expanded", "false");
  help.focus();
  fireEvent.click(help);
  const disclosure = screen.getByRole("region", {
    name: "Automatic application blueprint",
  });
  expect(disclosure).toBe(helpContent);
  expect(help).toHaveAttribute("aria-expanded", "true");
  expect(disclosure).toHaveTextContent("Operating units");
  expect(disclosure).toHaveTextContent("The business objects being modeled.");
  expect(disclosure).not.toHaveTextContent("Scenario");
  expect(help).toHaveFocus();

  expect(create).toBeEnabled();
  rerender(<Applications {...props} catalog={catalog} />);
  expect(disclosure).toHaveTextContent(
    "The current workspace did not provide a blueprint preview.",
  );
  expect(disclosure).not.toHaveTextContent("Operating units");
  fireEvent.keyDown(help, { key: "Escape" });
  expect(help).toHaveFocus();
  expect(helpContent).not.toBeVisible();
  fireEvent.click(help);
  expect(helpContent).toBeVisible();

  expect(create).toBeEnabled();
});

it("restores the filtered directory and focuses the opened application after a workspace visit", () => {
  const choose = vi.fn();
  const apps = [
    ...applications,
    { ...applications[0], applicationId: "cash", name: "Cash forecast" },
  ];
  localStorage.setItem(
    applicationPreferenceKey(preferenceBinding),
    JSON.stringify({
      favorites: ["ws-pilot/pilot-fpna", "other/app", "ws-pilot/removed"],
      recent: [],
    }),
  );
  const shell = (shown: boolean, items = apps) => (
    <ViewMemoryProvider identity="directory-owner">
      {shown && (
        <Applications
          applications={items}
          selected={0}
          catalog={catalog}
          subject="directory-owner"
          identityBinding={preferenceBinding}
          choose={choose}
          created={vi.fn()}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(shell(true));
  fireEvent.change(screen.getByLabelText("Search applications"), {
    target: { value: "Pilot" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Favorites (1)" }));
  fireEvent.click(screen.getByRole("button", { name: /^Open Pilot FP&A / }));
  expect(choose).toHaveBeenCalledWith(0);
  view.rerender(shell(false));
  view.rerender(shell(true));
  expect(screen.getByLabelText("Search applications")).toHaveValue("Pilot");
  expect(screen.getByRole("button", { name: "Favorites (1)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    screen.getByRole("button", { name: /^Open Pilot FP&A / }),
  ).toHaveFocus();
  const input = screen.getByLabelText("Search applications");
  input.focus();
  fireEvent.change(input, { target: { value: "unmatched" } });
  expect(screen.getByText("No matching applications")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(input).toHaveValue("");
  expect(input).toHaveFocus();
  expect(
    screen.getByRole("button", { name: "All applications" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    screen.getByRole("button", { name: /^Open Cash forecast / }),
  ).toBeVisible();
});

it("retains separate workspace filters while deriving favorites only from current accessible applications", () => {
  const apps = [
    ...applications,
    {
      ...applications[0],
      workspaceId: "regional",
      applicationId: "regional",
      name: "Regional forecast",
    },
  ];
  localStorage.setItem(
    applicationPreferenceKey(preferenceBinding),
    JSON.stringify({
      favorites: ["ws-pilot/pilot-fpna", "regional/regional", "other/removed"],
      recent: [],
    }),
  );
  const shell = (index: number) => (
    <ViewMemoryProvider identity="directory-owner">
      <Applications
        key={apps[index].workspaceId}
        applications={apps}
        selected={index}
        catalog={catalog}
        subject="directory-owner"
        identityBinding={preferenceBinding}
        choose={vi.fn()}
        created={vi.fn()}
      />
    </ViewMemoryProvider>
  );
  const view = render(shell(0));
  fireEvent.change(screen.getByLabelText("Search applications"), {
    target: { value: "Pilot" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Favorites (1)" }));
  view.rerender(shell(1));
  expect(screen.getByLabelText("Search applications")).toHaveValue("");
  expect(
    screen.getByRole("button", { name: "All applications" }),
  ).toHaveAttribute("aria-pressed", "true");
  fireEvent.change(screen.getByLabelText("Search applications"), {
    target: { value: "regional" },
  });
  view.rerender(shell(0));
  expect(screen.getByLabelText("Search applications")).toHaveValue("Pilot");
  expect(screen.getByRole("button", { name: "Favorites (1)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  view.rerender(shell(1));
  expect(screen.getByLabelText("Search applications")).toHaveValue("regional");
});

it("never restores a removed application record and resets tab hints for another identity", () => {
  const shell = (shown: boolean, identity = "owner", items = applications) => (
    <ViewMemoryProvider identity={identity}>
      {shown && (
        <Applications
          key={identity}
          applications={items}
          selected={0}
          catalog={catalog}
          subject={identity}
          choose={vi.fn()}
          created={vi.fn()}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(shell(true));
  fireEvent.change(screen.getByLabelText("Search applications"), {
    target: { value: "FP&A" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Open Pilot FP&A / }));
  view.rerender(shell(false));
  const changed = [
    { ...applications[0], applicationId: "cash", name: "Cash forecast" },
  ];
  view.rerender(shell(true, "owner", changed));
  expect(
    screen.queryByRole("button", { name: /^Open Pilot FP&A / }),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("Search applications")).toHaveFocus();
  expect(screen.getByText("No matching applications")).toBeVisible();
  view.rerender(shell(true, "other", changed));
  expect(screen.getByLabelText("Search applications")).toHaveValue("");
  expect(
    screen.getByRole("button", { name: /^Open Cash forecast / }),
  ).toBeVisible();
});

it("isolates favorites and recent applications by the verified identity binding", () => {
  const first = "1".repeat(64),
    second = "2".repeat(64);
  const choose = vi.fn();
  const props = {
    applications,
    selected: 0,
    catalog,
    subject: "same-subject",
    choose,
    created: vi.fn(),
  };
  const view = render(<Applications {...props} identityBinding={first} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Add Pilot FP&A to favorites" }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Open Pilot FP&A / }));
  expect(readApplicationPreferences(first)).toEqual({
    favorites: ["ws-pilot/pilot-fpna"],
    recent: ["ws-pilot/pilot-fpna"],
  });
  view.rerender(<Applications {...props} identityBinding={second} />);
  expect(
    screen.getByRole("button", { name: "Add Pilot FP&A to favorites" }),
  ).toHaveAttribute("aria-pressed", "false");
  expect(readApplicationPreferences(second)).toEqual({
    favorites: [],
    recent: [],
  });
  fireEvent.click(screen.getByRole("button", { name: /^Open Pilot FP&A / }));
  expect(readApplicationPreferences(second)).toEqual({
    favorites: [],
    recent: ["ws-pilot/pilot-fpna"],
  });
  view.rerender(<Applications {...props} identityBinding={first} />);
  expect(
    screen.getByRole("button", { name: "Remove Pilot FP&A from favorites" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(choose).toHaveBeenCalledTimes(2);
});

it("does not import unattributed preferences and keeps malformed or blocked storage harmless", () => {
  localStorage.setItem(
    "openepm:applications:same-subject",
    JSON.stringify({ favorites: ["ws-pilot/pilot-fpna"], recent: [] }),
  );
  expect(readApplicationPreferences(preferenceBinding)).toEqual({
    favorites: [],
    recent: [],
  });
  expect(readApplicationPreferences("")).toEqual({ favorites: [], recent: [] });
  localStorage.setItem(applicationPreferenceKey(preferenceBinding), "not json");
  expect(readApplicationPreferences(preferenceBinding)).toEqual({
    favorites: [],
    recent: [],
  });
  localStorage.setItem(
    applicationPreferenceKey(preferenceBinding),
    JSON.stringify({
      favorites: [
        "same",
        "same",
        42,
        ...Array.from({ length: 50 }, (_, i) => `app-${i}`),
      ],
      recent: null,
    }),
  );
  expect(readApplicationPreferences(preferenceBinding).favorites).toHaveLength(
    30,
  );
  expect(readApplicationPreferences(preferenceBinding).favorites[0]).toBe(
    "same",
  );
  expect(readApplicationPreferences(preferenceBinding).recent).toEqual([]);
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("Storage unavailable");
  });
  const choose = vi.fn();
  render(
    <Applications
      applications={applications}
      selected={0}
      catalog={catalog}
      identityBinding={preferenceBinding}
      choose={choose}
      created={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Add Pilot FP&A to favorites" }),
  );
  expect(
    screen.getByRole("button", { name: "Remove Pilot FP&A from favorites" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /^Open Pilot FP&A / }));
  expect(choose).toHaveBeenCalledWith(0);
});

it("opens the recovered application from completion feedback while preserving catalogue filters and current authority", async () => {
  const application = {
    workspaceId: "ws-pilot",
    applicationId: "treasury",
    name: "Treasury planning",
    kind: "multidimensional",
    status: "Active",
    enabledCapabilities: [],
    capabilityRevision: 0,
  };
  const otherWorkspace = { ...application, workspaceId: "other-workspace" };
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      if (sent.length === 1) throw new TypeError("Reply interrupted");
      return Response.json(application);
    }),
  );
  const props = {
    applications,
    selected: 0,
    catalog,
    choose: vi.fn(),
    created: vi.fn(async () => {}),
  };
  const view = render(<Applications {...props} />);
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search applications" }),
    {
      target: { value: "Pilot" },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Favorites (0)" }));
  fireEvent.click(screen.getByRole("button", { name: "Create application" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Application name" }), {
    target: { value: application.name },
  });
  fireEvent.change(
    screen.getByRole("textbox", { name: "Stable application ID" }),
    {
      target: { value: application.applicationId },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Create and open" }));
  const retry = await screen.findByRole("button", {
    name: "Retry original creation",
  });
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  await waitFor(() => expect(props.created).toHaveBeenCalledOnce());
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  // A committed creation reply alone must not grant an Open action.
  expect(
    screen.queryByRole("button", {
      name: "Open application: Treasury planning",
    }),
  ).toBeNull();
  view.rerender(
    <Applications
      {...props}
      applications={[...applications, otherWorkspace]}
    />,
  );
  expect(
    screen.queryByRole("button", {
      name: "Open application: Treasury planning",
    }),
  ).toBeNull();
  view.rerender(
    <Applications
      {...props}
      applications={[...applications, otherWorkspace, application]}
    />,
  );
  const open = await screen.findByRole("button", {
    name: "Open application: Treasury planning",
  });
  expect(open).toBeVisible();
  expect(
    screen.getByRole("searchbox", { name: "Search applications" }),
  ).toHaveValue("Pilot");
  expect(screen.getByRole("button", { name: "Favorites (0)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(document.querySelectorAll(".application-card-open")).toHaveLength(0);
  fireEvent.click(open);
  expect(props.choose).toHaveBeenCalledWith(2);
  expect(sent).toHaveLength(2);
  // Changing the authoritative list must remove access to the old target.
  view.rerender(
    <Applications
      {...props}
      applications={[...applications, otherWorkspace]}
    />,
  );
  expect(
    screen.queryByRole("button", {
      name: "Open application: Treasury planning",
    }),
  ).toBeNull();
  // Completion feedback belongs to the initiating identity/workspace.
  view.rerender(<Applications {...props} issuer="https://different.example" />);
  expect(screen.queryByText(/Treasury planning was created/)).toBeNull();
});
