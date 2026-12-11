import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import * as exactCellMutation from "./exact-cell-mutation";
import { ViewMemoryProvider } from "./view-memory";
import {
  Analyze,
  buildScanArguments,
  buildWritebackProgram,
  canOpenSavedGrid,
  collectAnalyzeDimensions,
  collectAnalyzeMembers,
  collectSavedGrids,
  cubeViewRowsToCells,
  gridDensityStorageKey,
  gridKeyTarget,
  hasResolvedNextPage,
  resolvedGridProgram,
  resolvedReadStatus,
  resolvedRowsToCells,
  resolvedPageCells,
  cellClass,
  cellPresence,
  cellValue,
  ExactGridNumber,
  GridCellValue,
  savedGridDeleteProgram,
  savedGridListArguments,
  savedGridSaveProgram,
} from "./Analyze";
import { operationAdmissionResponse } from "./test-setup";
import { unsavedWorkSnapshot } from "./unsaved-work";
import { canonicalProgramDigest } from "./canonical-program-digest";

it.each([
  "9007199254740993.12345678",
  "-0.00000001",
  "+1250000.00000000",
  "0001234.00000000",
  "0",
  "-0.00000000",
  "1e-8",
  "not a decimal",
  "",
])("preserves exact numeric text for display and selection: %s", (value) => {
  const view = render(<ExactGridNumber value={value} />);
  expect(view.container.textContent).toBe(value);
});

it("keeps separate source values, missing values and empty text distinct in the grid", () => {
  const value = (
    text: string | null,
    unit: string | Record<string, unknown>,
  ) => ({
    present: text !== null,
    value: text,
    unit,
    origin: "input",
    currentness: "current",
    resultStateToken: null,
  });
  const cell = {
    members: {},
    kind: "text" as const,
    layerValues: {
      raw: [value("9007199254740993.12345678", "amount"), value("", "text")],
      calculated: [value(null, "amount"), value("1.20", { memberId: "CHF" })],
    },
  };
  const view = render(<GridCellValue cell={cell} />);
  const sources = view.container.querySelectorAll(".grid-source-layer");
  expect(sources).toHaveLength(2);
  expect(sources[0]).toHaveTextContent(
    "Raw: 9007199254740993.12345678Empty text",
  );
  expect(sources[1]).toHaveTextContent("Calculated: Missing1.20 CHF");
});

function gridLayoutEntry() {
  return (
    screen.queryByRole("button", { name: "Edit layout" }) ||
    screen.getByRole("button", { name: "New view" })
  );
}

function showViewLibrary() {
  const views = screen.queryByRole("button", { name: "Views" });
  if (views?.getAttribute("aria-expanded") === "false") fireEvent.click(views);
  expect(screen.getByRole("region", { name: "Saved views" })).toBeVisible();
}

it("waits for the catalogue and describes omitted metadata reads without a permission claim", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const app = {
    workspaceId: "w",
    applicationId: "a",
    name: "Model",
    status: "Active",
  };
  const view = render(
    <Analyze app={app} catalog={null} index={0} subject="reader" />,
  );
  expect(screen.getByLabelText("Grid read unavailable")).toHaveTextContent(
    "Checking grid availability",
  );
  expect(fetch).not.toHaveBeenCalled();
  view.rerender(
    <Analyze
      app={app}
      catalog={{
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: true,
        },
        enabledCapabilities: [],
        functions: {},
        revisions: { metadata: 1, data: 1, security: 1, policy: 1, commit: 1 },
      }}
      index={0}
      subject="reader"
    />,
  );
  expect(screen.getByLabelText("Grid read unavailable")).toHaveTextContent(
    "Model metadata is not available in the current application context",
  );
  expect(
    screen.queryByText(/current role cannot|not authorized/),
  ).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["initial mount", "application switch"])(
  "initializes an exact native read from the loaded catalogue after %s",
  async (entry) => {
    const calls: any[] = [];
    const response = (result: unknown) =>
      new Response(JSON.stringify({ result }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path, init) => {
        const body = JSON.parse(String(init?.body));
        calls.push(body);
        if (body.program.function === "metadata.dimension.list")
          return savedViewDimensions();
        if (body.program.function === "metadata.member.list")
          return response({
            rows: ["Cash", "Receivables"].map((member_id) => ({
              member_id,
              name: member_id,
              status: "Active",
            })),
            metadataRevision: 11,
            nextAfterMemberId: null,
          });
        if (body.program.function === "facts.cube.resolved.read")
          return response({
            rows: [],
            snapshot: { commitRevision: 9 },
            stages: [],
            presentation: {
              pageSize: 100,
              rowCount: 0,
              suppression: { missing: false, zero: false },
            },
          });
        throw new Error(`Unexpected ${body.program.function}`);
      }),
    );
    const catalog = {
      ...savedViewCatalog(),
      functions: {
        "metadata.dimension.list": {},
        "metadata.member.list": {},
        "facts.cube.resolved.read": {},
      },
    };
    const nextApp = { ...savedViewApp, applicationId: "next-app" };
    const view = render(
      <Analyze
        app={savedViewApp}
        catalog={entry === "initial mount" ? null : catalog}
        index={0}
        subject="owner"
      />,
    );
    if (entry === "application switch") {
      await waitFor(() =>
        expect(screen.getByLabelText("Values to show")).toHaveValue("own"),
      );
      fireEvent.change(screen.getByLabelText("Values to show"), {
        target: { value: "stored" },
      });
      view.rerender(
        <Analyze app={nextApp} catalog={null} index={1} subject="owner" />,
      );
    }
    expect(screen.getByLabelText("Grid read unavailable")).toHaveTextContent(
      "Checking grid availability",
    );
    const currentApp = entry === "application switch" ? nextApp : savedViewApp;
    view.rerender(
      <Analyze app={currentApp} catalog={catalog} index={1} subject="owner" />,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Values to show")).toHaveValue("own"),
    );
    fireEvent.click(gridLayoutEntry());
    await waitFor(() =>
      expect(screen.getAllByRole("option", { name: "Account" })).toHaveLength(
        2,
      ),
    );
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Account" },
    });
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "Period" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Choose row members" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Choose row members" }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Search" }));
    fireEvent.click(
      dialog.getByRole("checkbox", {
        name: "Check Receivables · Receivables",
      }),
    );
    fireEvent.click(
      dialog.getByRole("checkbox", { name: "Check Cash · Cash" }),
    );
    fireEvent.click(
      dialog.getByRole("button", { name: "Add checked members" }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Apply selection" }));
    expect(screen.getByRole("button", { name: "Apply layout" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await waitFor(() =>
      expect(
        calls.filter(
          (call) => call.program.function === "facts.cube.resolved.read",
        ),
      ).toHaveLength(1),
    );
    const read = calls.find(
      (call) => call.program.function === "facts.cube.resolved.read",
    );
    expect(read).toMatchObject({
      workspaceId: currentApp.workspaceId,
      applicationId: currentApp.applicationId,
      program: { arguments: { source: { semantics: "own" } } },
    });
    expect(
      read.program.arguments.selection.dimensions.find(
        (item: any) => item.dimensionId === "Account",
      ),
    ).toMatchObject({
      include: { kind: "members", memberIds: ["Receivables", "Cash"] },
      exclude: null,
    });
  },
);

it("preserves an explicit read policy across catalogue loading, grant refresh and capability changes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => savedViewDimensions()),
  );
  const catalog = {
    ...savedViewCatalog(),
    functions: {
      "metadata.dimension.list": {},
      "facts.cube.resolved.read": {},
    },
  };
  const view = render(
    <Analyze app={savedViewApp} catalog={catalog} index={0} subject="owner" />,
  );
  expect(screen.getByLabelText("Values to show")).toHaveValue("own");
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "stored" },
  });
  view.rerender(
    <Analyze app={savedViewApp} catalog={null} index={0} subject="owner" />,
  );
  view.rerender(
    <Analyze
      app={savedViewApp}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
      index={0}
      subject="owner"
    />,
  );
  expect(screen.getByLabelText("Values to show")).toHaveValue("stored");
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "effective" },
  });
  view.rerender(
    <Analyze
      app={savedViewApp}
      catalog={{ ...catalog, functions: { "metadata.dimension.list": {} } }}
      index={0}
      subject="owner"
    />,
  );
  view.rerender(
    <Analyze app={savedViewApp} catalog={catalog} index={0} subject="owner" />,
  );
  expect(screen.getByLabelText("Values to show")).toHaveValue("effective");
  expect(screen.getByLabelText("Grid read unavailable")).toHaveTextContent(
    "Choose a current active binding",
  );
});

it("discards old dimension evidence after an in-place grant change", async () => {
  let finish!: (value: Response) => void;
  let oldSignal: AbortSignal | undefined;
  let reads = 0;
  const response = (name: string) =>
    new Response(
      JSON.stringify({
        result: {
          rows: [
            {
              dimension_id: "Account",
              name,
              model_role: "Account",
              status: "Active",
            },
          ],
          nextAfterDimensionId: null,
          metadataRevision: 1,
        },
      }),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      if (++reads === 1) {
        oldSignal = init.signal;
        return new Promise<Response>((done) => {
          finish = done;
        });
      }
      return response("Current dimension");
    }),
  );
  const app = {
    workspaceId: "w",
    applicationId: "a",
    name: "Model",
    status: "Active",
  };
  const catalog = {
    applicationAccess: { role: "Reader", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: { "metadata.dimension.list": {} },
    revisions: { metadata: 1, data: 1, security: 1, policy: 1, commit: 1 },
  };
  const view = render(
    <Analyze app={app} catalog={catalog} index={0} subject="reader" />,
  );
  await waitFor(() => expect(finish).toBeDefined());
  view.rerender(
    <Analyze
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
      index={0}
      subject="reader"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getAllByRole("option", { name: "Current dimension" }),
    ).toHaveLength(2),
  );
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => finish(response("Old private dimension")));
  expect(
    screen.queryByRole("option", { name: "Old private dimension" }),
  ).not.toBeInTheDocument();
  expect(reads).toBe(2);
});

function viewDefinition({
  id = "grid-a",
  name = "Grid A",
  rows = ["Account"],
  columns = ["Period"],
  pov = {} as Record<string, string>,
  selectedMembers = {} as Record<string, string>,
  kind = "raw" as "raw" | "calculated" | "combined",
  resultKey = null as string | null,
  metadataRevision = 11,
} = {}) {
  const placed = [...rows, ...columns, ...Object.keys(pov)];
  return {
    format: "openepm-cube-view-v1" as const,
    viewId: id,
    name,
    selection: {
      format: "openepm-cube-selection-v1" as const,
      metadataRevision,
      dimensions: placed.map((dimensionId) => ({
        dimensionId,
        include:
          pov[dimensionId] || selectedMembers[dimensionId]
            ? ({
                kind: "member",
                memberId: pov[dimensionId] || selectedMembers[dimensionId],
              } as const)
            : ({
                kind: "members",
                memberIds: [`${dimensionId}-member`] as string[],
              } as const),
        exclude: null,
      })),
    },
    layout: {
      pages: [] as string[],
      rows,
      columns,
      filters: Object.keys(pov),
    },
    dataSource: { kind, resultKey: kind === "raw" ? null : resultKey },
    suppression: { missing: false, zero: false },
    pageSize: 100,
  };
}

it("builds complete pinned own and effective resolved-grid reads", () => {
  const dimensions = [
    {
      dimension_id: "Scenario",
      name: "Scenario",
      model_role: "Scenario",
      status: "Active",
    },
    {
      dimension_id: "Account",
      name: "Account",
      model_role: "Account",
      status: "Active",
    },
  ];
  const members = {
    Scenario: [{ member_id: "Actual", name: "Actual", status: "Active" }],
    Account: [
      { member_id: "Revenue", name: "Revenue", status: "Active" },
      { member_id: "Cost", name: "Cost", status: "Active" },
    ],
  };
  const own = resolvedGridProgram(
    dimensions,
    members,
    { Scenario: "Actual" },
    19,
    { semantics: "own" },
  );
  expect(own.arguments.selection.metadataRevision).toBe(19);
  expect(own.arguments.selection.dimensions).toEqual([
    {
      dimensionId: "Scenario",
      include: { kind: "member", memberId: "Actual" },
      exclude: null,
    },
    {
      dimensionId: "Account",
      include: {
        kind: "members",
        memberIds: ["Revenue", "Cost"],
      },
      exclude: null,
    },
  ]);
  expect(own.arguments.source).toEqual({ semantics: "own" });
  const effective = resolvedGridProgram(
    dimensions,
    members,
    { Scenario: "Actual" },
    19,
    {
      semantics: "effective",
      bindingId: "gross-profit",
      bindingStateToken: "b".repeat(64),
      hierarchies: [],
    },
  );
  expect(effective.arguments.source).toEqual({
    semantics: "effective",
    bindingId: "gross-profit",
    bindingStateToken: "b".repeat(64),
    hierarchies: [],
  });
  expect(effective.arguments.freshness).toBe("current");
  expect(effective.arguments.dynamicFallback).toBe(false);
  const symbolicSelection = {
    format: "openepm-cube-selection-v1" as const,
    metadataRevision: 19,
    dimensions: [
      {
        dimensionId: "Scenario",
        include: { kind: "member", memberId: "Actual" },
        exclude: null,
      },
      {
        dimensionId: "Account",
        include: {
          kind: "hierarchy",
          operator: "base",
          hierarchyId: "accounts",
          memberId: "ProfitAndLoss",
          includeSelf: false,
        },
        exclude: null,
      },
    ],
  };
  const reopened = resolvedGridProgram(
    dimensions,
    members,
    {},
    19,
    { semantics: "own" },
    symbolicSelection,
  );
  expect(reopened.arguments.selection).toEqual(symbolicSelection);
  expect(reopened.arguments.presentation).toEqual({
    pageSize: 100,
    suppression: { missing: false, zero: false },
  });
  const editedAxis = resolvedGridProgram(
    dimensions,
    members,
    { Scenario: "Actual" },
    19,
    { semantics: "own" },
    undefined,
    undefined,
    {
      Account: {
        kind: "hierarchy",
        operator: "descendants",
        hierarchyId: "accounts",
        memberId: "OperatingAccounts",
        includeSelf: false,
      },
    },
  );
  expect(editedAxis.arguments.selection.dimensions).toEqual([
    {
      dimensionId: "Scenario",
      include: { kind: "member", memberId: "Actual" },
      exclude: null,
    },
    {
      dimensionId: "Account",
      include: {
        kind: "hierarchy",
        operator: "descendants",
        hierarchyId: "accounts",
        memberId: "OperatingAccounts",
        includeSelf: false,
      },
      exclude: null,
    },
  ]);
});

it("applies an ordered axis member selection to the canonical resolved read", async () => {
  const calls: Array<{ function: string; arguments: Record<string, unknown> }> =
    [];
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }), {
      headers: { "Content-Type": "application/json" },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program);
      if (body.program.function === "metadata.dimension.list")
        return response({
          rows: [
            {
              dimension_id: "Account",
              name: "Account",
              model_role: "Account",
              status: "Active",
            },
            {
              dimension_id: "Period",
              name: "Period",
              model_role: "Period",
              status: "Active",
            },
            {
              dimension_id: "Scenario",
              name: "Scenario",
              model_role: "Scenario",
              status: "Active",
            },
          ],
          nextAfterDimensionId: null,
          metadataRevision: 11,
        });
      if (body.program.function === "metadata.member.list") {
        const dimensionId = body.program.arguments.dimension;
        return response({
          rows:
            dimensionId === "Account"
              ? [
                  { member_id: "Revenue", name: "Revenue", status: "Active" },
                  { member_id: "Cost", name: "Cost", status: "Active" },
                ]
              : dimensionId === "Period"
                ? [
                    { member_id: "Jan", name: "January", status: "Active" },
                    { member_id: "Feb", name: "February", status: "Active" },
                  ]
                : [{ member_id: "Plan", name: "Plan", status: "Active" }],
          nextAfterMemberId: null,
          metadataRevision: 11,
        });
      }
      if (body.program.function === "facts.cube.resolved.read")
        return response({
          rows: ["Revenue", "Cost"].map((Account) => ({
            members: { Account, Period: "Jan", Scenario: "Plan" },
            present: true,
            value: "1",
            resultUnit: "numeric",
          })),
          snapshot: { commitRevision: 3 },
          stages: [],
          presentation: {
            pageSize: 1,
            suppression: { missing: false, zero: false },
            rowCount: 2,
          },
        });
      throw new Error(`Unexpected function ${body.program.function}`);
    }),
  );

  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Cube",
        status: "Active",
      }}
      catalog={{
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: true,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.cube.resolved.read": {},
        },
        revisions: {
          metadata: 11,
          data: 3,
          policy: 2,
          security: 1,
          commit: 3,
        },
      }}
      index={0}
      subject="owner"
    />,
  );

  await waitFor(() => expect(gridLayoutEntry()).toBeEnabled());
  fireEvent.click(gridLayoutEntry());
  await waitFor(() => expect(screen.getByLabelText("Rows")).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Account" },
  });
  fireEvent.change(screen.getByLabelText("Columns"), {
    target: { value: "Period" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Choose row members" }),
  );
  const chooser = await screen.findByRole("dialog", {
    name: "Choose row members",
  });
  expect(
    within(chooser).getByRole("button", { name: "Apply selection" }),
  ).toBeDisabled();
  fireEvent.click(
    within(chooser).getByRole("checkbox", { name: /^Check Cost ·/ }),
  );
  fireEvent.click(
    within(chooser).getByRole("checkbox", { name: /^Check Revenue ·/ }),
  );
  fireEvent.click(
    within(chooser).getByRole("button", { name: "Add checked members" }),
  );
  fireEvent.click(
    within(chooser).getByRole("button", { name: "Apply selection" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(
      calls.some((call) => call.function === "facts.cube.resolved.read"),
    ).toBe(true),
  );
  const read = calls.find(
    (call) => call.function === "facts.cube.resolved.read",
  )!;
  expect(read.arguments).toMatchObject({
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision: 11,
      dimensions: [
        {
          dimensionId: "Account",
          include: { kind: "members", memberIds: ["Cost", "Revenue"] },
          exclude: null,
        },
        {
          dimensionId: "Period",
          include: { kind: "members", memberIds: ["Jan", "Feb"] },
          exclude: null,
        },
        {
          dimensionId: "Scenario",
          include: { kind: "members", memberIds: ["Plan"] },
          exclude: null,
        },
      ],
    },
    source: { semantics: "own" },
  });
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "Grid results" }))
        .getAllByRole("rowheader")
        .map((row) => row.textContent),
    ).toEqual(["Cost"]),
  );
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(
    within(screen.getByRole("region", { name: "Grid results" }))
      .getAllByRole("rowheader")
      .map((row) => row.textContent),
  ).toEqual(["Revenue"]);
});

it("pages one fixed resolved snapshot without refetching or overlap", () => {
  const cells = ["a", "b", "c"].map((member) => ({
    members: { Account: member },
    kind: "numeric" as const,
    amount: member,
  }));
  expect(resolvedPageCells(cells, 2, 0).map((cell) => cell.amount)).toEqual([
    "a",
    "b",
  ]);
  expect(resolvedPageCells(cells, 2, 2).map((cell) => cell.amount)).toEqual([
    "c",
  ]);
  expect(hasResolvedNextPage(cells, 2, 0)).toBe(true);
  expect(hasResolvedNextPage(cells, 2, 2)).toBe(false);
  expect(hasResolvedNextPage(cells.slice(0, 1), 1, 0)).toBe(false);
});

it("does not infer another page from a one-row authorized snapshot", () => {
  const authorized = [
    {
      members: { Account: "Visible" },
      kind: "numeric" as const,
      amount: "0.00000000",
    },
  ];
  expect(resolvedPageCells(authorized, 1, 0)).toEqual(authorized);
  expect(hasResolvedNextPage(authorized, 1, 0)).toBe(false);
});

it("preserves governed origin, currentness, unit, state and lineage", () => {
  expect(
    resolvedRowsToCells({
      snapshot: { commitRevision: 29 },
      presentation: {
        memberOrder: { Account: ["GrossProfit"] },
        pageSize: 100,
        suppression: { missing: false, zero: false },
        rowCount: 1,
      },
      stages: [],
      rows: [
        {
          members: { Account: "GrossProfit" },
          present: true,
          value: "12.50000000",
          resultUnit: "Currency:USD",
          origin: "materialized",
          currentness: "current",
          resultStateToken: "d".repeat(64),
          lineage: [{ resultKey: "gross-profit" }],
        },
      ],
    }),
  ).toEqual([
    {
      members: { Account: "GrossProfit" },
      kind: "numeric",
      amount: "12.50000000",
      lastRevision: 29,
      resultUnit: "Currency:USD",
      origin: "materialized",
      currentness: "current",
      resultStateToken: "d".repeat(64),
      lineage: [{ resultKey: "gross-profit" }],
    },
  ]);
});

it("keeps resolved text zero and empty text typed as text", () => {
  const page = {
    snapshot: { commitRevision: 29 },
    presentation: {
      memberOrder: { Account: ["0", "empty"] },
      pageSize: 2,
      suppression: { missing: false, zero: true },
      rowCount: 2,
    },
    stages: [],
    rows: ["0", ""].map((value) => ({
      members: { Account: value || "empty" },
      present: true,
      value,
      resultUnit: "text",
      origin: "input",
      currentness: "current",
      resultStateToken: null,
      lineage: [],
    })),
  };
  expect(
    resolvedRowsToCells(page).map((cell) => ({
      kind: cell.kind,
      text: cell.text,
      amount: cell.amount,
    })),
  ).toEqual([
    { kind: "text", text: "0", amount: undefined },
    { kind: "text", text: "", amount: undefined },
  ]);
});

it("renders missing, numeric zero, and empty text as distinct browser states", () => {
  const states = [
    { members: {}, kind: "numeric" as const, amount: null },
    { members: {}, kind: "numeric" as const, amount: "0.00000000" },
    { members: {}, kind: "text" as const, text: null },
    { members: {}, kind: "text" as const, text: "" },
  ];
  expect(
    states.map((cell) => ({
      value: cellValue(cell),
      className: cellClass(cell),
      presence: cellPresence(cell),
    })),
  ).toEqual([
    { value: "—", className: "numeric", presence: "Missing" },
    {
      value: "0.00000000",
      className: "zero",
      presence: "Present numeric zero",
    },
    { value: "—", className: "text", presence: "Missing" },
    { value: "“”", className: "empty-text", presence: "Present empty text" },
  ]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("reads complete Analyze discovery catalogues beyond former caps", async () => {
  let dimensionPage = 0;
  const dimensions = await collectAnalyzeDimensions(
    async (_cursor, revision) => {
      const current = dimensionPage++;
      if (current) expect(revision).toBe(11);
      return {
        rows: Array.from({ length: 100 }, (_unused, row) => ({
          dimension_id: `d-${current}-${row}`,
          name: "Dimension",
          model_role: "Custom",
          status: "Active",
        })),
        nextAfterDimensionId: current === 10 ? null : `d-cursor-${current + 1}`,
        metadataRevision: 11,
      };
    },
  );
  expect(dimensions.rows).toHaveLength(1100);

  let memberPage = 0;
  const members = await collectAnalyzeMembers(async (_cursor, revision) => {
    const current = memberPage++;
    if (current) expect(revision).toBe(11);
    return {
      rows: Array.from({ length: 100 }, (_unused, row) => ({
        member_id: `m-${current}-${row}`,
        name: "Member",
        status: "Active",
      })),
      nextAfterMemberId: current === 100 ? null : `m-cursor-${current + 1}`,
      metadataRevision: 11,
    };
  });
  expect(members.rows).toHaveLength(10100);

  let gridPage = 0;
  const grids = await collectSavedGrids(async () => {
    const current = gridPage++;
    return {
      grids: Array.from({ length: 100 }, (_unused, row) => ({
        gridId: `g-${current}-${row}`,
        stateToken: "a".repeat(64),
        name: "Grid",
        definition: viewDefinition({ id: `g-${current}-${row}`, name: "Grid" }),
        metadataRevision: 11,
        canonicalDigest: "a".repeat(64),
      })),
      nextAfterGridId: current === 10 ? null : `g-cursor-${current + 1}`,
      collectionToken: "b".repeat(64),
    };
  });
  expect(grids.rows).toHaveLength(1100);
});

it("rejects malformed, repeated, duplicate, and drifting Analyze continuations", async () => {
  await expect(
    collectAnalyzeDimensions(async () => ({
      rows: [],
      nextAfterDimensionId: "" as never,
      metadataRevision: 1,
    })),
  ).rejects.toThrow("cursor is invalid");
  let page = 0;
  await expect(
    collectSavedGrids(async () => ({
      grids: [],
      nextAfterGridId: page++ < 1 ? "same" : "same",
      collectionToken: "b".repeat(64),
    })),
  ).rejects.toThrow("cursor repeated");
  let revisionPage = 0;
  await expect(
    collectAnalyzeDimensions(async () => ({
      rows: [
        {
          dimension_id: `d-${revisionPage}`,
          name: "D",
          model_role: "Custom",
          status: "Active",
        },
      ],
      nextAfterDimensionId: revisionPage++ < 1 ? "more" : null,
      metadataRevision: revisionPage === 1 ? 11 : 12,
    })),
  ).rejects.toThrow("changed while reading");
  let duplicatePage = 0;
  await expect(
    collectAnalyzeMembers(async () => ({
      rows: [{ member_id: "same", name: "Member", status: "Active" }],
      nextAfterMemberId: duplicatePage++ < 1 ? "more" : null,
      metadataRevision: 11,
    })),
  ).rejects.toThrow("repeated a row");
});

it("scopes grid density to identity and application without changing data", async () => {
  expect(gridDensityStorageKey("owner@example.com", "ws", "plan")).toBe(
    "openepm:grid-density:owner%40example.com:ws:plan",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              rows: [],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        ),
    ),
  );
  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "plan",
        name: "Plan",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: true,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
        },
        revisions: {
          metadata: 11,
          data: 12,
          policy: 13,
          security: 14,
          commit: 15,
        },
      }}
      index={0}
      subject="owner@example.com"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  const compact = await screen.findByRole("button", {
    name: "Use compact grid",
  });
  expect(compact.closest("section")).toHaveClass("grid-density-comfortable");
  fireEvent.click(compact);
  expect(
    screen.getByRole("button", { name: "Use comfortable grid" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    localStorage.getItem(
      gridDensityStorageKey("owner@example.com", "ws", "plan"),
    ),
  ).toBe("compact");
  expect(
    screen
      .getByRole("button", { name: "Use comfortable grid" })
      .closest("section"),
  ).toHaveClass("grid-density-compact");
});

it("defers effective binding discovery until effective semantics are selected", async () => {
  const functionsCalled: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      functionsCalled.push(body.program.function);
      if (body.program.function === "metadata.dimension.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "facts.cube.resolved.binding.list")
        return new Response(
          JSON.stringify({
            result: {
              bindings: [
                {
                  bindingId: "active-binding",
                  stateToken: "a".repeat(64),
                  bindingDigest: "b".repeat(64),
                  metadataRevision: 11,
                  stages: [{ stageId: "total", kind: "hierarchy_node" }],
                },
              ],
              nextAfterBindingId: null,
            },
          }),
        );
      throw new Error(`Unexpected function ${body.program.function}`);
    }),
  );
  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "plan",
        name: "Plan",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Editor",
          workspaceAdministrator: false,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.cube.resolved.read": {},
          "facts.cube.resolved.binding.list": {},
        },
        revisions: {
          metadata: 11,
          data: 12,
          policy: 13,
          security: 14,
          commit: 15,
        },
      }}
      index={0}
      subject="editor"
    />,
  );
  await waitFor(() =>
    expect(functionsCalled).toContain("metadata.dimension.list"),
  );
  expect(functionsCalled).not.toContain("facts.cube.resolved.binding.list");
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "effective" },
  });
  await waitFor(() =>
    expect(functionsCalled).toContain("facts.cube.resolved.binding.list"),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Effective binding")).toHaveValue(
      `active-binding:${"a".repeat(64)}`,
    ),
  );
  expect(screen.getByLabelText("Values to show")).toHaveValue("effective");
});

it.each(["complete", "refused", "departed"])(
  "handles %s binding continuation without exposing a partial list",
  async (outcome) => {
    const binding = (index: number) => ({
      bindingId: `binding-${String(index).padStart(3, "0")}`,
      stateToken: index === 100 ? "b".repeat(64) : "a".repeat(64),
      bindingDigest: "d".repeat(64),
      metadataRevision: 11,
      stages: [{ stageId: "total", kind: "hierarchy_node" }],
    });
    const firstPage = Array.from({ length: 100 }, (_, index) => binding(index));
    const last = binding(100);
    const pages: unknown[] = [];
    const reads: any[] = [];
    let finishSecond!: (value: Response) => void;
    let secondSignal: AbortSignal | undefined;
    const response = (result: unknown) => Response.json({ result });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        if (program.function === "metadata.dimension.list")
          return savedViewDimensions();
        if (program.function === "metadata.member.list")
          return response({
            rows: [{ member_id: "member", name: "Member", status: "Active" }],
            metadataRevision: 11,
            nextAfterMemberId: null,
          });
        if (program.function === "facts.cube.resolved.binding.list") {
          pages.push(program.arguments);
          if (!program.arguments.afterBindingId)
            return response({
              bindings: firstPage,
              nextAfterBindingId: "binding-099",
            });
          expect(program.arguments).toEqual({
            limit: 100,
            afterBindingId: "binding-099",
          });
          secondSignal = init?.signal as AbortSignal;
          return new Promise<Response>((resolve) => {
            finishSecond = resolve;
          });
        }
        expect(program.function).toBe("facts.cube.resolved.read");
        reads.push(program);
        return response({
          rows: [],
          snapshot: { commitRevision: 20 },
          stages: [],
          presentation: {
            pageSize: 100,
            rowCount: 0,
            suppression: { missing: false, zero: false },
          },
        });
      }),
    );
    render(
      <Analyze
        app={savedViewApp}
        catalog={{
          ...savedViewCatalog(),
          functions: {
            "metadata.dimension.list": {},
            "metadata.member.list": {},
            "facts.cube.resolved.read": {},
            "facts.cube.resolved.binding.list": {},
          },
        }}
        index={0}
        subject="owner"
      />,
    );
    fireEvent.click(gridLayoutEntry());
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Suggest layout" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await waitFor(() => expect(reads).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Values to show"), {
      target: { value: "effective" },
    });
    await waitFor(() => expect(finishSecond).toBeTypeOf("function"));
    expect(screen.getByLabelText("Effective binding")).toBeDisabled();
    expect(screen.queryByRole("option", { name: /binding-000/ })).toBeNull();
    expect(reads).toHaveLength(1);
    if (outcome === "refused") {
      await act(async () =>
        finishSecond(Response.json({ code: "ACCESS_DENIED" }, { status: 403 })),
      );
      await waitFor(() =>
        expect(screen.getByLabelText("Effective binding")).toBeEnabled(),
      );
      expect(
        within(screen.getByLabelText("Effective binding")).getAllByRole(
          "option",
        ),
      ).toHaveLength(1);
      expect(reads).toHaveLength(1);
      return;
    }
    if (outcome === "departed") {
      fireEvent.change(screen.getByLabelText("Values to show"), {
        target: { value: "own" },
      });
      await waitFor(() => expect(reads).toHaveLength(2));
      expect(secondSignal?.aborted).toBe(true);
      await act(async () =>
        finishSecond(
          response({ bindings: [last], nextAfterBindingId: "binding-100" }),
        ),
      );
      expect(pages).toHaveLength(2);
      expect(reads).toHaveLength(2);
      expect(reads[1].arguments.source.semantics).toBe("own");
      expect(screen.queryByLabelText("Effective binding")).toBeNull();
      return;
    }
    await act(async () =>
      finishSecond(response({ bindings: [last], nextAfterBindingId: null })),
    );
    await waitFor(() => expect(reads).toHaveLength(2));
    expect(pages).toEqual([
      { limit: 100 },
      { limit: 100, afterBindingId: "binding-099" },
    ]);
    fireEvent.change(screen.getByLabelText("Effective binding"), {
      target: { value: `${last.bindingId}:${last.stateToken}` },
    });
    await waitFor(() => expect(reads).toHaveLength(3));
    expect(reads[2].arguments.source).toMatchObject({
      semantics: "effective",
      bindingId: last.bindingId,
      bindingStateToken: last.stateToken,
    });
  },
);

it("preserves shared saved-grid list and current-save contracts", () => {
  expect(savedGridListArguments()).toEqual({ limit: 100 });
  expect(savedGridListArguments("grid-a", "b".repeat(64))).toEqual({
    limit: 100,
    afterGridId: "grid-a",
    expectedCollectionToken: "b".repeat(64),
  });
  expect(
    savedGridSaveProgram(
      "actual-by-period",
      viewDefinition({
        id: "actual-by-period",
        name: "Actual by period",
        pov: { Scenario: "Actual" },
      }),
      11,
      "c".repeat(64),
    ),
  ).toEqual({
    languageVersion: 2,
    function: "grid.definition.save",
    arguments: {
      gridId: "actual-by-period",
      definition: viewDefinition({
        id: "actual-by-period",
        name: "Actual by period",
        pov: { Scenario: "Actual" },
      }),
      expectedMetadataRevision: 11,
      expectedStateToken: "c".repeat(64),
    },
  });
  expect(savedGridDeleteProgram("actual-by-period", "c".repeat(64))).toEqual({
    languageVersion: 2,
    function: "grid.definition.delete",
    arguments: {
      gridId: "actual-by-period",
      expectedStateToken: "c".repeat(64),
    },
  });
  const base = {
    gridId: "grid-a",
    stateToken: "a".repeat(64),
    name: "Grid A",
    metadataRevision: 11,
    canonicalDigest: "digest",
  };
  expect(
    canOpenSavedGrid({
      ...base,
      definition: viewDefinition(),
    }),
  ).toBe(true);
  expect(
    canOpenSavedGrid({
      ...base,
      definition: viewDefinition({ rows: ["Account", "Entity"] }),
    }),
  ).toBe(true);
  expect(
    canOpenSavedGrid({
      ...base,
      definition: viewDefinition({
        rows: ["Account", "Entity"],
        pov: { Scenario: "Actual" },
        kind: "calculated",
      }),
    }),
  ).toBe(false);
  expect(
    canOpenSavedGrid({
      ...base,
      definition: viewDefinition({
        rows: ["Account", "Entity"],
        pov: { Scenario: "Actual" },
        kind: "calculated",
        resultKey: "forecast.calculated",
      }),
    }),
  ).toBe(true);
});

it("moves keyboard focus within bounded grid coordinates", () => {
  expect(gridKeyTarget("ArrowRight", 1, 1, 3, 4)).toEqual({
    row: 1,
    column: 2,
  });
  expect(gridKeyTarget("ArrowUp", 0, 2, 3, 4)).toEqual({ row: 0, column: 2 });
  expect(gridKeyTarget("End", 2, 0, 3, 4)).toEqual({ row: 2, column: 3 });
  expect(gridKeyTarget("Enter", 1, 1, 3, 4)).toBeNull();
});

it("preserves the qualified first-page cube scan arguments", () => {
  expect(buildScanArguments({ Scenario: "Actual", Year: "FY27" }, 100)).toEqual(
    {
      members: { Scenario: "Actual", Year: "FY27" },
      limit: 100,
      includeMissing: false,
      includeZero: true,
    },
  );
});

it("labels only exact current materialized empty evidence as empty", () => {
  const emptyPage = {
    snapshot: { commitRevision: 29 },
    presentation: {
      memberOrder: { Account: [] },
      pageSize: 100,
      suppression: { missing: false, zero: false },
      rowCount: 0,
    },
    rows: [],
    stages: [
      {
        stage: "input" as const,
        sourceDigest: "input",
        resolutionDigest: "resolution",
        currentness: "current" as const,
      },
      {
        stage: "materialized" as const,
        sourceDigest: "calculation",
        currentness: "current" as const,
        definitions: [
          {
            stageId: "gross-profit",
            resultStateToken: "d".repeat(64),
            presence: "empty" as const,
            definitionStatus: "active",
          },
        ],
      },
    ],
  };
  expect(resolvedReadStatus(emptyPage)).toBe("current-empty");
  expect(
    resolvedReadStatus({
      ...emptyPage,
      stages: [{ ...emptyPage.stages[1], currentness: "stale" }],
    }),
  ).toBe("current");
  expect(resolvedReadStatus({ ...emptyPage, stages: [] })).toBe("current");
  expect(
    resolvedReadStatus({
      ...emptyPage,
      stages: [
        {
          ...emptyPage.stages[1],
          definitions: [
            {
              ...emptyPage.stages[1].definitions![0],
              presence: "present",
            },
          ],
        },
      ],
    }),
  ).toBe("current");
});

it("preserves the qualified cursor page contract", () => {
  expect(buildScanArguments({ Scenario: "Ignored" }, 100, "cursor-2")).toEqual({
    cursor: "cursor-2",
  });
});

it("maps saved-view suppression to explicit server inclusion flags", () => {
  expect(
    buildScanArguments({ Scenario: "Actual" }, 25, null, {
      missing: false,
      zero: true,
    }),
  ).toEqual({
    members: { Scenario: "Actual" },
    limit: 25,
    includeMissing: true,
    includeZero: false,
  });
});

it("preserves exact Add and Clear writeback literals", () => {
  expect(
    buildWritebackProgram(
      "numeric",
      "add",
      { Account: "Revenue" },
      "1.25",
      "change-1",
    ),
  ).toEqual({
    languageVersion: 2,
    function: "facts.numeric.batch",
    arguments: {
      mutations: [
        {
          coordinate: { Account: "Revenue" },
          op: "add",
          expectedChangeId: "change-1",
          value: { type: "AmountLiteral", decimal: "1.25" },
        },
      ],
    },
  });
  expect(
    buildWritebackProgram(
      "text",
      "clear",
      { Account: "Comment" },
      "ignored",
      "text-1",
    ),
  ).toEqual({
    languageVersion: 2,
    function: "facts.text.batch",
    arguments: {
      mutations: [
        {
          coordinate: { Account: "Comment" },
          op: "clear",
          expectedChangeId: "text-1",
        },
      ],
    },
  });
});

it("reads and saves shared grid definitions through unchanged governed contracts", async () => {
  const calls: Array<{
    path: string;
    body: {
      program: { function: string; arguments: Record<string, unknown> };
      confirmed?: boolean;
      idempotencyKey?: string;
    };
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const body = JSON.parse(String(init?.body));
      calls.push({ path, body });
      if (path === "/api/operation-admission")
        return operationAdmissionResponse("a");
      if (body.program.function === "metadata.dimension.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  dimension_id: "Account",
                  name: "Account",
                  model_role: "Account",
                  status: "Active",
                },
                {
                  dimension_id: "Period",
                  name: "Period",
                  model_role: "Period",
                  status: "Active",
                },
              ],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "grid.definition.list")
        return new Response(
          JSON.stringify({
            result: {
              grids: [],
              nextAfterGridId: null,
              collectionToken: "b".repeat(64),
            },
          }),
        );
      if (body.program.function === "metadata.member.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  member_id: `${body.program.arguments.dimension}-member`,
                  name: "Member",
                  status: "Active",
                },
              ],
              nextAfterMemberId: null,
              metadataRevision: 11,
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            gridId: body.program.arguments.gridId,
            stateToken: "c".repeat(64),
            name: "Actual by period",
            definition: body.program.arguments.definition,
            metadataRevision: 11,
            canonicalDigest: "d".repeat(64),
          },
        }),
      );
    }),
  );

  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: true,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "grid.definition.list": {},
          "grid.definition.save": {},
        },
        revisions: {
          metadata: 11,
          data: 9,
          policy: 1,
          security: 1,
          commit: 9,
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() => expect(screen.getByLabelText("Rows")).toHaveValue(""));
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  const createdId = (screen.getByTestId("saved-view-id") as HTMLInputElement)
    .value;
  expect(createdId).toMatch(/^view-[0-9a-f-]{36}$/);
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Account" },
  });
  fireEvent.change(screen.getByLabelText("Columns"), {
    target: { value: "Period" },
  });
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await waitFor(() =>
    expect(screen.getByText("0 saved views")).toBeInTheDocument(),
  );
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Actual by period" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() =>
    expect(screen.getByText("Saved Actual by period.")).toHaveAttribute(
      "role",
      "status",
    ),
  );
  expect(calls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: "/api/read",
        body: expect.objectContaining({
          program: {
            languageVersion: 2,
            function: "grid.definition.list",
            arguments: { limit: 100 },
          },
        }),
      }),
      expect.objectContaining({
        path: "/api/metadata-action",
        body: expect.objectContaining({
          confirmed: true,
          idempotencyKey: expect.any(String),
          program: {
            languageVersion: 2,
            function: "grid.definition.save",
            arguments: {
              gridId: createdId,
              definition: viewDefinition({
                id: createdId,
                name: "Actual by period",
              }),
              expectedMetadataRevision: 11,
            },
          },
        }),
      }),
    ]),
  );
});

it("uses the shared two-pane chooser instead of a native POV member dropdown", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.dimension.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  dimension_id: "Account",
                  name: "Account",
                  model_role: "Account",
                  status: "Active",
                },
                {
                  dimension_id: "Period",
                  name: "Period",
                  model_role: "Period",
                  status: "Active",
                },
                {
                  dimension_id: "Entity",
                  name: "Entity",
                  model_role: "Entity",
                  status: "Active",
                },
              ],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "metadata.member.list")
        return new Response(
          JSON.stringify({
            result: {
              rows:
                body.program.arguments.dimension === "Entity"
                  ? [
                      {
                        member_id: "CH",
                        name: "Switzerland",
                        status: "Active",
                      },
                      { member_id: "DE", name: "Germany", status: "Active" },
                    ]
                  : [],
              nextAfterMemberId: null,
              metadataRevision: 11,
            },
          }),
        );
      throw new Error(`Unexpected function ${body.program.function}`);
    }),
  );

  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Planner",
          workspaceAdministrator: false,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
        },
        revisions: {
          metadata: 11,
          data: 9,
          policy: 1,
          security: 1,
          commit: 9,
        },
      }}
      index={0}
      subject="planner"
    />,
  );
  await waitFor(() => expect(screen.getByLabelText("Rows")).toHaveValue(""));
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Account" },
  });
  fireEvent.change(screen.getByLabelText("Columns"), {
    target: { value: "Period" },
  });
  expect(
    screen.queryByRole("combobox", { name: /^Entity .*point of view$/ }),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: /^Entity .*point of view$/ }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Choose one Entity member",
  });
  fireEvent.click(within(dialog).getByRole("button", { name: /Germany/ }));

  fireEvent.click(
    within(dialog).getByRole("button", { name: "Apply selection" }),
  );
  expect(
    screen.getByRole("button", { name: /^Entity .*point of view$/ }),
  ).toHaveTextContent("Germany");
});

it("opens an exact multi-axis calculated grid through the existing scan contract", async () => {
  const calls: Array<{
    program: { function: string; arguments: Record<string, unknown> };
  }> = [];
  let canInspect = true;
  const refreshCatalogue = vi
    .fn()
    .mockRejectedValue(new Error("Application access not confirmed"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if (body.program.function === "metadata.dimension.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  dimension_id: "Account",
                  name: "Account",
                  model_role: "Account",
                  status: "Active",
                },
                {
                  dimension_id: "Entity",
                  name: "Entity",
                  model_role: "Entity",
                  status: "Active",
                },
                {
                  dimension_id: "Period",
                  name: "Period",
                  model_role: "Period",
                  status: "Active",
                },
                {
                  dimension_id: "Scenario",
                  name: "Scenario",
                  model_role: "Scenario",
                  status: "Active",
                },
              ],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "grid.definition.list")
        return new Response(
          JSON.stringify({
            result: {
              grids: [
                {
                  gridId: "forecast-grid",
                  stateToken: "c".repeat(64),
                  name: "Forecast calculation",
                  definition: viewDefinition({
                    id: "forecast-grid",
                    name: "Forecast calculation",
                    rows: ["Account", "Entity"],
                    pov: { Scenario: "Forecast" },
                    selectedMembers: {
                      Account: "Revenue",
                      Entity: "CH",
                      Period: "P1",
                    },
                    kind: "calculated",
                    resultKey: "forecast.calculated",
                  }),
                  metadataRevision: 11,
                  canonicalDigest: "digest-2",
                },
              ],
              nextAfterGridId: null,
              collectionToken: "b".repeat(64),
            },
          }),
        );
      if (body.program.function === "metadata.member.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [],
              nextAfterMemberId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "facts.cell.editability.read")
        return canInspect
          ? new Response(
              JSON.stringify({
                result: {
                  editable: false,
                  reasonCode: "CALCULATED_RESULT_READ_ONLY",
                  message:
                    "Calculated result cells are read-only; update an authorized raw input cell or run its governing rule.",
                },
              }),
            )
          : new Response(
              JSON.stringify({ code: "APPLICATION_GRANT_REQUIRED" }),
              {
                status: 403,
              },
            );
      return new Response(
        JSON.stringify({
          result: {
            resultKey: "forecast.calculated",
            resultStateToken: "a".repeat(64),
            inputRevisionStatus: { matchesAtRead: true },
            rows: [
              {
                members: {
                  Account: "Revenue",
                  Entity: "CH",
                  Period: "P1",
                  Scenario: "Forecast",
                },
                amount: "125.00000000",
              },
            ],
            nextCursor: null,
            layer: "calculated",
          },
        }),
      );
    }),
  );

  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: true,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "grid.definition.list": {},
          "facts.calculation.scan": {},
          "facts.cell.editability.read": {},
        },
        revisions: {
          metadata: 11,
          data: 19,
          policy: 1,
          security: 1,
          commit: 19,
        },
      }}
      index={0}
      subject="owner"
      onRefreshCatalog={refreshCatalogue}
    />,
  );
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await waitFor(() =>
    expect(screen.getByRole("radio", { checked: true })).toHaveAttribute(
      "value",
      "forecast-grid",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  expect(screen.getByLabelText("Opened grid layout")).toHaveTextContent(
    "Account / Entity",
  );
  expect(screen.getByLabelText("Opened grid layout")).not.toHaveTextContent(
    "forecast.calculated",
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /\. 125\.00000000$/ }),
    ).toBeInTheDocument(),
  );
  expect(
    screen.getByLabelText("Calculated result context"),
  ).not.toHaveTextContent("a".repeat(64));
  expect(screen.getByLabelText("Calculated result context")).toHaveTextContent(
    "Match",
  );
  expect(screen.getByLabelText("Loaded grid read")).toHaveTextContent(
    "Stored calculated result",
  );
  expect(screen.getByLabelText("Grid snapshot status")).toHaveTextContent(
    "1 loaded cells",
  );
  expect(screen.queryByText("No values loaded")).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", {
      name: /Account Revenue, Entity CH, Period P1, Scenario Forecast/,
    }),
  );
  expect(
    screen.getByRole("complementary", {
      name: "Cell details",
    }),
  ).toHaveTextContent("Calculated result details");
  expect(
    screen.getByLabelText("Calculated result provenance"),
  ).not.toHaveTextContent("a".repeat(64));
  expect(
    screen.getByLabelText("Calculated result provenance"),
  ).toHaveTextContent("Matches at read");
  expect(
    screen.queryByRole("button", { name: "Save changes" }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByLabelText("Cell editability")).not.toHaveTextContent(
      "CALCULATED_RESULT_READ_ONLY",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Close cell details" }));
  canInspect = false;
  fireEvent.click(
    screen.getByRole("button", {
      name: /Account Revenue, Entity CH, Period P1, Scenario Forecast/,
    }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/access|grant/i);
  expect(
    screen.queryAllByRole("button", { name: /\. 125\.00000000$/ }),
  ).toHaveLength(0);
  expect(
    screen.queryByLabelText("Calculated result context"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("Calculated result provenance"),
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Cell details")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Grid snapshot status")).not.toHaveTextContent(
    "1 loaded cells",
  );
  expect(refreshCatalogue).toHaveBeenCalledTimes(1);
  expect(
    calls.filter(({ program }) => program.function === "facts.cube.scan"),
  ).toEqual([]);
  canInspect = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  expect(
    await screen.findByRole("button", { name: /\. 125\.00000000$/ }),
  ).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(calls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        program: {
          languageVersion: 2,
          function: "facts.calculation.scan",
          arguments: {
            members: {
              Account: "Revenue",
              Entity: "CH",
              Period: "P1",
              Scenario: "Forecast",
            },
            limit: 100,
            includeZero: true,
            resultKey: "forecast.calculated",
          },
        },
      }),
    ]),
  );
});

it("opens the exact digest-pinned grid supplied by a workflow destination", async () => {
  const digest = "d".repeat(64);
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program.function);
      if (body.program.function === "metadata.dimension.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            gridId: "workflow-view",
            stateToken: "c".repeat(64),
            name: "Workflow review",
            definition: viewDefinition({
              id: "workflow-view",
              name: "Workflow review",
            }),
            metadataRevision: 11,
            canonicalDigest: digest,
          },
        }),
      );
    }),
  );
  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Plan",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Reader",
          workspaceAdministrator: false,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "grid.definition.read": {},
        },
        revisions: {
          metadata: 11,
          data: 19,
          policy: 1,
          security: 1,
          commit: 19,
        },
      }}
      index={0}
      subject="reviewer"
      targetViewId="workflow-view"
      targetViewDigest={digest}
    />,
  );
  await waitFor(() => expect(calls).toContain("grid.definition.read"));
  fireEvent.click(gridLayoutEntry());
  expect(screen.getByRole("group", { name: "Rows" })).toHaveTextContent(
    "Account",
  );
  expect(screen.getByRole("group", { name: "Columns" })).toHaveTextContent(
    "Period",
  );
});

it("reads the authorized metadata and cube through unchanged V2 programs", async () => {
  const calls: Array<Record<string, unknown>> = [];
  let acceptTransition: (() => void) | undefined;
  let denyGrid = false;
  let cellUnavailable = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        program: { function: string; arguments: Record<string, unknown> };
      };
      calls.push(body as unknown as Record<string, unknown>);
      if (body.program.function === "metadata.dimension.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  dimension_id: "Account",
                  name: "Account",
                  model_role: "Account",
                  status: "Active",
                },
                {
                  dimension_id: "Period",
                  name: "Period",
                  model_role: "Period",
                  status: "Active",
                },
                {
                  dimension_id: "Scenario",
                  name: "Scenario",
                  model_role: "Scenario",
                  status: "Active",
                },
              ],
              nextAfterDimensionId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "metadata.member.list")
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                { member_id: "Actual", name: "Actual", status: "Active" },
                { member_id: "Plan", name: "Plan", status: "Active" },
              ],
              nextAfterMemberId: null,
              metadataRevision: 11,
            },
          }),
        );
      if (body.program.function === "facts.cell.editability.read")
        return new Response(
          JSON.stringify({
            result: {
              editable: false,
              reasonCode: cellUnavailable
                ? "CELL_UNAVAILABLE"
                : "PLANNING_INTERSECTION_LOCKED",
              message: cellUnavailable
                ? "The selected cell is unavailable."
                : "This cell is locked by the current planning workflow.",
            },
          }),
        );
      if (denyGrid)
        return new Response(
          JSON.stringify({ error: "METADATA_SELECTION_SCOPE_UNAVAILABLE" }),
          { status: 403 },
        );
      return new Response(
        JSON.stringify({
          result: {
            rows: [
              {
                members: {
                  Account: "Revenue",
                  Period: "P1",
                  Scenario: "Actual",
                },
                kind: "numeric",
                amount: "0.00000000",
                changeId: "change-1",
                lastRevision: 9,
              },
            ],
            nextCursor: null,
            snapshotRevision: 9,
            source: "current_projection",
          },
        }),
      );
    }),
  );

  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "app",
        name: "Cube",
        status: "active",
      }}
      catalog={{
        applicationAccess: {
          role: "Administrator",
          workspaceAdministrator: true,
        },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.numeric.batch": {},
          "facts.text.batch": {},
          "facts.cell.editability.read": {},
          "facts.cube.scan": {},
          "facts.cube.resolved.read": {},
          "facts.cube.aggregate.request": {},
          "facts.cube.aggregate.read": {},
          "facts.cube.aggregate.cancel": {},
        },
        revisions: {
          metadata: 11,
          data: 9,
          policy: 1,
          security: 1,
          commit: 9,
        },
      }}
      index={0}
      subject="owner"
      onRequestTransition={(action) => {
        acceptTransition = action;
      }}
    />,
  );
  await waitFor(() => expect(gridLayoutEntry()).toBeEnabled());
  fireEvent.click(gridLayoutEntry());
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "stored" },
  });
  expect(
    screen.getByRole("complementary", {
      name: "Pages, rows, columns and filters",
    }),
  ).toBeVisible();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Apply layout" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /\. 0\.00000000$/ }),
    ).toBeInTheDocument(),
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Account Revenue, Period P1, Scenario Actual. 0.00000000",
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("complementary", {
        name: "Cell details",
      }),
    ).toHaveTextContent("Present numeric zero"),
  );
  expect(
    screen.getByRole("complementary", {
      name: "Cell details",
    }),
  ).not.toHaveTextContent("change-1");
  expect(screen.getByRole("heading", { name: "Cell details" })).toHaveFocus();
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Close cell details" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Cell editability")).not.toHaveTextContent(
    "PLANNING_INTERSECTION_LOCKED",
  );
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Value"), {
    target: { value: "12.50000000" },
  });
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "own" },
  });
  expect(acceptTransition).toBeTypeOf("function");
  expect(screen.getByLabelText("Values to show")).toHaveValue("stored");
  expect(screen.getByLabelText("Value")).toHaveValue("12.50000000");
  fireEvent.click(screen.getByRole("button", { name: "Close cell details" }));
  expect(screen.getByLabelText("Value")).toHaveValue("12.50000000");
  expect(
    screen.getByRole("button", {
      name: "Account Revenue, Period P1, Scenario Actual. 0.00000000",
    }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(acceptTransition).toBeTypeOf("function");
  act(() => acceptTransition?.());
  expect(
    screen.queryByRole("complementary", { name: "Cell details" }),
  ).not.toBeInTheDocument();
  for (const name of ["Grid", "KPI", "Chart", "Generic facts"]) {
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  }
  expect(
    screen.queryByText("Aggregate large cube selections"),
  ).not.toBeInTheDocument();
  expect(
    calls.some((call) =>
      (call.program as { function: string }).function.startsWith(
        "facts.cube.aggregate.",
      ),
    ),
  ).toBe(false);
  expect(screen.getByRole("grid", { name: "Pivot results" })).toBeVisible();
  const scan = calls.find(
    (call) =>
      (call.program as { function: string }).function === "facts.cube.scan",
  ) as {
    workspaceId: string;
    applicationId: string;
    program: { languageVersion: number; function: string; arguments: unknown };
  };
  expect(scan).toMatchObject({
    workspaceId: "ws",
    applicationId: "app",
    program: {
      languageVersion: 2,
      function: "facts.cube.scan",
      arguments: { members: { Scenario: "Actual" }, limit: 100 },
    },
  });
  denyGrid = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "METADATA_SELECTION_SCOPE_UNAVAILABLE",
    ),
  );
  expect(
    screen.queryByRole("button", { name: /\. 0\.00000000$/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("No values loaded")).toBeInTheDocument();
  denyGrid = false;
  cellUnavailable = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  const zeroCell = await screen.findByRole("button", {
    name: "Account Revenue, Period P1, Scenario Actual. 0.00000000",
  });
  fireEvent.click(zeroCell);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The selected cell is unavailable.",
  );
  expect(zeroCell).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Cell details")).not.toBeInTheDocument();
});

it("clears cell context on application change and ignores its late identity read", async () => {
  let resolveCell: ((response: Response) => void) | undefined;
  const functions = {
    "metadata.dimension.list": {},
    "metadata.member.list": {},
    "facts.numeric.batch": {},
    "facts.cube.scan": {},
  };
  const catalog = {
    applicationAccess: { role: "Editor", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions,
    revisions: { metadata: 2, data: 1, policy: 1, security: 1, commit: 1 },
  };
  const app = {
    workspaceId: "ws",
    applicationId: "first",
    name: "First",
    status: "Active",
  };
  const cell = {
    members: { Account: "Revenue", Period: "Jan" },
    kind: "numeric",
    amount: "12.50",
    lastRevision: 1,
  };
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.dimension.list")
        return response({
          rows: ["Account", "Period"].map((id) => ({
            dimension_id: id,
            name: id,
            model_role: id,
            status: "Active",
          })),
          nextAfterDimensionId: null,
          metadataRevision: 2,
        });
      if (body.program.function === "metadata.member.list")
        return response({
          rows: [],
          nextAfterMemberId: null,
          metadataRevision: 2,
        });
      if (body.program.arguments.includeMissing)
        return new Promise<Response>((resolve) => {
          resolveCell = resolve;
        });
      return response({
        rows: [cell],
        nextCursor: null,
        snapshotRevision: 1,
        source: "raw",
      });
    }),
  );
  const rendered = render(
    <Analyze app={app} catalog={catalog} index={0} subject="editor" />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Apply layout" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  const trigger = await screen.findByRole("button", {
    name: "Account Revenue, Period Jan. 12.50",
  });
  fireEvent.click(trigger);
  expect(
    screen.getByRole("button", { name: "Close cell details" }),
  ).toBeEnabled();
  expect(trigger).toBeDisabled();
  expect(resolveCell).toBeTypeOf("function");
  rendered.rerender(
    <Analyze
      app={{ ...app, applicationId: "second", name: "Second" }}
      catalog={catalog}
      index={1}
      subject="editor"
    />,
  );
  await act(async () =>
    resolveCell?.(
      response({
        rows: [{ ...cell, numericChangeId: "first-app-change" }],
        snapshotRevision: 1,
      }),
    ),
  );
  expect(
    screen.queryByRole("complementary", { name: "Cell details" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByDisplayValue("first-app-change"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /\. 12\.50$/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Refresh data" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Refresh data", hidden: true }),
  ).toBeDisabled();
});

it("reviews the reread value with its identity and preserves an exact proposal across conflict recovery", async () => {
  const readyPrograms: Record<string, any>[] = [];
  const useActualMutation = exactCellMutation.useExactCellMutation;
  const mutationProbe = vi
    .spyOn(exactCellMutation, "useExactCellMutation")
    .mockImplementation((...args) => {
      if (args[3]) readyPrograms.push(structuredClone(args[3]));
      return useActualMutation(...args);
    });
  onTestFinished(() => mutationProbe.mockRestore());
  const calls: any[] = [];
  let currentAmount = "120.00000001";
  let currentIdentity = "current-1";
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ path: String(input), ...body });
      if (String(input) === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "exact-cell-preview",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 2 },
          }),
        );
      if (String(input) === "/api/operation-admission")
        return operationAdmissionResponse();
      if (String(input) === "/api/submit")
        return new Response(
          JSON.stringify({ jobId: "c".repeat(32), status: "ready" }),
        );
      if (body.program.function === "metadata.dimension.list")
        return response({
          rows: ["Account", "Period"].map((id) => ({
            dimension_id: id,
            name: id,
            model_role: id,
            status: "Active",
          })),
          metadataRevision: 2,
          nextAfterDimensionId: null,
        });
      if (body.program.function === "metadata.member.list")
        return response({
          rows: [],
          metadataRevision: 2,
          nextAfterMemberId: null,
        });
      if (body.program.function === "facts.cell.editability.read")
        return response({
          editable: true,
          reasonCode: "RAW_INPUT_EDITABLE",
          message: "Current raw input is editable.",
        });
      return response({
        rows: [
          {
            members: { Account: "Revenue", Period: "Jan" },
            kind: "numeric",
            amount: body.program.arguments.includeMissing
              ? currentAmount
              : "100.00000000",
            numericChangeId: currentIdentity,
          },
        ],
        snapshotRevision: 2,
        nextCursor: null,
        source: "raw",
      });
    }),
  );
  render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "edit",
        name: "Edit",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Editor", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.numeric.batch": {},
          "facts.cell.editability.read": {},
          "facts.cube.scan": {},
        },
        revisions: { metadata: 2, data: 2, policy: 1, security: 1, commit: 2 },
      }}
      index={0}
      subject="editor"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Account Revenue, Period Jan. 100.00000000",
    }),
  );
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  expect(screen.getByLabelText("Current cell details")).toHaveTextContent(
    "120.00000001",
  );
  expect(screen.getByLabelText("Value")).toHaveValue("120.00000001");
  fireEvent.change(screen.getByLabelText("Operation"), {
    target: { value: "add" },
  });
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Value"), {
    target: { value: "5.00000001" },
  });
  currentAmount = "130.00000001";
  currentIdentity = "current-2";
  readyPrograms.length = 0;
  fireEvent.click(screen.getByText("More cell actions"));
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reload cell",
      }),
    );
  });
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  expect(screen.getByLabelText("Value")).toHaveValue("5.00000001");
  expect(screen.getByLabelText("Operation")).toHaveValue("add");
  expect(screen.getByLabelText("Current cell details")).toHaveTextContent(
    "130.00000001",
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Preview change" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview change" }));
  await waitFor(() => {
    const previews = calls.filter((call) => call.path === "/api/preview");
    expect(previews).toHaveLength(1);
    expect(previews[0].program).toEqual(
      buildWritebackProgram(
        "numeric",
        "add",
        { Account: "Revenue", Period: "Jan" },
        "5.00000001",
        "current-2",
      ),
    );
  });
  expect(readyPrograms.length).toBeGreaterThan(0);
  expect(readyPrograms).toEqual(
    readyPrograms.map(() =>
      buildWritebackProgram(
        "numeric",
        "add",
        { Account: "Revenue", Period: "Jan" },
        "5.00000001",
        "current-2",
      ),
    ),
  );
  const reviewed = screen.getByRole("button", { name: "Save changes" });
  await waitFor(() => expect(reviewed).toBeEnabled());

  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText(/Changes submitted/)).toBeInTheDocument();
  const submitted = calls.find((call) => call.path === "/api/submit");
  expect(submitted.program).toEqual(
    buildWritebackProgram(
      "numeric",
      "add",
      { Account: "Revenue", Period: "Jan" },
      "5.00000001",
      "current-2",
    ),
  );
  expect(screen.getByLabelText("Value")).toBeDisabled();
});

const savedViewApp = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "active",
};
function savedViewCatalog(security = 1, canRead = true, issuer = "issuer") {
  return {
    applicationAccess: {
      issuer,
      role: "Administrator" as const,
      workspaceAdministrator: true,
    },
    enabledCapabilities: [],
    functions: {
      "metadata.dimension.list": {},
      "metadata.member.list": {},
      ...(canRead ? { "grid.definition.list": {} } : {}),
      "grid.definition.save": {},
    },
    revisions: { metadata: 11, data: 9, policy: 1, security, commit: 9 },
  };
}
function savedView(id: string) {
  return {
    gridId: id,
    stateToken: "c".repeat(64),
    name: `View ${id}`,
    creator: { issuer: "issuer", subjectId: "another-client" },
    definition: viewDefinition({ id, name: `View ${id}` }),
    metadataRevision: 11,
    canonicalDigest: `digest-${id}`,
  };
}
function savedViewResponse(
  grids: ReturnType<typeof savedView>[],
  nextAfterGridId: string | null = null,
) {
  return new Response(
    JSON.stringify({
      result: {
        grids,
        nextAfterGridId,
        collectionToken: "b".repeat(64),
      },
    }),
  );
}
function savedViewDimensions() {
  return new Response(
    JSON.stringify({
      result: {
        rows: [
          {
            dimension_id: "Account",
            name: "Account",
            model_role: "Account",
            status: "Active",
          },
          {
            dimension_id: "Period",
            name: "Period",
            model_role: "Period",
            status: "Active",
          },
        ],
        nextAfterDimensionId: null,
        metadataRevision: 11,
      },
    }),
  );
}

function canonicalReshapeFixture(
  kind: "raw" | "calculated" | "combined" = "combined",
  withPovSets = false,
  authorizationModel: "legacy" | "group_assignments" = "legacy",
  withReceiptRead = false,
) {
  const base = viewDefinition({
    id: "complete-view",
    rows: ["Company", "Region", "Product", "Channel", "Measure", "Currency"],
    columns: ["Year", "Month"],
    pov: { Scenario: "Plan", Version: "Current" },
    kind,
    resultKey: kind === "raw" ? null : "forecast.result",
  });
  const definition = {
    ...base,
    selection: {
      ...base.selection,
      dimensions: base.selection.dimensions.map((axis, index) => ({
        ...axis,
        exclude:
          index === 1
            ? { kind: "member" as const, memberId: "Region-excluded" }
            : null,
        ...(withPovSets && ["Scenario", "Version"].includes(axis.dimensionId)
          ? {
              include: {
                kind: "members" as const,
                memberIds:
                  axis.dimensionId === "Scenario"
                    ? ["Plan", "Actual"]
                    : ["Current", "Prior"],
              },
              exclude: {
                kind: "member" as const,
                memberId: axis.dimensionId === "Scenario" ? "Actual" : "Prior",
              },
            }
          : {}),
      })),
    },
    layout: { ...base.layout, pages: ["Scenario"], filters: ["Version"] },
    suppression: { missing: true, zero: true },
    pageSize: 37,
  };
  const calls: Array<{ function: string; arguments: any }> = [];
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  const deletionResponse = (body: any) =>
    new Response(
      JSON.stringify({
        languageVersion: 2,
        function: "grid.definition.delete",
        result: {
          operationId: body.idempotencyKey,
          gridId: body.program.arguments.gridId,
          status: "Deleted",
        },
      }),
    );
  const grid = {
    ...savedView(definition.viewId),
    name: definition.name,
    definition,
  };
  const control: {
    save?: (body: any) => Promise<Response>;
    remove?: (body: any, signal?: AbortSignal) => Promise<Response>;
    list?: () => Response | Promise<Response>;
    read?: (body: any) => Promise<Response> | Response;
    receipt?: (body: any) => Promise<Response> | Response;
    rows?: any[];
  } = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse();
      const body = JSON.parse(String(init?.body));
      const program = body.program;
      calls.push(program);
      if (program.function === "metadata.dimension.list")
        return response({
          rows: definition.selection.dimensions.map(({ dimensionId }) => ({
            dimension_id: dimensionId,
            name: dimensionId,
            model_role: "Custom",
            status: "Active",
          })),
          metadataRevision: 11,
          nextAfterDimensionId: null,
        });
      if (program.function === "metadata.member.list")
        return response({
          rows: [
            {
              member_id: `${program.arguments.dimension}-member`,
              name: "Member",
              status: "Active",
            },
          ],
          metadataRevision: 11,
          nextAfterMemberId: null,
        });
      if (program.function === "grid.definition.list")
        return control.list
          ? control.list()
          : response({
              grids: [grid],
              nextAfterGridId: null,
              collectionToken: "b".repeat(64),
            });
      if (program.function === "grid.definition.save")
        return control.save ? control.save(body) : response(grid);
      if (program.function === "grid.definition.delete")
        return control.remove
          ? control.remove(body, init.signal)
          : deletionResponse(body);
      if (
        program.function === "application.operation.receipt.read" &&
        control.receipt
      )
        return control.receipt(body);
      if (program.function === "facts.cube.resolved.read")
        return control.read
          ? control.read(body)
          : response({
              format: "openepm-cube-view-read-v1",
              dataSource:
                program.arguments.view?.dataSource || definition.dataSource,
              readPolicy: program.arguments.readPolicy,
              complete: true,
              rows: control.rows || [],
              snapshot: { commitRevision: 9 },
              presentation: {
                pageSize: 37,
                rowCount: control.rows?.length || 0,
              },
            });
      if (program.function === "facts.cell.editability.read")
        return response({
          editable: false,
          reasonCode: "CALCULATED_RESULT_READ_ONLY",
          message: "Calculated values are read only.",
        });
      throw new Error(`Unexpected ${program.function}`);
    }),
  );
  const catalog = {
    ...savedViewCatalog(),
    applicationAccess: {
      ...savedViewCatalog().applicationAccess,
      authorizationModel,
    },
    functions: {
      ...savedViewCatalog().functions,
      "facts.cube.resolved.read": {
        canonicalViewRead: "openepm-cube-view-read-v1",
      },
      "grid.definition.delete": {},
      ...(withReceiptRead ? { "application.operation.receipt.read": {} } : {}),
      "facts.cell.editability.read": {},
    },
  };
  const view = render(
    <Analyze app={savedViewApp} catalog={catalog} index={0} subject="owner" />,
  );
  return {
    definition,
    grid,
    calls,
    control,
    response,
    deletionResponse,
    view,
    catalog,
  };
}

it("retains an uncertain view deletion through remount and checks its original outcome", async () => {
  const f = canonicalReshapeFixture("raw");
  const effects: any[] = [];
  f.control.remove = async (body) => {
    effects.push(structuredClone(body));
    if (effects.length === 1) throw new TypeError("Response lost after delete");
    return new Response(
      JSON.stringify({
        languageVersion: 2,
        function: "grid.definition.delete",
        result: {
          operationId: body.idempotencyKey,
          gridId: f.grid.gridId,
          status: "Deleted",
        },
      }),
    );
  };
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Delete view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  await waitFor(() => expect(effects).toHaveLength(1));
  f.view.unmount();
  f.control.list = () =>
    f.response({
      grids: [],
      nextAfterGridId: null,
      collectionToken: "d".repeat(64),
    });
  render(
    <Analyze
      app={savedViewApp}
      catalog={f.catalog}
      index={0}
      subject="owner"
    />,
  );
  const recovery = await screen.findByRole("region", {
    name: "Unconfirmed view deletion",
  });
  fireEvent.click(
    within(recovery).getByRole("button", { name: "Check deletion outcome" }),
  );
  await waitFor(() => expect(effects).toHaveLength(2));
  expect(effects[1]).toEqual(effects[0]);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(([path]) => path === "/api/operation-admission"),
  ).toHaveLength(1);
  await screen.findByText(`Original deletion of ${f.grid.name} completed.`);
  expect(
    screen.queryByRole("region", { name: "Unconfirmed view deletion" }),
  ).not.toBeInTheDocument();
});

it.each(["legacy", "group_assignments"] as const)(
  "does not accept a different deletion reply under %s access",
  async (authorization) => {
    const f = canonicalReshapeFixture(
      "raw",
      false,
      authorization,
      authorization === "group_assignments",
    );
    let packet: any;
    f.control.remove = async (body) => {
      packet = body;
      return new Response(
        JSON.stringify({
          languageVersion: 2,
          function: "grid.definition.delete",
          result: {
            operationId: body.idempotencyKey,
            gridId: "different-view",
            status: "Deleted",
          },
        }),
      );
    };
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Delete view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
    await screen.findByText(
      "The reply did not confirm the original view deletion.",
    );
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Deletion not confirmed" }),
      ).toHaveFocus(),
    );
    expect(
      screen.queryByText(/^Original deletion of /),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete view" })).toBeDisabled();
    f.control.remove = async (body) => {
      expect(body).toEqual(packet);
      return f.deletionResponse(body);
    };
    fireEvent.click(
      screen.getByRole("button", { name: "Check deletion outcome" }),
    );
    await screen.findByText(`Original deletion of ${f.grid.name} completed.`);
  },
);

it("checks the exact deletion receipt and preserves a recreated view with the same ID", async () => {
  const f = canonicalReshapeFixture("raw", false, "legacy", true);
  let packet: any;
  let deletionCalls = 0;
  f.control.remove = async (body) => {
    packet = body;
    deletionCalls++;
    throw new TypeError("Lost reply");
  };
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Delete view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  await screen.findByText("The original view deletion is still unconfirmed.");
  f.view.unmount();
  const recreated = {
    ...f.grid,
    stateToken: "d".repeat(64),
    name: "Recreated view",
    definition: { ...f.definition, name: "Recreated view" },
  };
  f.control.list = () =>
    f.response({
      grids: [recreated],
      nextAfterGridId: null,
      collectionToken: "e".repeat(64),
    });
  const receipt = {
    operationId: packet.idempotencyKey,
    actorId: "owner",
    committedRevision: 10,
    committedAt: "2026-12-01T19:00:00Z",
    outcome: { status: "Deleted" },
    commandDigest: await canonicalProgramDigest({
      scope: ["ws", "app"],
      identity: ["issuer", "owner"],
      program: packet.program,
    }),
  };
  f.control.receipt = (body) => {
    expect(body.program.arguments).toEqual({
      operationId: packet.idempotencyKey,
    });
    return f.response({ ...receipt, commandDigest: "f".repeat(64) });
  };
  render(
    <Analyze
      app={savedViewApp}
      catalog={f.catalog}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await screen.findByRole("heading", { name: "Recreated view" });
  fireEvent.click(
    screen.getByRole("button", { name: "Check deletion outcome" }),
  );
  await screen.findByText(
    "The receipt could not confirm the original view deletion.",
  );
  expect(screen.queryByText(/^Original deletion of /)).not.toBeInTheDocument();
  f.control.receipt = () => f.response(receipt);
  fireEvent.click(
    screen.getByRole("button", { name: "Check deletion outcome" }),
  );
  await screen.findByText(`Original deletion of ${f.grid.name} completed.`);
  expect(screen.getByRole("heading", { name: "Recreated view" })).toBeVisible();
  expect(screen.getByLabelText("Display name")).toHaveValue("Recreated view");
  expect(deletionCalls).toBe(1);
  expect(
    screen.queryByRole("region", { name: "Unconfirmed view deletion" }),
  ).not.toBeInTheDocument();
});

it("releases a definitively stale delete and explains how to choose the current target", async () => {
  const f = canonicalReshapeFixture("raw");
  f.control.remove = async () =>
    new Response(JSON.stringify({ code: "SAVED_GRID_STATE_CONFLICT" }), {
      status: 409,
    });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Delete view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  await screen.findByText(
    "This saved view changed. Refresh the list before deleting it.",
  );
  expect(
    screen.queryByRole("region", { name: "Unconfirmed view deletion" }),
  ).not.toBeInTheDocument();
  expect(
    unsavedWorkSnapshot().filter((item) => item.retainedOperation),
  ).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Delete view" })).toBeEnabled();
});

async function navigationReturnFixture() {
  const fixture = canonicalReshapeFixture("raw");
  fixture.view.unmount();
  fixture.grid.canonicalDigest = "d".repeat(64);
  const context = vi.fn();
  const tree = (
    visible = true,
    overrides: Partial<Parameters<typeof Analyze>[0]> = {},
    identity = "owner",
  ) => (
    <ViewMemoryProvider identity={identity}>
      {visible && (
        <Analyze
          app={savedViewApp}
          catalog={fixture.catalog}
          index={0}
          subject="owner"
          onViewContextChange={context}
          {...overrides}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree());
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find a saved view" }),
    { target: { value: "complete" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() =>
    expect(context).toHaveBeenLastCalledWith(
      expect.objectContaining({
        viewId: fixture.grid.gridId,
        viewDigest: fixture.grid.canonicalDigest,
      }),
    ),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Loaded grid read")).toBeVisible(),
  );
  const reads = () =>
    fixture.calls.filter(
      (call) => call.function === "facts.cube.resolved.read",
    );
  return { ...fixture, view, tree, context, reads };
}

it("shows saved POV exclusions without changing the canonical request", async () => {
  const f = canonicalReshapeFixture("raw", true);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() =>
    expect(
      f.calls.filter((c) => c.function === "facts.cube.resolved.read"),
    ).toHaveLength(1),
  );
  expect(
    f.calls.find((c) => c.function === "facts.cube.resolved.read")!.arguments
      .view.selection,
  ).toEqual(f.definition.selection);
  expect(
    screen.getByRole("button", {
      name: "Scenario Plan, Actual · excluding Actual, point of view",
    }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", {
      name: "Version Current, Prior · excluding Prior, point of view",
    }),
  ).toBeVisible();
});

it("resumes an unchanged saved view with a fresh exact read and retains its library search", async () => {
  const f = await navigationReturnFixture();
  const before = f.reads().length;
  f.view.rerender(f.tree(false));
  f.view.rerender(f.tree());
  await waitFor(() =>
    expect(screen.getByLabelText("Loaded grid read")).toBeVisible(),
  );
  expect(f.reads()).toHaveLength(before + 1);
  expect(f.reads().at(-1)?.arguments).toEqual(f.reads()[0].arguments);
  fireEvent.click(screen.getByRole("button", { name: "Views" }));
  expect(
    screen.getByRole("searchbox", { name: "Find a saved view" }),
  ).toHaveValue("complete");
  expect(screen.getByRole("radio")).toBeChecked();
});

it.each([
  "removed",
  "changed",
  "read failure",
  "policy",
  "identity",
  "application",
  "draft",
  "new view",
  "explicit target",
])("does not silently resume a saved view after %s", async (reason) => {
  const f = await navigationReturnFixture();
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  if (reason === "draft") {
    fireEvent.click(screen.getByText("Name and save view", { exact: true }));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Unsaved new name" },
    });
  }
  if (reason === "new view") {
    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
  }
  f.view.rerender(f.tree(false));
  const before = f.reads().length;
  if (reason === "removed")
    f.control.list = () =>
      response({
        grids: [],
        nextAfterGridId: null,
        collectionToken: "b".repeat(64),
      });
  if (reason === "changed") f.grid.canonicalDigest = "e".repeat(64);
  if (reason === "read failure")
    f.control.list = () =>
      new Response(
        JSON.stringify({ code: "READ_FAILED", message: "Read unavailable" }),
        { status: 500 },
      );
  const overrides =
    reason === "policy"
      ? {
          catalog: {
            ...f.catalog,
            revisions: { ...f.catalog.revisions, policy: 2 },
          },
        }
      : reason === "application"
        ? { app: { ...savedViewApp, applicationId: "other-app" } }
        : reason === "explicit target"
          ? { targetViewId: "explicit-other-view" }
          : {};
  f.view.rerender(
    f.tree(true, overrides, reason === "identity" ? "other-person" : "owner"),
  );
  if (reason === "read failure") await screen.findByText("Read unavailable");
  else
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh list" }),
      ).toBeEnabled(),
    );
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
  expect(f.reads()).toHaveLength(before);
  if (["policy", "identity", "application"].includes(reason))
    expect(
      screen.getByRole("searchbox", { name: "Find a saved view" }),
    ).toHaveValue("");
});

it("waits for current catalogue access and lets New view supersede a pending return", async () => {
  const f = await navigationReturnFixture();
  f.view.rerender(f.tree(false));
  let release: ((response: Response) => void) | undefined;
  f.control.list = () =>
    new Promise<Response>((done) => {
      release = done;
    });
  const before = f.reads().length;
  f.view.rerender(f.tree());
  await waitFor(() => expect(release).toBeDefined());
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
  expect(f.reads()).toHaveLength(before);
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  await act(async () =>
    release!(
      new Response(
        JSON.stringify({
          result: {
            grids: [f.grid],
            nextAfterGridId: null,
            collectionToken: "b".repeat(64),
          },
        }),
      ),
    ),
  );
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Data views" })).toBeVisible();
  expect(f.reads()).toHaveLength(before);
});

it("opens a group-assigned raw view with its supported stored read", async () => {
  const fixture = canonicalReshapeFixture("raw", false, "group_assignments");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() =>
    expect(
      fixture.calls.filter(
        ({ function: name }) => name === "facts.cube.resolved.read",
      ),
    ).toHaveLength(1),
  );
  const read = fixture.calls.find(
    ({ function: name }) => name === "facts.cube.resolved.read",
  );
  expect(read?.arguments.readPolicy).toEqual({ semantics: "stored" });
  expect(
    screen.queryByLabelText("Grid value semantics"),
  ).not.toBeInTheDocument();
});

it("reads a changed value policy automatically and batches policy changes while editing the layout", async () => {
  const fixture = canonicalReshapeFixture("raw");
  const reads = () =>
    fixture.calls.filter(
      ({ function: fn }) => fn === "facts.cube.resolved.read",
    );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() => expect(reads()).toHaveLength(1));
  expect(screen.getByLabelText("Values to show")).toHaveValue("own");
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "stored" },
  });
  await waitFor(() => expect(reads()).toHaveLength(2));
  expect(reads()[1].arguments.readPolicy).toEqual({ semantics: "stored" });
  expect(reads()[1].arguments.view).toEqual(fixture.definition);
  fireEvent.click(gridLayoutEntry());
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "own" },
  });
  expect(reads()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() => expect(reads()).toHaveLength(3));
  expect(reads()[2].arguments.readPolicy).toEqual({ semantics: "own" });
});

it.each(["RESOURCE_LIMIT", "API_UNAVAILABLE"])(
  "recovers a bounded saved view by its error code %s without replacing its definition",
  async (code) => {
    const f = canonicalReshapeFixture("raw", true);
    const original = structuredClone(f.definition);
    f.control.read = () =>
      Response.json({ code, message: "Resource limit" }, { status: 409 });
    const reads = () =>
      f.calls.filter((call) => call.function === "facts.cube.resolved.read");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    await screen.findByRole("alert");
    expect(reads()).toHaveLength(1);
    if (code !== "RESOURCE_LIMIT") {
      expect(
        screen.getByRole("heading", { name: "Values unavailable" }),
      ).toBeVisible();
      expect(
        screen.queryByRole("button", { name: "Adjust selection" }),
      ).toBeNull();
      return;
    }
    expect(
      screen.getByRole("heading", { name: "Choose a smaller selection" }),
    ).toBeVisible();
    const adjust = screen.getByRole("button", { name: "Adjust selection" });
    fireEvent.click(adjust);
    const heading = screen.getByRole("heading", {
      name: "Pages, rows, columns and filters",
    });
    expect(heading).toHaveFocus();
    // Re-entering an already open layout must focus it without another read.
    act(() => adjust.focus());
    fireEvent.click(adjust);
    expect(heading).toHaveFocus();
    expect(reads()).toHaveLength(1);
    expect(f.grid.definition).toEqual(original);
    fireEvent.click(
      screen.getByRole("button", { name: /^Scenario .*point of view$/ }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Choose one Scenario member",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Member Scenario-member" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Apply selection" }),
    );
    expect(reads()).toHaveLength(1);
    f.control.read = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await screen.findByLabelText("Current empty result");
    expect(reads()).toHaveLength(2);
    expect(reads()[1].arguments).toEqual({
      ...reads()[0].arguments,
      view: {
        ...original,
        selection: {
          ...original.selection,
          dimensions: original.selection.dimensions.map((axis) =>
            axis.dimensionId === "Scenario"
              ? {
                  ...axis,
                  include: { kind: "member", memberId: "Scenario-member" },
                  exclude: null,
                }
              : axis,
          ),
        },
      },
    });
    expect(f.grid.definition).toEqual(original);
    expect(
      f.calls.filter((call) => call.function === "grid.definition.save"),
    ).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: "Adjust selection" }),
    ).toBeNull();
  },
);

it("loads once on Open, Apply layout and a committed point-of-view choice", async () => {
  const fixture = canonicalReshapeFixture();
  const reads = () =>
    fixture.calls.filter(
      ({ function: fn }) => fn === "facts.cube.resolved.read",
    );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() => expect(reads()).toHaveLength(1));
  fireEvent.click(gridLayoutEntry());
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Region" },
  });
  expect(reads()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() => expect(reads()).toHaveLength(2));
  expect(reads()[1].arguments.view.layout.rows[0]).toBe("Region");

  fireEvent.click(
    screen.getByRole("button", { name: /^Scenario .*point of view$/ }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Choose one Scenario member",
  });
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Member Scenario-member" }),
  );

  fireEvent.click(
    within(dialog).getByRole("button", { name: "Apply selection" }),
  );
  await waitFor(() => expect(reads()).toHaveLength(3));
  expect(
    reads()[2].arguments.view.selection.dimensions.find(
      (dimension: any) => dimension.dimensionId === "Scenario",
    )?.include,
  ).toEqual({ kind: "member", memberId: "Scenario-member" });
});

it("waits for effective bindings, reads a selected binding automatically and ignores a departed binding lookup", async () => {
  const reads: any[] = [];
  let finishBindings!: (response: Response) => void;
  let bindingSignal: AbortSignal | undefined;
  const response = (result: unknown) => Response.json({ result });
  const bindings = ["regional", "corporate"].map((bindingId) => ({
    bindingId,
    stateToken: "a".repeat(64),
    stages: [],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.dimension.list")
        return savedViewDimensions();
      if (program.function === "metadata.member.list")
        return response({
          rows: [{ member_id: "member", name: "Member", status: "Active" }],
          metadataRevision: 11,
          nextAfterMemberId: null,
        });
      if (program.function === "facts.cube.resolved.binding.list") {
        bindingSignal = init?.signal as AbortSignal;
        return new Promise<Response>((resolve) => {
          finishBindings = resolve;
        });
      }
      expect(program.function).toBe("facts.cube.resolved.read");
      reads.push(program);
      return response({
        rows: [],
        snapshot: { commitRevision: 20 },
        stages: [],
        presentation: {
          pageSize: 100,
          rowCount: 0,
          suppression: { missing: false, zero: false },
        },
      });
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...savedViewCatalog(),
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.cube.resolved.read": {},
          "facts.cube.resolved.binding.list": {},
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() => expect(reads).toHaveLength(1));
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "effective" },
  });
  await waitFor(() => expect(finishBindings).toBeTypeOf("function"));
  expect(screen.getByLabelText("Effective binding")).toBeDisabled();
  expect(reads).toHaveLength(1);
  await act(async () =>
    finishBindings(response({ bindings, nextAfterBindingId: null })),
  );
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads[1].arguments.source).toMatchObject({
    semantics: "effective",
    bindingId: "regional",
    bindingStateToken: "a".repeat(64),
  });
  fireEvent.change(screen.getByLabelText("Effective binding"), {
    target: { value: `corporate:${"a".repeat(64)}` },
  });
  await waitFor(() => expect(reads).toHaveLength(3));
  expect(reads[2].arguments.source.bindingId).toBe("corporate");
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "own" },
  });
  await waitFor(() => expect(reads).toHaveLength(4));
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "effective" },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Effective binding")).toBeDisabled(),
  );
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "own" },
  });
  await waitFor(() => expect(reads).toHaveLength(5));
  expect(bindingSignal?.aborted).toBe(true);
  await act(async () =>
    finishBindings(response({ bindings, nextAfterBindingId: null })),
  );
  expect(reads).toHaveLength(5);
  expect(reads[4].arguments.source.semantics).toBe("own");
  expect(screen.getByLabelText("Loaded grid read")).toHaveTextContent(
    "Own input",
  );
});

it("keeps the newer automatically opened view after an earlier read rejects", async () => {
  const fixture = canonicalReshapeFixture();
  const otherDefinition = {
    ...structuredClone(fixture.definition),
    viewId: "other-view",
    name: "Other view",
  };
  const other = {
    ...fixture.grid,
    gridId: "other-view",
    name: "Other view",
    canonicalDigest: "digest-other-view",
    definition: otherDefinition,
  };
  fixture.control.list = () =>
    fixture.response({
      grids: [fixture.grid, other],
      nextAfterGridId: null,
      collectionToken: "b".repeat(64),
    });
  let rejectEarlier!: (response: Response) => void;
  fixture.control.read = (body) =>
    body.program.arguments.view.viewId === fixture.grid.gridId
      ? new Promise<Response>((resolve) => {
          rejectEarlier = resolve;
        })
      : fixture.response({
          format: "openepm-cube-view-read-v1",
          dataSource: otherDefinition.dataSource,
          readPolicy: body.program.arguments.readPolicy,
          complete: true,
          rows: [],
          snapshot: { commitRevision: 9 },
          presentation: { pageSize: 37, rowCount: 0 },
        });
  const reads = () =>
    fixture.calls.filter(
      ({ function: fn }) => fn === "facts.cube.resolved.read",
    );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await waitFor(() => expect(screen.getByText("2 saved views")).toBeVisible());
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() => expect(reads()).toHaveLength(1));
  showViewLibrary();
  fireEvent.click(
    screen.getByRole("radio", {
      name: `Select view ${other.name} (${other.gridId})`,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() => expect(reads()).toHaveLength(2));
  await waitFor(() =>
    expect(screen.getByLabelText("Loaded grid read")).toBeVisible(),
  );
  await act(async () =>
    rejectEarlier(
      new Response(
        JSON.stringify({
          code: "ACCESS_DENIED",
          message: "Earlier scope denied",
        }),
        { status: 403 },
      ),
    ),
  );
  expect(screen.getByLabelText("Loaded grid read")).toBeVisible();
  expect(screen.queryByText("Earlier scope denied")).not.toBeInTheDocument();
  showViewLibrary();
  expect(screen.getByRole("radio", { checked: true })).toHaveAttribute(
    "value",
    other.gridId,
  );
});

it.each(["raw", "calculated", "combined"] as const)(
  "reshapes an opened %s canonical view without resetting its other meaning",
  async (kind) => {
    const fixture = canonicalReshapeFixture(kind);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    fireEvent.click(gridLayoutEntry());
    fireEvent.click(screen.getByText("Swap first row axis"));
    expect(screen.getByRole("combobox", { name: "Rows" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Region" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await waitFor(() =>
      expect(
        fixture.calls.some(
          ({ function: fn }) => fn === "facts.cube.resolved.read",
        ),
      ).toBe(true),
    );
    const actual = fixture.calls.find(
      ({ function: fn }) => fn === "facts.cube.resolved.read",
    )!;
    expect(actual.arguments.view).toEqual({
      ...fixture.definition,
      layout: {
        ...fixture.definition.layout,
        rows: [
          "Region",
          "Company",
          "Product",
          "Channel",
          "Measure",
          "Currency",
        ],
      },
    });
    expect(actual.arguments.readPolicy).toEqual({
      semantics: kind === "raw" ? "own" : "stored",
    });
    expect(unsavedWorkSnapshot()).toHaveLength(1);
  },
);

it("describes canonical layout and explicit read links without a conflicting scalar summary", async () => {
  const fixture = canonicalReshapeFixture("combined", true);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  fireEvent.click(gridLayoutEntry());
  expect(screen.queryByLabelText("Current grid layout")).toBeNull();
  const drawer = screen.getByRole("complementary", {
    name: "Pages, rows, columns and filters",
  });
  expect(
    within(drawer).getByRole("group", { name: "Pages" }),
  ).toHaveTextContent("Scenario");
  expect(
    within(drawer).getByRole("group", { name: "Filters" }),
  ).toHaveTextContent("Version");
  expect(drawer.querySelector(".layout-drawer-summary")).toBeNull();
  expect(drawer).not.toHaveTextContent("No fixed members");
  fireEvent.click(screen.getByTitle("Value settings"));
  fireEvent.click(screen.getByText("About these values"));
  const semantics = screen.getByText("About these values").closest("details")!;
  expect(semantics).toBeVisible();
  expect(semantics).toHaveTextContent(
    "View links restore their stated read option or refuse the read",
  );
  expect(semantics).toHaveTextContent(
    "Effective bindings are session-only; saved views and links do not restore them",
  );
  await waitFor(() =>
    expect(
      fixture.calls.find(
        ({ function: fn }) => fn === "facts.cube.resolved.read",
      )?.arguments.view,
    ).toEqual(fixture.definition),
  );
});

it.each(["rename", "copy"] as const)(
  "reads the exact current saved view after %s without a refresh click",
  async (mode) => {
    const fixture = canonicalReshapeFixture("raw");
    const onViewContextChange = vi.fn();
    const onSavedView = vi.fn(() => false);
    fixture.view.rerender(
      <Analyze
        app={savedViewApp}
        catalog={fixture.catalog}
        index={0}
        subject="owner"
        onViewContextChange={onViewContextChange}
        onSavedView={onSavedView}
      />,
    );
    let saved: typeof fixture.grid | null = null;
    fixture.control.save = async (body) => {
      const definition = body.program.arguments.definition;
      saved = {
        ...fixture.grid,
        gridId: definition.viewId,
        name: definition.name,
        definition,
        stateToken: "e".repeat(64),
        canonicalDigest: "f".repeat(64),
      };
      return fixture.response(saved);
    };
    fixture.control.list = () =>
      fixture.response({
        grids: saved
          ? saved.gridId === fixture.grid.gridId
            ? [saved]
            : [fixture.grid, saved]
          : [fixture.grid],
        nextAfterGridId: null,
        collectionToken: "b".repeat(64),
      });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    await waitFor(() =>
      expect(
        fixture.calls.filter((c) => c.function === "facts.cube.resolved.read"),
      ).toHaveLength(1),
    );
    showViewLibrary();
    if (mode === "copy")
      fireEvent.click(screen.getByRole("button", { name: "Save as" }));
    else fireEvent.click(screen.getByText("Name and save view"));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Reviewed exact view" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save view" }));
    await screen.findByText("Saved Reviewed exact view.");
    await waitFor(() =>
      expect(
        fixture.calls.filter((c) => c.function === "facts.cube.resolved.read"),
      ).toHaveLength(2),
    );
    expect(
      fixture.calls
        .filter((c) => c.function === "facts.cube.resolved.read")
        .at(-1)?.arguments.view,
    ).toEqual(saved!.definition);
    await waitFor(() =>
      expect(onViewContextChange).toHaveBeenLastCalledWith({
        viewId: saved!.gridId,
        viewDigest: "f".repeat(64),
        analyticalRead: { semantics: "own" },
      }),
    );
    expect(onSavedView).toHaveBeenCalledExactlyOnceWith({
      viewId: saved!.gridId,
      analyticalRead: { semantics: "own" },
    });
    expect(unsavedWorkSnapshot()).toHaveLength(0);
    expect(
      fixture.calls.filter((c) => c.function === "grid.definition.save"),
    ).toHaveLength(1);
  },
);

it.each(["newer-edit", "changed-authority", "newer-server-version"] as const)(
  "does not adopt or read an earlier save after %s during directory refresh",
  async (change) => {
    const fixture = canonicalReshapeFixture("raw");
    let saved: typeof fixture.grid | null = null;
    let finishList: ((response: Response) => void) | undefined;
    fixture.control.save = async (body) => {
      const definition = body.program.arguments.definition;
      saved = {
        ...fixture.grid,
        name: definition.name,
        definition,
        stateToken: "e".repeat(64),
        canonicalDigest: "f".repeat(64),
      };
      return fixture.response(saved);
    };
    fixture.control.list = () =>
      saved && !finishList
        ? new Promise<Response>((resolve) => {
            finishList = resolve;
          })
        : fixture.response({
            grids: [saved || fixture.grid],
            nextAfterGridId: null,
            collectionToken: "b".repeat(64),
          });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    await waitFor(() =>
      expect(
        fixture.calls.filter((c) => c.function === "facts.cube.resolved.read"),
      ).toHaveLength(1),
    );
    showViewLibrary();
    fireEvent.click(screen.getByText("Name and save view"));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Reviewed exact view" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save view" }));
    await waitFor(() => expect(finishList).toBeDefined());
    if (change === "newer-edit") {
      fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Intervening edit" },
      });
      fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Reviewed exact view" },
      });
    } else if (change === "changed-authority")
      fixture.view.rerender(
        <Analyze
          app={savedViewApp}
          catalog={{
            ...fixture.catalog,
            revisions: { ...fixture.catalog.revisions, security: 2 },
          }}
          index={0}
          subject="owner"
        />,
      );
    const current =
      change === "newer-server-version"
        ? {
            ...saved!,
            stateToken: "9".repeat(64),
            canonicalDigest: "8".repeat(64),
          }
        : saved!;
    await act(async () =>
      finishList!(
        fixture.response({
          grids: [current],
          nextAfterGridId: null,
          collectionToken: "b".repeat(64),
        }),
      ),
    );
    expect(
      fixture.calls.filter((c) => c.function === "facts.cube.resolved.read"),
    ).toHaveLength(1);
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    if (change === "newer-edit")
      expect(
        screen.getByText(/Your newer view edits are still unsaved/),
      ).toBeVisible();
    if (change === "newer-server-version")
      expect(screen.getByText(/but it changed again/)).toBeVisible();
  },
);

it("does not clear a newer view draft when an earlier save acknowledgement arrives", async () => {
  const fixture = canonicalReshapeFixture();
  let finish!: (response: Response) => void;
  fixture.control.save = () =>
    new Promise<Response>((resolve) => {
      finish = resolve;
    });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  showViewLibrary();
  fireEvent.click(screen.getByText("Name and save view"));
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Original reviewed view" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Newer unsaved view" },
  });
  await act(async () =>
    finish(
      fixture.response({ ...fixture.grid, name: "Original reviewed view" }),
    ),
  );
  expect(screen.getByLabelText("Display name")).toHaveValue(
    "Newer unsaved view",
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});

it("starts a separate new view draft without carrying the opened view selection", async () => {
  const fixture = canonicalReshapeFixture();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  expect(
    (screen.getByTestId("saved-view-id") as HTMLInputElement).value,
  ).toMatch(/^view-[0-9a-f-]{36}$/);
  expect(screen.getByTestId("saved-view-id")).not.toHaveValue(
    fixture.grid.gridId,
  );
  expect(screen.getByLabelText("Display name")).toHaveValue("");
  expect(screen.getByLabelText("Rows")).toHaveValue("");
  expect(screen.getByLabelText("Columns")).toHaveValue("");
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
});

it("copies the complete opened view into a new identity without a replace token", async () => {
  const fixture = canonicalReshapeFixture();
  let copied: typeof fixture.grid | null = null;
  fixture.control.list = () =>
    fixture.response({
      grids: copied ? [fixture.grid, copied] : [fixture.grid],
      nextAfterGridId: null,
      collectionToken: "b".repeat(64),
    });
  fixture.control.save = async (body) => {
    const definition = body.program.arguments.definition;
    copied = {
      ...fixture.grid,
      gridId: body.program.arguments.gridId,
      name: definition.name,
      definition,
      stateToken: "e".repeat(64),
      canonicalDigest: "f".repeat(64),
    };
    return fixture.response(copied);
  };
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Save as" }));
  const newId = (screen.getByTestId("saved-view-id") as HTMLInputElement).value;
  expect(newId).toMatch(/^view-[0-9a-f-]{36}$/);
  expect(newId).not.toBe(fixture.grid.gridId);
  expect(screen.getByLabelText("Display name")).toHaveValue(
    `${fixture.grid.name} copy`,
  );
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() =>
    expect(
      fixture.calls.some(
        ({ function: fn, arguments: args }) =>
          fn === "grid.definition.save" && args.gridId === newId,
      ),
    ).toBe(true),
  );
  const saved = fixture.calls.find(
    ({ function: fn, arguments: args }) =>
      fn === "grid.definition.save" && args.gridId === newId,
  )!.arguments;
  expect(saved.expectedStateToken).toBeUndefined();
  expect(saved.definition).toEqual({
    ...fixture.definition,
    viewId: newId,
    name: `${fixture.grid.name} copy`,
  });
  expect(screen.queryByRole("region", { name: "Saved views" })).toBeNull();
  await waitFor(() =>
    expect(screen.getByText(`Saved ${fixture.grid.name} copy.`)).toBeVisible(),
  );
  showViewLibrary();
  await waitFor(() =>
    expect(screen.getByRole("radio", { checked: true })).toHaveAttribute(
      "value",
      newId,
    ),
  );
  await waitFor(() =>
    expect(
      screen.getByText(`Saved ${fixture.grid.name} copy.`),
    ).toBeInTheDocument(),
  );
  expect(screen.getByTestId("saved-view-id")).toHaveValue(newId);
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Reviewed copy" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() =>
    expect(
      fixture.calls.filter(({ function: fn }) => fn === "grid.definition.save"),
    ).toHaveLength(2),
  );
  expect(
    fixture.calls.filter(({ function: fn }) => fn === "grid.definition.save")[1]
      .arguments.expectedStateToken,
  ).toBe("e".repeat(64));
});

it("replays the admitted saved-view operation after a lost acknowledgement", async () => {
  const fixture = canonicalReshapeFixture();
  const submissions: any[] = [];
  fixture.control.save = async (body) => {
    submissions.push(body);
    if (submissions.length === 1) throw new TypeError("Connection interrupted");
    return fixture.response({
      ...fixture.grid,
      name: body.program.arguments.definition.name,
      definition: body.program.arguments.definition,
      stateToken: "e".repeat(64),
      canonicalDigest: "f".repeat(64),
    });
  };
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  showViewLibrary();
  fireEvent.click(screen.getByText("Name and save view"));
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Reviewed view" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() => expect(submissions).toHaveLength(1));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Check original view save" }),
    ).toBeEnabled(),
  );
  expect(screen.getByRole("button", { name: "Save view" })).toBeDisabled();
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unconfirmed saved view",
    ),
  ).toBe(true);
  fixture.view.unmount();
  render(
    <Analyze
      app={savedViewApp}
      catalog={fixture.catalog}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Check original view save" }),
    ).toBeEnabled(),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Check original view save" }),
  );
  await waitFor(() => expect(submissions).toHaveLength(2));
  expect(submissions[1].idempotencyKey).toBe(submissions[0].idempotencyKey);
  expect(submissions[1].program).toEqual(submissions[0].program);
  await waitFor(() =>
    expect(
      screen.getByText("Saved Reviewed view. Reopen it to continue editing."),
    ).toBeVisible(),
  );
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unconfirmed saved view",
    ),
  ).toBe(false);
});

it("keeps canonical selection and source when swapping first axes across layout roles", async () => {
  const fixture = canonicalReshapeFixture();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  fireEvent.click(gridLayoutEntry());
  fireEvent.click(screen.getByText("Swap first row axis"));
  expect(screen.getByRole("combobox", { name: "Rows" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Month" },
  });
  fireEvent.click(screen.getByText("Swap first column axis"));
  expect(screen.getByRole("combobox", { name: "Columns" })).toBeVisible();
  fireEvent.change(screen.getByLabelText("Columns"), {
    target: { value: "Scenario" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(
      fixture.calls.some(
        ({ function: fn }) => fn === "facts.cube.resolved.read",
      ),
    ).toBe(true),
  );
  expect(
    fixture.calls.find(({ function: fn }) => fn === "facts.cube.resolved.read")!
      .arguments.view,
  ).toEqual({
    ...fixture.definition,
    layout: {
      rows: ["Month", "Region", "Product", "Channel", "Measure", "Currency"],
      columns: ["Scenario", "Company"],
      pages: ["Year"],
      filters: ["Version"],
    },
  });
});

it("moves and reorders every canonical layout role without changing selection or emptying a required axis", async () => {
  const fixture = canonicalReshapeFixture();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  fireEvent.click(gridLayoutEntry());
  fireEvent.change(screen.getByLabelText("Company axis location"), {
    target: { value: "filters" },
  });
  fireEvent.change(screen.getByLabelText("Version axis location"), {
    target: { value: "columns" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Move Month earlier in Columns" }),
  );
  expect(screen.getByLabelText("Month axis location")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Scenario axis location"), {
    target: { value: "rows" },
  });
  fireEvent.change(screen.getByLabelText("Company axis location"), {
    target: { value: "pages" },
  });
  fireEvent.change(screen.getByLabelText("Year axis location"), {
    target: { value: "rows" },
  });
  fireEvent.change(screen.getByLabelText("Version axis location"), {
    target: { value: "rows" },
  });
  expect(
    within(screen.getByLabelText("Month axis location")).getByRole("option", {
      name: "Rows",
    }),
  ).toBeDisabled();
  // The transition itself also refuses an invalid event; the UI is not the only guard.
  fireEvent.change(screen.getByLabelText("Month axis location"), {
    target: { value: "rows" },
  });
  expect(screen.getByLabelText("Month axis location")).toHaveValue("columns");
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(
      fixture.calls.some(
        ({ function: fn }) => fn === "facts.cube.resolved.read",
      ),
    ).toBe(true),
  );
  expect(
    fixture.calls.find(({ function: fn }) => fn === "facts.cube.resolved.read")!
      .arguments.view,
  ).toEqual({
    ...fixture.definition,
    layout: {
      rows: [
        "Region",
        "Product",
        "Channel",
        "Measure",
        "Currency",
        "Scenario",
        "Year",
        "Version",
      ],
      columns: ["Month"],
      pages: ["Company"],
      filters: [],
    },
  });
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});

it("suggests primary axes for an opened canonical view without regenerating its selection or layer", async () => {
  const fixture = canonicalReshapeFixture("calculated");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  fireEvent.click(gridLayoutEntry());
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(
      fixture.calls.some(
        ({ function: fn }) => fn === "facts.cube.resolved.read",
      ),
    ).toBe(true),
  );
  expect(
    fixture.calls.find(({ function: fn }) => fn === "facts.cube.resolved.read")!
      .arguments.view,
  ).toEqual({
    ...fixture.definition,
    layout: {
      ...fixture.definition.layout,
      rows: ["Company", "Year", "Product", "Channel", "Measure", "Currency"],
      columns: ["Region", "Month"],
    },
  });
});

it.each(["same-values-again", "changed-authority", "newer-layout"] as const)(
  "fences an earlier save acknowledgement after %s",
  async (change) => {
    const fixture = canonicalReshapeFixture();
    let finish!: (response: Response) => void;
    fixture.control.save = () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    showViewLibrary();
    fireEvent.click(screen.getByText("Name and save view"));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Reviewed view" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save view" }));
    await waitFor(() => expect(finish).toBeDefined());
    if (change === "changed-authority")
      fixture.view.rerender(
        <Analyze
          app={savedViewApp}
          catalog={{
            ...fixture.catalog,
            revisions: { ...fixture.catalog.revisions, security: 2 },
          }}
          index={0}
          subject="owner"
        />,
      );
    else if (change === "newer-layout")
      fireEvent.change(screen.getByLabelText("Rows"), {
        target: { value: "Region" },
      });
    else {
      fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Intervening edit" },
      });
      fireEvent.change(screen.getByLabelText("Display name"), {
        target: { value: "Reviewed view" },
      });
    }
    await act(async () =>
      finish(fixture.response({ ...fixture.grid, name: "Reviewed view" })),
    );
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    if (change === "changed-authority")
      expect(
        screen.queryByText(/^Saved Reviewed view/),
      ).not.toBeInTheDocument();
    else
      expect(
        screen.getByText(/Your newer view edits are still unsaved/),
      ).toBeVisible();
  },
);

it.each(["save", "delete"] as const)(
  "reconciles an earlier %s after authority refresh before settling a newer save",
  async (operation) => {
    const fixture = canonicalReshapeFixture();
    const pending: Array<(response: Response) => void> = [];
    const packets: any[] = [];
    fixture.control.save = (body) =>
      new Promise<Response>((resolve) => {
        packets.push(body);
        pending.push(resolve);
      });
    fixture.control.remove = (body, signal) =>
      new Promise<Response>((resolve, reject) => {
        packets.push(body);
        pending.push(resolve);
        signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    showViewLibrary();
    fireEvent.click(screen.getByText("Name and save view"));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Earlier authority" },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: operation === "save" ? "Save view" : "Delete view",
      }),
    );
    await waitFor(() => expect(pending).toHaveLength(1));
    fixture.view.rerender(
      <Analyze
        app={savedViewApp}
        catalog={{
          ...fixture.catalog,
          revisions: { ...fixture.catalog.revisions, security: 2 },
        }}
        index={0}
        subject="owner"
      />,
    );
    const save = screen.getByRole("button", { name: "Save view" });
    if (operation === "save") {
      expect(save).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Check original view save" }),
      ).toBeInTheDocument();
      await act(async () =>
        pending[0](
          fixture.response({ ...fixture.grid, name: "Earlier authority" }),
        ),
      );
      await waitFor(() => expect(save).toBeEnabled());
    } else {
      expect(save).toBeDisabled();
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Check deletion outcome" }),
        ).toBeEnabled(),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Check deletion outcome" }),
      );
      await waitFor(() => expect(pending).toHaveLength(2));
      expect(packets[1]).toEqual(packets[0]);
      await act(async () => pending[1](fixture.deletionResponse(packets[1])));
      await waitFor(() => expect(save).toBeEnabled());
    }
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Current authority" },
    });
    fireEvent.click(save);
    const saveIndex = operation === "delete" ? 2 : 1;
    await waitFor(() => expect(pending).toHaveLength(saveIndex + 1));
    if (operation === "delete")
      await act(async () => pending[0](fixture.deletionResponse(packets[0])));
    expect(save).toBeDisabled();
    expect(
      screen.queryByText(/^Saved Earlier authority/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/^Original deletion of /),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-view-id")).toHaveValue(
      fixture.definition.viewId,
    );
    expect(screen.getByLabelText("Display name")).toHaveValue(
      "Current authority",
    );
    expect(
      unsavedWorkSnapshot().some(
        (item) => item.label === "Unconfirmed saved view",
      ),
    ).toBe(true);
    await act(async () =>
      pending[saveIndex](
        fixture.response({ ...fixture.grid, name: "Current authority" }),
      ),
    );
    await waitFor(() => expect(save).toBeEnabled());
    expect(screen.getByText("Saved Current authority.")).toBeVisible();
    expect(unsavedWorkSnapshot()).toHaveLength(0);
  },
);

it.each(["filtered", "refused"] as const)(
  "clears an opened saved view and its catalogue entry when the current list is %s",
  async (outcome) => {
    const fixture = canonicalReshapeFixture();
    const open = screen.getByRole("button", { name: "Open view" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    expect(screen.getByLabelText("Configured grid source")).toHaveTextContent(
      "Raw and calculated",
    );
    fixture.control.list = () =>
      outcome === "filtered"
        ? fixture.response({
            grids: [],
            nextAfterGridId: null,
            collectionToken: "c".repeat(64),
          })
        : new Response(
            JSON.stringify({
              code: "SAVED_GRID_SCOPE_UNAVAILABLE",
              message:
                "The complete saved-view selection is unavailable under your current dimensional access.",
            }),
            { status: 403 },
          );
    showViewLibrary();
    fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
    await waitFor(() => expect(open).toBeDisabled());
    await waitFor(() =>
      expect(screen.getByLabelText("Configured grid source")).toHaveTextContent(
        /^Source layer: Raw\.$/,
      ),
    );
    expect(
      screen.queryByRole("radio", {
        name: `Select view ${fixture.grid.name} (${fixture.grid.gridId})`,
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/^Opened /)).not.toBeInTheDocument();
  },
);

it("keeps a newer local view draft after deletion of its original saved definition completes", async () => {
  const fixture = canonicalReshapeFixture();
  let finish!: (response: Response) => void;
  let packet: any;
  fixture.control.remove = (body) =>
    new Promise<Response>((resolve) => {
      packet = body;
      finish = resolve;
    });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  showViewLibrary();
  fireEvent.click(screen.getByText("Name and save view"));
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Newer local definition" },
  });
  await act(async () => finish(fixture.deletionResponse(packet)));
  expect(screen.getByLabelText("Display name")).toHaveValue(
    "Newer local definition",
  );
  expect(screen.getByLabelText("Configured grid source")).toHaveTextContent(
    "Raw and calculated",
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});

it("retains the reshaped canonical draft when inspecting a cell and returning to it", async () => {
  const fixture = canonicalReshapeFixture("calculated");
  fixture.control.rows = [
    {
      members: Object.fromEntries(
        fixture.definition.selection.dimensions.map((axis) => [
          axis.dimensionId,
          axis.include.kind === "member"
            ? axis.include.memberId
            : axis.include.memberIds[0],
        ]),
      ),
      values: {
        calculated: [
          {
            present: true,
            value: "125.00000000",
            unit: "amount",
            origin: "materialized",
            currentness: "current",
            resultStateToken: "a".repeat(64),
          },
        ],
      },
    },
  ];
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  showViewLibrary();
  fireEvent.click(screen.getByText("Name and save view"));
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Region" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  const cell = await screen.findByRole("button", { name: /125\.00000000/ });
  fireEvent.click(cell);
  const close = await screen.findByRole("button", {
    name: "Close cell details",
  });
  await waitFor(() => expect(close).toBeEnabled());
  fireEvent.click(close);
  expect(cell).toHaveFocus();
  expect(screen.getByTestId("saved-view-id")).toHaveValue(
    fixture.definition.viewId,
  );
  expect(screen.getByLabelText("Display name")).toHaveValue(
    fixture.definition.name,
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() =>
    expect(
      fixture.calls.some(({ function: fn }) => fn === "grid.definition.save"),
    ).toBe(true),
  );
  expect(
    fixture.calls.find(({ function: fn }) => fn === "grid.definition.save")!
      .arguments.definition,
  ).toEqual({
    ...fixture.definition,
    layout: {
      ...fixture.definition.layout,
      rows: ["Region", "Company", "Product", "Channel", "Measure", "Currency"],
    },
  });
});

it("automatically discovers all shared saved views in a visible region without a refresh ritual", async () => {
  const requests: Record<string, unknown>[] = [];
  let completeFirst!: (response: Response) => void;
  const firstPage = new Promise<Response>((resolve) => {
    completeFirst = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.dimension.list")
        return savedViewDimensions();
      expect(body.program.function).toBe("grid.definition.list");
      requests.push(body);
      return body.program.arguments.afterGridId
        ? savedViewResponse([savedView("four"), savedView("five")])
        : firstPage;
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={savedViewCatalog()}
      index={0}
      subject="owner"
    />,
  );
  expect(screen.getByRole("region", { name: "Saved views" }).tagName).toBe(
    "SECTION",
  );
  expect(
    screen.getByRole("searchbox", { name: "Find a saved view" }),
  ).toBeVisible();
  expect(
    screen.queryByText("0 saved views", { exact: true }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open view" })).toBeDisabled();
  await act(async () => {
    completeFirst(
      savedViewResponse(
        [savedView("one"), savedView("two"), savedView("three")],
        "three",
      ),
    );
  });
  await waitFor(() => expect(screen.getByText("5 saved views")).toBeVisible());
  expect(screen.getByRole("radio", { name: /View five/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled();
  expect(requests).toEqual([
    {
      workspaceId: "ws",
      applicationId: "app",
      program: {
        languageVersion: 2,
        function: "grid.definition.list",
        arguments: { limit: 100 },
      },
    },
    {
      workspaceId: "ws",
      applicationId: "app",
      program: {
        languageVersion: 2,
        function: "grid.definition.list",
        arguments: {
          limit: 100,
          afterGridId: "three",
          expectedCollectionToken: "b".repeat(64),
        },
      },
    },
  ]);
  expect(screen.getByLabelText("Rows")).toHaveValue(""); // Discovery never replaces an editor layout.
});

it.each(["application", "authority", "issuer", "security"] as const)(
  "rejects late saved-view replies after the %s context changes",
  async (change) => {
    const pending: Array<{
      resolve: (response: Response) => void;
      signal: AbortSignal;
      applicationId: string;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.dimension.list")
          return savedViewDimensions();
        return new Promise<Response>((resolve) =>
          pending.push({
            resolve,
            signal: init?.signal as AbortSignal,
            applicationId: body.applicationId,
          }),
        );
      }),
    );
    const { rerender, unmount } = render(
      <Analyze
        app={savedViewApp}
        catalog={savedViewCatalog()}
        index={0}
        subject="owner"
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(1));
    rerender(
      <Analyze
        app={
          change === "application"
            ? { ...savedViewApp, applicationId: "other" }
            : savedViewApp
        }
        catalog={savedViewCatalog(
          change === "security" ? 2 : 1,
          true,
          change === "issuer" ? "another-issuer" : "issuer",
        )}
        index={0}
        subject={change === "authority" ? "second-owner" : "owner"}
      />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[0].signal.aborted).toBe(true);
    await act(async () => {
      pending[0].resolve(savedViewResponse([savedView("stale-private-view")]));
    });
    expect(
      screen.queryByRole("radio", { name: /stale-private-view/ }),
    ).not.toBeInTheDocument();
    await act(async () => {
      pending[1].resolve(savedViewResponse([savedView("current-view")]));
    });
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: /current-view/ }),
      ).toBeInTheDocument(),
    );
    expect(pending[1].applicationId).toBe(
      change === "application" ? "other" : "app",
    );
    unmount();
    expect(pending[1].signal.aborted).toBe(true);
  },
);

it("clears loaded view names immediately on permission revocation and loads when authorized discovery arrives", async () => {
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.dimension.list")
        return savedViewDimensions();
      reads += 1;
      return savedViewResponse([savedView("authorized")]);
    }),
  );
  const { rerender } = render(
    <Analyze app={savedViewApp} catalog={null} index={0} subject="owner" />,
  );
  await waitFor(() => expect(screen.getByLabelText("Rows")).toHaveValue(""));
  expect(reads).toBe(0);
  rerender(
    <Analyze
      app={savedViewApp}
      catalog={savedViewCatalog()}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("radio", { name: /View authorized/ }),
    ).toBeInTheDocument(),
  );
  expect(reads).toBe(1);
  rerender(
    <Analyze
      app={savedViewApp}
      catalog={savedViewCatalog(2, false)}
      index={0}
      subject="owner"
    />,
  );
  expect(
    screen.queryByRole("radio", { name: /View authorized/ }),
  ).not.toBeInTheDocument();
  expect(reads).toBe(1);
});

it("distinguishes a saved-view read failure from a verified empty catalog and retries explicitly", async () => {
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.dimension.list")
        return savedViewDimensions();
      reads += 1;
      return reads === 1
        ? new Response(JSON.stringify({ code: "READ_UNAVAILABLE" }), {
            status: 503,
          })
        : savedViewResponse([]);
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={savedViewCatalog()}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("READ_UNAVAILABLE"),
  );
  expect(
    screen.queryByText("0 saved views", { exact: true }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("0 saved views")).not.toBeInTheDocument();
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await waitFor(() =>
    expect(
      screen.getByText("0 saved views", { exact: true }),
    ).toBeInTheDocument(),
  );
  expect(screen.getByText("0 saved views")).toBeVisible();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(reads).toBe(2);
});

it("refreshes view discovery without losing a draft and guards opening another view", async () => {
  let reads = 0;
  const transition = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.dimension.list")
        return savedViewDimensions();
      reads += 1;
      return savedViewResponse([savedView("shared")]);
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={savedViewCatalog()}
      index={0}
      subject="owner"
      onRequestTransition={transition}
    />,
  );
  await waitFor(() => expect(screen.getByText("1 saved view")).toBeVisible());
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  const draftId = (screen.getByTestId("saved-view-id") as HTMLInputElement)
    .value;
  expect(draftId).toMatch(/^view-[0-9a-f-]{36}$/);
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Unsaved draft" },
  });
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Period" },
  });
  fireEvent.change(screen.getByLabelText("Columns"), {
    target: { value: "Account" },
  });
  showViewLibrary();
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  expect(screen.getByTestId("saved-view-id")).toHaveValue(draftId);
  expect(screen.getByLabelText("Display name")).toHaveValue("Unsaved draft");
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  expect(transition).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Rows")).toHaveValue("Period");
  expect(screen.getByTestId("saved-view-id")).toHaveValue(draftId);
  act(() => transition.mock.calls[0][0]());
  expect(screen.getByLabelText("Rows")).toHaveValue("Account");
  expect(screen.getByTestId("saved-view-id")).toHaveValue("shared");
});

it("shows every configured saved axis and labels the own read actually executed", async () => {
  const rowIds = [
    "Company",
    "Region",
    "Product",
    "Channel",
    "Measure",
    "Currency",
  ];
  const columnIds = ["Year", "Month"];
  const fixedIds = [
    "Scenario",
    "View",
    "Value",
    "DataType",
    "Team",
    "Site",
    "Skill",
  ];
  const definition = viewDefinition({
    id: "many-axes",
    rows: rowIds,
    columns: columnIds,
    pov: Object.fromEntries(fixedIds.map((id) => [id, `${id}-member`])),
  });
  definition.layout.pages = [fixedIds[0]];
  definition.layout.filters = fixedIds.slice(1);
  const calls: Array<{ function: string; arguments: Record<string, unknown> }> =
    [];
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      const program = body.program;
      calls.push(program);
      if (program.function === "metadata.dimension.list")
        return response({
          rows: [...rowIds, ...columnIds, ...fixedIds].map((id) => ({
            dimension_id: id,
            name: id,
            model_role: "Custom",
            status: "Active",
          })),
          metadataRevision: 11,
          nextAfterDimensionId: null,
        });
      if (program.function === "grid.definition.list")
        return response({
          grids: [
            { ...savedView("many-axes"), name: definition.name, definition },
          ],
          nextAfterGridId: null,
          collectionToken: "b".repeat(64),
        });
      if (program.function === "metadata.member.list")
        return response({
          rows: [
            {
              member_id: `${program.arguments.dimension}-member`,
              name: `${program.arguments.dimension}-member`,
              status: "Active",
            },
          ],
          metadataRevision: 11,
          nextAfterMemberId: null,
        });
      if (program.function === "facts.cube.resolved.binding.list")
        return response({ bindings: [], nextAfterBindingId: null });
      if (program.function === "facts.cube.resolved.read")
        return response({
          rows: [
            {
              members: Object.fromEntries(
                [...rowIds, ...columnIds, ...fixedIds].map((id) => [
                  id,
                  `${id}-member`,
                ]),
              ),
              present: true,
              value: "25.00",
              resultUnit: "amount",
              origin: "input",
              currentness: "current",
              resultStateToken: null,
              lineage: [],
            },
          ],
          snapshot: { commitRevision: 20 },
          stages: [
            { stage: "input", sourceDigest: "source", currentness: "current" },
          ],
          presentation: {
            pageSize: 100,
            suppression: { missing: false, zero: false },
            rowCount: 1,
          },
        });
      throw new Error(`Unexpected ${program.function}`);
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...savedViewCatalog(),
        functions: {
          ...savedViewCatalog().functions,
          "facts.cube.resolved.read": {},
          "facts.cube.resolved.binding.list": {},
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  fireEvent.click(gridLayoutEntry());
  for (const [role, ids] of [
    ["Rows", rowIds],
    ["Columns", columnIds],
    ["Pages", ["Scenario"]],
    ["Filters", fixedIds.slice(1)],
  ] as const) {
    const area = screen.getByRole("group", { name: role });
    expect(area.querySelectorAll(".layout-axis-item")).toHaveLength(ids.length);
    for (const id of ids) expect(area).toHaveTextContent(id);
  }
  fireEvent.click(screen.getByRole("button", { name: "Close layout" }));
  const secondary = screen.getByLabelText("Opened grid layout");
  for (const id of [...rowIds, ...columnIds, ...fixedIds])
    expect(secondary).toHaveTextContent(id);
  expect(screen.getByLabelText("Values to show")).toHaveValue("own");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /\. 25\.00$/ }),
    ).toBeInTheDocument(),
  );
  expect(screen.getByLabelText("Loaded grid read")).toHaveTextContent(
    "Own input at each member · input · current",
  );
  expect(screen.getByLabelText("Loaded grid read")).not.toHaveTextContent(
    "effective",
  );
  expect(screen.queryByLabelText("Configured read policy")).toBeNull();
  const read = calls.find(
    (call) => call.function === "facts.cube.resolved.read",
  );
  expect(read?.arguments).toMatchObject({
    source: { semantics: "own" },
    selection: definition.selection,
    dynamicFallback: false,
  });
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "effective" },
  });
  expect(screen.getByRole("button", { name: "Refresh data" })).toBeDisabled();
  expect(screen.getByLabelText("Grid read unavailable")).toHaveTextContent(
    "cannot replace that source layer",
  );
  expect(
    screen.queryByRole("button", { name: /\. 25\.00$/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
  expect(
    calls.filter((call) => call.function === "facts.cube.resolved.read"),
  ).toHaveLength(1);
});

it("ignores a delayed grid result after its read policy changes", async () => {
  let resolveRead!: (response: Response) => void;
  let readSignal: AbortSignal | undefined;
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.dimension.list")
        return savedViewDimensions();
      if (program.function === "metadata.member.list")
        return response({
          rows: [{ member_id: "member", name: "Member", status: "Active" }],
          metadataRevision: 11,
          nextAfterMemberId: null,
        });
      if (program.function === "facts.cube.resolved.read") {
        readSignal = init?.signal as AbortSignal;
        return new Promise<Response>((resolve) => {
          resolveRead = resolve;
        });
      }
      throw new Error(`Unexpected ${program.function}`);
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...savedViewCatalog(),
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.cube.resolved.read": {},
          "facts.cube.scan": {},
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() => expect(resolveRead).toBeTypeOf("function"));
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "stored" },
  });
  expect(readSignal?.aborted).toBe(true);
  await act(async () =>
    resolveRead(
      response({
        rows: [
          {
            members: { Account: "member", Period: "member" },
            present: true,
            value: "stale-private-value",
            resultUnit: "text",
            origin: "input",
            currentness: "current",
            resultStateToken: null,
            lineage: [],
          },
        ],
        snapshot: { commitRevision: 20 },
        stages: [],
        presentation: {
          pageSize: 100,
          suppression: { missing: false, zero: false },
          rowCount: 1,
        },
      }),
    ),
  );
  expect(screen.queryByText("stale-private-value")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
  expect(screen.getByText("No values loaded")).toBeInTheDocument();
  expect(screen.getByLabelText("Configured read policy")).toHaveTextContent(
    "Stored raw values",
  );
});

it("reports a failed effective read without substituting own or raw values", async () => {
  const reads: Array<Record<string, unknown>> = [];
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.dimension.list")
        return savedViewDimensions();
      if (program.function === "metadata.member.list")
        return response({
          rows: [{ member_id: "member", name: "Member", status: "Active" }],
          metadataRevision: 11,
          nextAfterMemberId: null,
        });
      if (program.function === "facts.cube.resolved.binding.list")
        return response({
          bindings: [
            {
              bindingId: "governed-result",
              stateToken: "b".repeat(64),
              stages: [],
            },
          ],
          nextAfterBindingId: null,
        });
      reads.push(program);
      return new Response(JSON.stringify({ code: "CALCULATION_REQUIRED" }), {
        status: 409,
      });
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...savedViewCatalog(),
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.cube.resolved.read": {},
          "facts.cube.resolved.binding.list": {},
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  fireEvent.change(screen.getByLabelText("Values to show"), {
    target: { value: "effective" },
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Apply layout" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("CALCULATION_REQUIRED"),
  );
  expect(reads).toHaveLength(1);
  expect(reads[0]).toMatchObject({
    function: "facts.cube.resolved.read",
    arguments: {
      source: {
        semantics: "effective",
        bindingId: "governed-result",
        bindingStateToken: "b".repeat(64),
      },
      dynamicFallback: false,
    },
  });
  expect(screen.getByText("No values loaded")).toBeInTheDocument();
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
});

it("reads the complete canonical combined selection and keeps its two values separate", async () => {
  const definition = viewDefinition({
    id: "combined-view",
    kind: "combined",
    resultKey: "forecast.result",
  });
  definition.selection.dimensions[0].include = {
    kind: "members",
    memberIds: ["Revenue", "Cost"],
  };
  const calls: Array<{ function: string; arguments: Record<string, unknown> }> =
    [];
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const { program } = JSON.parse(String(init?.body));
      calls.push(program);
      if (program.function === "metadata.dimension.list")
        return savedViewDimensions();
      if (program.function === "grid.definition.list")
        return response({
          grids: [
            {
              ...savedView("combined-view"),
              name: definition.name,
              definition,
            },
          ],
          nextAfterGridId: null,
          collectionToken: "b".repeat(64),
        });
      if (program.function === "metadata.member.list")
        return response({
          rows: [],
          nextAfterMemberId: null,
          metadataRevision: 11,
        });
      if (program.function === "facts.cell.editability.read")
        return response({
          editable: false,
          reasonCode: "CALCULATED_RESULT_READ_ONLY",
          message: "Separate result layers are read-only.",
        });
      if (program.function !== "facts.cube.resolved.read")
        throw new Error(`Unexpected ${program.function}`);
      return response({
        format: "openepm-cube-view-read-v1",
        dataSource: definition.dataSource,
        readPolicy: { semantics: "stored" },
        complete: true,
        snapshot: { commitRevision: 23 },
        presentation: { pageSize: 100, rowCount: 1 },
        rows: [
          {
            members: { Account: "Revenue", Period: "Period-member" },
            values: {
              raw: [
                {
                  present: true,
                  value: "100.00000000",
                  unit: "amount",
                  origin: "input",
                  currentness: "current",
                  resultStateToken: null,
                },
              ],
              calculated: [
                {
                  present: true,
                  value: "105.00000000",
                  unit: "amount",
                  origin: "materialized",
                  currentness: "current",
                  resultStateToken: "a".repeat(64),
                },
              ],
            },
          },
        ],
        calculation: {
          resultKey: "forecast.result",
          resultStateToken: "a".repeat(64),
          inputRevisionStatus: { matchesAtRead: true },
        },
      });
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...savedViewCatalog(),
        functions: {
          ...savedViewCatalog().functions,
          "facts.cube.resolved.read": {
            canonicalViewRead: "openepm-cube-view-read-v1",
          },
          "facts.cell.editability.read": {},
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: /Raw: 100\.00000000 · Calculated: 105\.00000000$/,
      }),
    ).toBeInTheDocument(),
  );
  expect(screen.getByLabelText("Loaded grid read")).toHaveTextContent(
    "Separate raw and calculated values",
  );
  const actual = calls.find(
    (call) => call.function === "facts.cube.resolved.read",
  );
  expect(actual?.arguments).toEqual({
    format: "openepm-cube-view-read-v1",
    view: definition,
    readPolicy: { semantics: "stored" },
    limits: { maxRows: 500, maxSourceRows: 100_000, timeoutMs: 30_000 },
  });
  expect(
    calls.some(
      (call) =>
        call.function === "facts.calculation.scan" ||
        call.function === "facts.cube.scan",
    ),
  ).toBe(false);
  fireEvent.click(
    screen.getByRole("button", {
      name: /Account Revenue, Period Period-member\. Raw:/,
    }),
  );
  expect(screen.getByLabelText("Separate source values")).toHaveTextContent(
    "Raw100.00000000Calculated105.00000000",
  );
  expect(
    screen.queryByRole("button", { name: "Save changes" }),
  ).not.toBeInTheDocument();
});

it("preserves empty text, missing values and multiple calculation units in canonical results", () => {
  const value = {
    present: true,
    origin: "materialized",
    currentness: "current",
    resultStateToken: "a".repeat(64),
  };
  const cells = cubeViewRowsToCells({
    format: "openepm-cube-view-read-v1",
    dataSource: { kind: "calculated", resultKey: "forecast.result" },
    readPolicy: { semantics: "stored" },
    complete: true,
    snapshot: { commitRevision: 4 },
    presentation: {
      pageSize: 100,
      rowCount: 3,
      memberOrder: { Account: ["text", "missing", "currency"] },
    },
    rows: [
      {
        members: { Account: "text" },
        values: { calculated: [{ ...value, value: "", unit: "text" }] },
      },
      {
        members: { Account: "missing" },
        values: {
          calculated: [{ ...value, present: false, value: null, unit: null }],
        },
      },
      {
        members: { Account: "currency" },
        values: {
          calculated: [
            {
              ...value,
              value: "1.20",
              unit: { type: "Currency", memberId: "CHF" },
            },
            {
              ...value,
              value: "1.30",
              unit: { type: "Currency", memberId: "USD" },
            },
          ],
        },
      },
    ],
  });
  expect(cellPresence(cells[0])).toBe("Present empty text");
  expect(cellPresence(cells[1])).toBe("Missing");
  expect(cellValue(cells[2])).toBe("Calculated: 1.20 CHF / 1.30 USD");
  expect(cellPresence(cells[2])).toBe("Separate source values");
});

it.each(["own", "effective"] as const)(
  "restores or refuses an explicit %s saved-view handoff without fallback",
  async (semantics) => {
    const digest = "d".repeat(64);
    const context = vi.fn();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input, init) => {
        const { program } = JSON.parse(String(init?.body));
        calls.push(program.function);
        if (program.function === "metadata.dimension.list")
          return savedViewDimensions();
        if (program.function === "grid.definition.read")
          return new Response(
            JSON.stringify({
              result: { ...savedView("linked-view"), canonicalDigest: digest },
            }),
          );
        if (program.function === "metadata.member.list")
          return new Response(
            JSON.stringify({
              result: {
                rows: [
                  {
                    member_id: `${program.arguments.dimension}-member`,
                    name: "Member",
                    status: "Active",
                  },
                ],
                metadataRevision: 11,
                nextAfterMemberId: null,
              },
            }),
          );
        if (program.function === "facts.cube.resolved.read")
          return new Response(
            JSON.stringify({
              result: {
                format: "openepm-cube-view-read-v1",
                dataSource: program.arguments.view.dataSource,
                readPolicy: program.arguments.readPolicy,
                complete: true,
                snapshot: { commitRevision: 9 },
                presentation: { pageSize: 100, rowCount: 0 },
                rows: [],
              },
            }),
          );
        throw new Error(`Unexpected ${program.function}`);
      }),
    );
    render(
      <Analyze
        app={savedViewApp}
        catalog={{
          ...savedViewCatalog(),
          functions: {
            "metadata.dimension.list": {},
            "metadata.member.list": {},
            "grid.definition.read": {},
            "facts.cube.resolved.read": {
              canonicalViewRead: "openepm-cube-view-read-v1",
            },
          },
        }}
        index={0}
        subject="owner"
        targetViewId="linked-view"
        targetViewDigest={digest}
        targetAnalyticalRead={
          semantics === "own"
            ? { semantics }
            : {
                semantics,
                bindingId: "bound",
                bindingStateToken: "b".repeat(64),
              }
        }
        onViewContextChange={context}
      />,
    );
    if (semantics === "own") {
      await waitFor(() =>
        expect(context).toHaveBeenLastCalledWith({
          viewId: "linked-view",
          viewDigest: digest,
          analyticalRead: { semantics: "own" },
        }),
      );
      expect(screen.getByLabelText("Values to show")).toHaveValue("own");
      await waitFor(() =>
        expect(screen.getByLabelText("Loaded grid read")).toHaveTextContent(
          "Own input at each member",
        ),
      );
      fireEvent.change(screen.getByLabelText("Rows"), {
        target: { value: "Period" },
      });
      await waitFor(() => expect(context).toHaveBeenLastCalledWith(null));
    } else {
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          "cannot restore an effective binding",
        ),
      );
      expect(context).toHaveBeenLastCalledWith(null);
      expect(
        screen.getByRole("button", { name: "Refresh data", hidden: true }),
      ).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Refresh data" })).toBeNull();
    }
    expect(
      calls.filter((call) => call === "facts.cube.resolved.read"),
    ).toHaveLength(semantics === "own" ? 1 : 0);
  },
);

it("never reports the prior view through a new same-application target callback", async () => {
  let finishSecond!: (response: Response) => void;
  const second = new Promise<Response>((resolve) => {
    finishSecond = resolve;
  });
  const firstContext = vi.fn();
  const secondContext = vi.fn();
  const digest = "d".repeat(64);
  const catalog = {
    ...savedViewCatalog(),
    functions: {
      "metadata.dimension.list": {},
      "metadata.member.list": {},
      "grid.definition.read": {},
      "facts.cube.resolved.read": {
        canonicalViewRead: "openepm-cube-view-read-v1",
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.dimension.list")
        return savedViewDimensions();
      if (program.function === "grid.definition.read") {
        if (program.arguments.gridId === "second-view") return second;
        return new Response(
          JSON.stringify({
            result: { ...savedView("first-view"), canonicalDigest: digest },
          }),
        );
      }
      throw new Error(`Unexpected ${program.function}`);
    }),
  );
  const { rerender } = render(
    <Analyze
      app={savedViewApp}
      catalog={catalog}
      index={0}
      subject="owner"
      targetViewId="first-view"
      targetViewDigest={digest}
      targetAnalyticalRead={{ semantics: "own" }}
      onViewContextChange={firstContext}
    />,
  );
  await waitFor(() =>
    expect(firstContext).toHaveBeenLastCalledWith({
      viewId: "first-view",
      viewDigest: digest,
      analyticalRead: { semantics: "own" },
    }),
  );
  rerender(
    <Analyze
      app={savedViewApp}
      catalog={catalog}
      index={0}
      subject="owner"
      targetViewId="second-view"
      targetViewDigest={digest}
      targetAnalyticalRead={{ semantics: "stored" }}
      onViewContextChange={secondContext}
    />,
  );
  expect(secondContext).toHaveBeenCalled();
  expect(secondContext.mock.calls.every(([context]) => context === null)).toBe(
    true,
  );
  finishSecond(
    new Response(
      JSON.stringify({
        result: { ...savedView("second-view"), canonicalDigest: digest },
      }),
    ),
  );
  await waitFor(() =>
    expect(secondContext).toHaveBeenLastCalledWith({
      viewId: "second-view",
      viewDigest: digest,
      analyticalRead: { semantics: "stored" },
    }),
  );
  expect(
    secondContext.mock.calls.every(
      ([context]) => context === null || context.viewId === "second-view",
    ),
  ).toBe(true);
});

it("preserves a reopened saved-view exclusion when editing only its includes", async () => {
  const original = viewDefinition({ id: "excluded", name: "View excluded" });
  const definition = {
    ...original,
    selection: {
      ...original.selection,
      dimensions: original.selection.dimensions.map((dimension) =>
        dimension.dimensionId === "Account"
          ? {
              ...dimension,
              include: {
                kind: "members" as const,
                memberIds: ["Revenue", "Cost"],
              },
              exclude: { kind: "member" as const, memberId: "Cost" },
            }
          : dimension,
      ),
    },
  };
  const reads: any[] = [];
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.dimension.list")
        return savedViewDimensions();
      if (program.function === "grid.definition.list")
        return response({
          grids: [{ ...savedView("excluded"), definition }],
          nextAfterGridId: null,
          collectionToken: "b".repeat(64),
        });
      if (program.function === "metadata.member.list")
        return response({
          rows: (program.arguments.dimension === "Account"
            ? ["Revenue", "Cost"]
            : ["Period-member"]
          ).map((member_id) => ({
            member_id,
            name: member_id,
            status: "Active",
          })),
          metadataRevision: 11,
          nextAfterMemberId: null,
        });
      if (program.function === "facts.cube.resolved.read") {
        reads.push(program.arguments);
        return response({
          format: "openepm-cube-view-read-v1",
          dataSource: definition.dataSource,
          readPolicy: { semantics: "stored" },
          complete: true,
          snapshot: { commitRevision: 9 },
          presentation: { pageSize: 100, rowCount: 0 },
          rows: [],
        });
      }
      throw new Error(`Unexpected ${program.function}`);
    }),
  );
  render(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...savedViewCatalog(),
        functions: {
          ...savedViewCatalog().functions,
          "facts.cube.resolved.read": {
            canonicalViewRead: "openepm-cube-view-read-v1",
          },
        },
      }}
      index={0}
      subject="owner"
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  fireEvent.click(gridLayoutEntry());
  fireEvent.click(screen.getByRole("button", { name: "Choose row members" }));
  const picker = await screen.findByRole("dialog", {
    name: "Choose row members",
  });
  expect(picker).toHaveTextContent(/Existing exclusion is kept/);
  fireEvent.click(within(picker).getByRole("button", { name: "Remove Cost" }));
  fireEvent.click(
    within(picker).getByRole("button", { name: "Apply selection" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(
    reads[1].view.selection.dimensions.find(
      (dimension: any) => dimension.dimensionId === "Account",
    ),
  ).toMatchObject({
    include: { kind: "members", memberIds: ["Revenue"] },
    exclude: { kind: "member", memberId: "Cost" },
  });
});

it.each(["raw", "calculated", "combined"] as const)(
  "does not discover effective bindings for an opened %s canonical view",
  async (kind) => {
    const fixture = canonicalReshapeFixture(kind);
    fixture.view.rerender(
      <Analyze
        app={savedViewApp}
        catalog={{
          ...fixture.catalog,
          functions: {
            ...fixture.catalog.functions,
            "facts.cube.resolved.binding.list": {},
          },
        }}
        index={0}
        subject="owner"
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    expect(screen.getByLabelText("Values to show")).toHaveValue(
      kind === "raw" ? "own" : "stored",
    );
    fireEvent.change(screen.getByLabelText("Values to show"), {
      target: { value: "effective" },
    });
    await act(async () => {});
    expect(screen.getByLabelText("Values to show")).toHaveValue("effective");
    expect(screen.getByRole("button", { name: "Refresh data" })).toBeDisabled();
    expect(screen.getByLabelText("Grid read unavailable")).toHaveTextContent(
      "This saved source layer cannot be replaced by an effective binding.",
    );
    expect(
      fixture.calls.filter(
        (call) => call.function === "facts.cube.resolved.binding.list",
      ),
    ).toHaveLength(0);
    expect(
      fixture.calls.filter(
        (call) => call.function === "facts.cube.resolved.read",
      ),
    ).toHaveLength(0);
    fireEvent.click(gridLayoutEntry());
    expect(screen.getByLabelText("Ordered view layout")).toHaveTextContent(
      "Company",
    );
  },
);

it("rejects a canonical response without a page size instead of displaying a false empty grid", async () => {
  const fixture = canonicalReshapeFixture("raw");
  fixture.control.read = (body) =>
    fixture.response({
      format: "openepm-cube-view-read-v1",
      dataSource: body.program.arguments.view.dataSource,
      readPolicy: body.program.arguments.readPolicy,
      complete: true,
      rows: [
        {
          members: {},
          values: {
            raw: [{ present: true, value: "125.00000000", unit: "amount" }],
          },
        },
      ],
      snapshot: { commitRevision: 9 },
      presentation: { rowCount: 1 },
    });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  expect(
    await screen.findByText(
      "The returned read does not match the requested view and read policy.",
    ),
  ).toBeVisible();
  expect(screen.queryByLabelText("Loaded grid read")).not.toBeInTheDocument();
});

it.each(["resolved", "canonical"])(
  "keeps authoritative dynamic-list order across sparse axes and pages in a %s read",
  async (mode) => {
    const base = viewDefinition({
      id: "ordered-list",
      name: "View ordered-list",
      rows: ["Account"],
      columns: ["Period"],
    });
    const definition = {
      ...base,
      selection: {
        ...base.selection,
        dimensions: ["Account", "Period"].map((dimensionId) => ({
          dimensionId,
          include: {
            kind: "member_list" as const,
            listId: dimensionId + "-list",
            parameters: {},
          },
          exclude: null,
        })),
      },
    };
    const memberOrder = {
      Account: ["Revenue", "Cost", "Other"],
      Period: ["Jan", "Feb"],
    };
    const coordinates = [
      { Account: "Other", Period: "Jan" },
      { Account: "Cost", Period: "Jan" },
      { Account: "Revenue", Period: "Feb" },
    ];
    let reads = 0;
    const response = (result: unknown) =>
      new Response(JSON.stringify({ result }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        if (program.function === "metadata.dimension.list")
          return savedViewDimensions();
        if (program.function === "grid.definition.list")
          return response({
            grids: [{ ...savedView("ordered-list"), definition }],
            nextAfterGridId: null,
            collectionToken: "b".repeat(64),
          });
        if (program.function === "metadata.member.list")
          return response({
            rows: [
              ...memberOrder[
                program.arguments.dimension as keyof typeof memberOrder
              ],
            ]
              .reverse()
              .map((member_id) => ({
                member_id,
                name: member_id,
                status: "Active",
              })),
            metadataRevision: 11,
            nextAfterMemberId: null,
          });
        if (program.function === "facts.cube.resolved.read") {
          reads++;
          const selection = (program.arguments.view || program.arguments)
            .selection;
          expect(selection).toEqual(definition.selection);
          const values = coordinates.map((members, index) => ({
            members,
            present: true,
            value: `${index + 1}.00000001`,
            resultUnit: "amount",
            origin: "input",
            currentness: "current",
            resultStateToken: null,
            lineage: [],
          }));
          const common = {
            snapshot: { commitRevision: 9 },
            presentation: {
              pageSize: 2,
              rowCount: 3,
              memberOrder,
              suppression: { missing: false, zero: false },
            },
          };
          return mode === "canonical"
            ? response({
                ...common,
                format: "openepm-cube-view-read-v1",
                dataSource: definition.dataSource,
                readPolicy: program.arguments.readPolicy,
                complete: true,
                rows: values.map(({ members, resultUnit, ...value }) => ({
                  members,
                  values: { raw: [{ ...value, unit: resultUnit }] },
                })),
              })
            : response({ ...common, rows: values, stages: [] });
        }
        throw new Error(`Unexpected ${program.function}`);
      }),
    );
    render(
      <Analyze
        app={savedViewApp}
        catalog={{
          ...savedViewCatalog(),
          functions: {
            ...savedViewCatalog().functions,
            "facts.cube.resolved.read":
              mode === "canonical"
                ? { canonicalViewRead: "openepm-cube-view-read-v1" }
                : {},
          },
        }}
        index={0}
        subject="owner"
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    const grid = () =>
      within(screen.getByRole("region", { name: "Grid results" }));
    await waitFor(() =>
      expect(
        grid()
          .getAllByRole("rowheader")
          .map((x) => x.textContent),
      ).toEqual(["Revenue", "Cost"]),
    );
    expect(
      grid()
        .getAllByRole("columnheader")
        .map((x) => x.textContent),
    ).toEqual(["Account", "JanPeriod", "FebPeriod"]);
    expect(
      grid().getByRole("button", {
        name: /Account Revenue, Period Feb.*3.00000001/,
      }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(
      grid()
        .getAllByRole("rowheader")
        .map((x) => x.textContent),
    ).toEqual(["Other"]);
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(reads).toBe(1);
  },
);

it.each([
  {
    code: "CUBE_SELECTION_MEMBER_LIST_UNPUBLISHED",
    browseLists: true,
    title: "Member list unavailable",
  },
  {
    code: "CUBE_SELECTION_MEMBER_LIST_UNPUBLISHED",
    browseLists: false,
    title: "Member list unavailable",
  },
  {
    code: "METADATA_SELECTION_SCOPE_UNAVAILABLE",
    browseLists: true,
    title: "Selection unavailable",
  },
])(
  "recovers the same view after $code without a false empty result (list access: $browseLists)",
  async ({ code, browseLists, title }) => {
    const fixture = canonicalReshapeFixture("raw");
    const openLists = vi.fn();
    const catalog = {
      ...fixture.catalog,
      functions: {
        ...fixture.catalog.functions,
        ...(browseLists ? { "metadata.member_list.list": {} } : {}),
      },
    };
    fixture.view.rerender(
      <Analyze
        app={savedViewApp}
        catalog={catalog}
        index={0}
        subject="owner"
        onOpenMemberLists={openLists}
      />,
    );
    const members = Object.fromEntries(
      fixture.definition.selection.dimensions.map((axis) => [
        axis.dimensionId,
        axis.include.kind === "member"
          ? axis.include.memberId
          : axis.include.memberIds[0],
      ]),
    );
    let refused = false;
    fixture.control.read = (body) =>
      refused
        ? new Response(JSON.stringify({ code }), {
            status: code === "METADATA_SELECTION_SCOPE_UNAVAILABLE" ? 403 : 400,
          })
        : fixture.response({
            format: "openepm-cube-view-read-v1",
            dataSource: fixture.definition.dataSource,
            readPolicy: body.program.arguments.readPolicy,
            complete: true,
            snapshot: { commitRevision: 9 },
            presentation: {
              pageSize: 37,
              rowCount: 1,
              memberOrder: Object.fromEntries(
                Object.entries(members).map(([axis, member]) => [
                  axis,
                  [member],
                ]),
              ),
            },
            rows: [
              {
                members,
                values: {
                  raw: [
                    {
                      present: true,
                      value: "123.45678901",
                      unit: "amount",
                      origin: "input",
                      currentness: "current",
                      resultStateToken: null,
                    },
                  ],
                },
              },
            ],
          });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    await screen.findByRole("button", { name: /123\.45678901$/ });
    const original = fixture.calls.find(
      (x) => x.function === "facts.cube.resolved.read",
    );
    refused = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { name: title })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /123\.45678901$/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Current empty result"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Use Refresh data to load the selected view."),
    ).not.toBeInTheDocument();
    expect(within(alert).getByText(code)).not.toBeVisible();
    fireEvent.click(within(alert).getByText("Technical details"));
    expect(within(alert).getByText(code)).toBeVisible();
    if (browseLists && code === "CUBE_SELECTION_MEMBER_LIST_UNPUBLISHED") {
      fireEvent.click(
        within(alert).getByRole("button", { name: "Open member lists" }),
      );
      expect(openLists).toHaveBeenCalledOnce();
    } else {
      expect(
        screen.queryByRole("button", { name: "Open member lists" }),
      ).not.toBeInTheDocument();
      expect(alert).toHaveTextContent(/administrator/);
    }
    refused = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    await screen.findByRole("button", { name: /123\.45678901$/ });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      fixture.calls.filter((x) => x.function === "facts.cube.resolved.read"),
    ).toEqual([original, original, original]);
    expect(
      fixture.calls.some((x) => x.function === "grid.definition.save"),
    ).toBe(false);
  },
);

it.each([
  "CUBE_SELECTION_MEMBER_LIST_UNPUBLISHED",
  "METADATA_SELECTION_SCOPE_UNAVAILABLE",
])(
  "offers exact Member List recovery only for the specific failure (%s)",
  async (code) => {
    const f = canonicalReshapeFixture("raw");
    f.grid.canonicalDigest = "d".repeat(64);
    const axis = f.definition.selection.dimensions.find(
      (item) => item.dimensionId === "Scenario",
    )!;
    Object.assign(axis, {
      include: {
        kind: "member_list",
        listId: "planning-scenarios",
        parameters: {},
      },
    });
    const existing = vi.mocked(fetch).getMockImplementation()!;
    const details: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "grid.definition.read")
          return f.response(f.grid);
        if (body.program.function === "metadata.member_list.read") {
          details.push(body.program.arguments.listId);
          return f.response({
            listId: "planning-scenarios",
            name: "Planning scenarios",
            dimensionId: "Scenario",
            stateToken: "a".repeat(64),
            canonicalDigest: "b".repeat(64),
            status: "Inactive",
            active: false,
            valid: true,
            executable: false,
            definition: {},
            currentMetadataRevision: 11,
            policyRevision: 1,
          });
        }
        return existing(url, init);
      }),
    );
    const openLists = vi.fn();
    f.control.read = () => Response.json({ code }, { status: 400 });
    f.view.rerender(
      <Analyze
        app={savedViewApp}
        catalog={{
          ...f.catalog,
          functions: {
            ...f.catalog.functions,
            "grid.definition.read": {},
            "metadata.member_list.list": {},
            "metadata.member_list.read": {},
          },
        }}
        index={0}
        subject="owner"
        onOpenMemberLists={openLists}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    expect(details).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    const alert = await screen.findByRole("alert");
    if (code === "METADATA_SELECTION_SCOPE_UNAVAILABLE") {
      expect(details).toEqual([]);
      expect(
        within(alert).queryByRole("region", {
          name: "Member lists used by this view",
        }),
      ).not.toBeInTheDocument();
      expect(openLists).not.toHaveBeenCalled();
      return;
    }
    const action = await within(alert).findByRole("button", {
      name: "Open Planning scenarios",
    });
    expect(alert).toHaveTextContent("Inactive");
    fireEvent.click(action);
    expect(openLists).toHaveBeenCalledWith(
      { listId: "planning-scenarios", dimensionId: "Scenario" },
      {
        viewId: f.definition.viewId,
        viewDigest: "d".repeat(64),
        analyticalRead: { semantics: "own" },
      },
    );
    expect(details).toEqual(["planning-scenarios"]);
    expect(
      f.calls.some((call) => call.function === "grid.definition.save"),
    ).toBe(false);
  },
);

function readerRecoveryFixture() {
  const f = canonicalReshapeFixture("raw", false, "group_assignments");
  const members = Object.fromEntries(
    f.definition.selection.dimensions.map((a) => [
      a.dimensionId,
      a.include.kind === "member" ? a.include.memberId : a.include.memberIds[0],
    ]),
  );
  let denied = false;
  f.control.read = (body) =>
    denied
      ? new Response(JSON.stringify({ code: "APPLICATION_ACTION_REQUIRED" }), {
          status: 403,
        })
      : f.response({
          format: "openepm-cube-view-read-v1",
          dataSource: f.definition.dataSource,
          readPolicy: body.program.arguments.readPolicy,
          complete: true,
          snapshot: { commitRevision: 9 },
          presentation: { pageSize: 37, rowCount: 1 },
          rows: [
            {
              members,
              values: {
                raw: [
                  {
                    present: true,
                    value: "131.51250001",
                    unit: "amount",
                    origin: "input",
                    currentness: "current",
                    resultStateToken: null,
                  },
                ],
              },
            },
          ],
        });
  const withdrawn = {
    ...f.catalog,
    revisions: { ...f.catalog.revisions, security: 2 },
    functions: Object.fromEntries(
      Object.entries(f.catalog.functions).filter(
        ([name]) => name !== "facts.cube.resolved.read",
      ),
    ),
  };
  const restored = {
    ...f.catalog,
    revisions: { ...f.catalog.revisions, security: 3 },
  };
  const refresh =
    vi.fn<
      NonNullable<React.ComponentProps<typeof Analyze>["onRefreshCatalog"]>
    >();
  const show = (
    catalog: React.ComponentProps<typeof Analyze>["catalog"] = f.catalog,
    extra: Partial<React.ComponentProps<typeof Analyze>> = {},
  ) =>
    f.view.rerender(
      <Analyze
        app={savedViewApp}
        catalog={catalog}
        index={0}
        subject="owner"
        onRefreshCatalog={refresh}
        {...extra}
      />,
    );
  const reads = () =>
    f.calls.filter((x) => x.function === "facts.cube.resolved.read");
  async function withdraw() {
    show();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open view" }));
    await screen.findByRole("button", { name: /131\.51250001$/ });
    denied = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    expect(
      await screen.findByRole("heading", { name: "View access unavailable" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /131\.51250001$/ }),
    ).not.toBeInTheDocument();
    show(withdrawn);
    await screen.findByRole("heading", { name: "View access unavailable" });
    expect(screen.queryByText(/Choose Own input/)).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("Current empty result"),
    ).not.toBeInTheDocument();
  }
  return {
    ...f,
    withdrawn,
    restored,
    refresh,
    show,
    reads,
    withdraw,
    allow: () => {
      denied = false;
    },
  };
}

it.each(["catalogue-first", "promise-first"])(
  "rechecks Reader access and reloads the same view without navigation (%s)",
  async (order) => {
    const f = readerRecoveryFixture();
    await f.withdraw();
    const original = f.reads()[0];
    f.refresh.mockResolvedValueOnce(f.withdrawn);
    fireEvent.click(screen.getByRole("button", { name: "Retry view" }));
    expect(
      await screen.findByText(/Access is still unavailable/),
    ).toBeVisible();
    expect(f.reads()).toHaveLength(2);
    let finish!: (catalog: typeof f.catalog) => void;
    f.refresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const retry = screen.getByRole("button", { name: "Retry view" });
    retry.focus();
    fireEvent.click(retry);
    expect(
      screen.getByRole("button", { name: "Checking access…" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(retry).toBeEnabled();
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    expect(f.refresh).toHaveBeenCalledTimes(2);
    f.allow();
    if (order === "catalogue-first") f.show(f.restored);
    await act(async () => finish(f.restored));
    if (order === "promise-first") {
      expect(f.reads()).toHaveLength(2);
      f.show(f.restored);
    }
    const value = await screen.findByRole("button", { name: /131\.51250001$/ });
    expect(f.reads()).toEqual([original, original, original]);
    expect(value).toHaveFocus();
    expect(
      screen.queryByRole("heading", { name: "View access unavailable" }),
    ).not.toBeInTheDocument();
    expect(f.calls.some((x) => x.function === "grid.definition.save")).toBe(
      false,
    );
  },
);

it.each(["application", "identity", "unmount"])(
  "ignores an access recheck after changing %s",
  async (change) => {
    const f = readerRecoveryFixture();
    await f.withdraw();
    let finish!: (catalog: typeof f.catalog) => void;
    let signal: AbortSignal | undefined;
    f.refresh.mockImplementationOnce((requested) => {
      signal = requested;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry view" }));
    if (change === "unmount") f.view.unmount();
    else
      f.show(
        f.restored,
        change === "application"
          ? { app: { ...savedViewApp, applicationId: "other" } }
          : { subject: "other" },
      );
    expect(signal?.aborted).toBe(true);
    f.allow();
    await act(async () => finish(f.restored));
    expect(f.reads()).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /131\.51250001$/ }),
    ).not.toBeInTheDocument();
  },
);

it("keeps the denied view recoverable after a failed access check", async () => {
  const f = readerRecoveryFixture();
  await f.withdraw();
  f.refresh.mockRejectedValueOnce(new Error("Temporary connection failure"));
  fireEvent.click(screen.getByRole("button", { name: "Retry view" }));
  expect(await screen.findByText(/Temporary connection failure/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Retry view" })).toBeEnabled();
  expect(f.reads()).toHaveLength(2);
  expect(
    screen.getByRole("heading", { name: f.definition.name }),
  ).toBeVisible();
});

it("cancels a pending access retry even when a changed layout is changed back", async () => {
  const f = readerRecoveryFixture();
  await f.withdraw();
  let finish!: (catalog: typeof f.catalog) => void;
  let signal: AbortSignal | undefined;
  f.refresh.mockImplementationOnce((requested) => {
    signal = requested;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry view" }));
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(screen.getByLabelText("Rows")).toHaveValue("Company"),
  );
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Region" },
  });
  fireEvent.change(screen.getByLabelText("Rows"), {
    target: { value: "Company" },
  });
  expect(signal?.aborted).toBe(true);
  f.allow();
  f.show(f.restored);
  await act(async () => finish(f.restored));
  expect(f.reads()).toHaveLength(2);
  expect(
    screen.queryByRole("button", { name: /131\.51250001$/ }),
  ).not.toBeInTheDocument();
});

it("keeps deliberate focus movement while an access retry completes", async () => {
  const f = readerRecoveryFixture();
  await f.withdraw();
  let finish!: (catalog: typeof f.catalog) => void;
  f.refresh.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const retry = screen.getByRole("button", { name: "Retry view" });
  retry.focus();
  fireEvent.click(retry);
  const views = screen.getByRole("button", { name: "Views" });
  views.focus();
  f.allow();
  f.show(f.restored);
  await act(async () => finish(f.restored));
  await screen.findByRole("button", { name: /131\.51250001$/ });
  expect(views).toHaveFocus();
});

async function openSaveFeedbackFixture(
  kind: "numeric" | "text",
  outcome: "published" | "failed" | "uncertain" = "published",
) {
  const submitted: any[] = [];
  let stored = kind === "text" ? "Original" : "10.00000000";
  let changeId = "change-1";
  let snapshot = 2;
  const result = (value: unknown) => Response.json({ result: value });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const path = String(input);
      const body = JSON.parse(String(init?.body));
      if (path === "/api/preview")
        return Response.json({
          previewToken: "save-feedback-preview",
          programDigest: "a".repeat(64),
          revisionVector: { data_revision: snapshot },
        });
      if (path === "/api/operation-admission")
        return operationAdmissionResponse();
      if (path === "/api/submit") {
        submitted.push(structuredClone(body));
        if (outcome === "uncertain")
          throw new TypeError("Connection interrupted");
        if (outcome === "published") {
          stored =
            kind === "text"
              ? body.program.arguments.mutations[0].value.text
              : "125.00000000";
          changeId = "change-2";
          snapshot = 3;
        }
        return Response.json({
          jobId: "c".repeat(32),
          status: outcome,
          ...(outcome === "published"
            ? { receipt_revision: snapshot }
            : { error_code: "NUMERIC_OVERFLOW" }),
        });
      }
      if (body.program?.function === "metadata.dimension.list")
        return result({
          rows: ["Account", "Period"].map((id) => ({
            dimension_id: id,
            name: id,
            model_role: id,
            status: "Active",
          })),
          metadataRevision: 2,
          nextAfterDimensionId: null,
        });
      if (body.program?.function === "metadata.member.list") {
        const id =
          body.program.arguments.dimensionId === "Account" ? "Revenue" : "Jan";
        return result({
          rows: [{ member_id: id, name: id, status: "Active" }],
          metadataRevision: 2,
          nextAfterMemberId: null,
        });
      }
      if (body.program?.function === "facts.cell.editability.read")
        return result({ editable: true, reasonCode: "RAW_INPUT_EDITABLE" });
      if (body.program?.function === "facts.cube.scan")
        return result({
          rows: [
            {
              members: { Account: "Revenue", Period: "Jan" },
              kind,
              ...(kind === "text"
                ? { text: stored, textChangeId: changeId }
                : { amount: stored, numericChangeId: changeId }),
            },
          ],
          snapshotRevision: snapshot,
          nextCursor: null,
          source: "raw",
        });
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  const view = render(
    <Analyze
      app={{
        workspaceId: "ws",
        applicationId: "save-feedback",
        name: "Feedback",
        status: "Active",
      }}
      catalog={{
        applicationAccess: { role: "Editor", workspaceAdministrator: false },
        enabledCapabilities: [],
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "facts.numeric.batch": {},
          "facts.text.batch": {},
          "facts.cell.editability.read": {},
          "facts.cube.scan": {},
        },
        revisions: { metadata: 2, data: 2, policy: 1, security: 1, commit: 2 },
      }}
      index={0}
      subject="editor"
    />,
  );
  fireEvent.click(gridLayoutEntry());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: `Account Revenue, Period Jan. ${kind === "text" ? "Text " : ""}${stored}`,
    }),
  );
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  return { ...view, submitted };
}

it.each(["Cafe\u0301 🧮\nReview", ""])(
  "keeps an exact text save current after reread, then labels later drafts as previous: %j",
  async (text) => {
    const { container, submitted } = await openSaveFeedbackFixture("text");
    fireEvent.change(screen.getByLabelText("Value"), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => {
      expect(screen.getByText("Changes saved.")).toBeVisible();
      expect(screen.getByLabelText("Value")).toBeEnabled();
      expect(screen.getByLabelText("Current text value").textContent).toBe(
        text || "Empty text",
      );
    });
    expect(container.querySelector(".grid-save-history")).toBeNull();
    expect(submitted).toHaveLength(1);
    expect(submitted[0].program).toEqual(
      buildWritebackProgram(
        "text",
        "set",
        { Account: "Revenue", Period: "Jan" },
        text,
        "change-1",
      ),
    );
    fireEvent.change(screen.getByLabelText("Value"), {
      target: { value: "Later draft" },
    });
    const history = container.querySelector("details.grid-save-history")!;
    expect(history).not.toHaveAttribute("open");
    expect(
      within(history as HTMLElement).getByText("Previous save"),
    ).toBeVisible();
    expect(screen.getByText("Changes saved.")).not.toBeVisible();
    expect(
      within(history as HTMLElement).queryByText("Revenue", { exact: true }),
    ).not.toBeInTheDocument();
    // Returning to the same text is a new edit against the reread change ID.
    fireEvent.change(screen.getByLabelText("Value"), {
      target: { value: text },
    });
    expect(
      container.querySelector("details.grid-save-history"),
    ).not.toHaveAttribute("open");
    expect(screen.getByLabelText("Value")).toHaveValue(text);
    expect(submitted).toHaveLength(1);
  },
);

it("keeps a failed current save visible and moves it to history only after the draft changes", async () => {
  const { container, submitted } = await openSaveFeedbackFixture(
    "numeric",
    "failed",
  );
  fireEvent.change(screen.getByLabelText("Value"), {
    target: { value: "9999999999999999999999999999999999999999999999999999" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  const failure = await screen.findByText(
    /The value exceeds the supported numeric range/,
  );
  expect(failure).toBeVisible();
  expect(container.querySelector(".grid-save-history")).toBeNull();
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Value"), { target: { value: "12" } });
  expect(
    container.querySelector("details.grid-save-history"),
  ).not.toHaveAttribute("open");
  expect(failure).not.toBeVisible();
  expect(submitted).toHaveLength(1);
});

it("keeps an uncertain grid save visible and blocks a replacement draft", async () => {
  const { container, submitted } = await openSaveFeedbackFixture(
    "numeric",
    "uncertain",
  );
  fireEvent.change(screen.getByLabelText("Value"), { target: { value: "12" } });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  expect(
    await screen.findByRole("button", { name: "Check original save status" }),
  ).toBeVisible();
  expect(container.querySelector(".grid-save-history")).toBeNull();
  expect(screen.getByLabelText("Value")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(submitted).toHaveLength(1);
  expect(submitted[0].program).toEqual(
    buildWritebackProgram(
      "numeric",
      "set",
      { Account: "Revenue", Period: "Jan" },
      "12",
      "change-1",
    ),
  );
});

it("recognizes a reopened committed numeric cell after core formatting without normalizing the draft", async () => {
  const { container, submitted } = await openSaveFeedbackFixture("numeric");
  fireEvent.change(screen.getByLabelText("Value"), {
    target: { value: "+125" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => {
    expect(screen.getByText("Changes saved.")).toBeVisible();
    expect(screen.getByLabelText("Value")).toBeEnabled();
    expect(screen.getByLabelText("Current cell details")).toHaveTextContent(
      "125.00000000",
    );
  });
  expect(screen.getByLabelText("Value")).toHaveValue("+125");
  fireEvent.click(screen.getByRole("button", { name: "Close cell details" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Account Revenue, Period Jan. 125.00000000",
    }),
  );
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  expect(screen.getByLabelText("Value")).toHaveValue("125.00000000");
  expect(screen.getByText("Changes saved.")).toBeVisible();
  expect(container.querySelector(".grid-save-history")).toBeNull();
  fireEvent.change(screen.getByLabelText("Value"), {
    target: { value: "+125" },
  });
  expect(
    container.querySelector("details.grid-save-history"),
  ).not.toHaveAttribute("open");
  expect(screen.getByText("Changes saved.")).not.toBeVisible();
  expect(submitted).toHaveLength(1);
  expect(submitted[0].program.arguments.mutations[0].value.decimal).toBe(
    "+125",
  );
});

it("offers an explicit current-view recovery without discarding the received read mode", async () => {
  const f = canonicalReshapeFixture("raw");
  f.grid.canonicalDigest = "d".repeat(64);
  const existing = vi.mocked(fetch).getMockImplementation()!;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "grid.definition.read")
        return f.response(f.grid);
      return existing(url, init);
    }),
  );
  const open = vi.fn();
  const catalog = {
    ...f.catalog,
    functions: { ...f.catalog.functions, "grid.definition.read": {} },
  };
  const props = {
    app: savedViewApp,
    catalog,
    index: 0,
    subject: "owner",
    targetViewId: f.grid.gridId,
    targetViewDigest: "e".repeat(64),
    targetAnalyticalRead: { semantics: "stored" as const },
    onOpenSavedView: open,
  };
  f.view.rerender(<Analyze {...props} />);
  const recover = await screen.findByRole("button", {
    name: "Open current view",
  });
  expect(screen.getByText("View changed")).toBeVisible();
  expect(screen.getByLabelText("Display name")).not.toBeVisible();
  expect(screen.getByLabelText("Grid results")).not.toBeVisible();
  expect(open).not.toHaveBeenCalled();
  expect(
    f.calls.some((call) => call.function === "facts.cube.resolved.read"),
  ).toBe(false);
  fireEvent.click(recover);
  expect(open).toHaveBeenLastCalledWith({
    viewId: f.grid.gridId,
    analyticalRead: { semantics: "stored" },
  });
  f.view.rerender(
    <Analyze
      {...props}
      catalog={{
        ...catalog,
        functions: f.catalog.functions,
        revisions: { ...catalog.revisions, security: 2 },
      }}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Open current view" }),
  ).not.toBeInTheDocument();
  f.view.rerender(
    <Analyze
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 3 } }}
    />,
  );
  await screen.findByRole("button", { name: "Open current view" });
  // Views remains an explicit alternative to accepting the current target.
  // Ordinary library selection preserves its established default read mode.
  fireEvent.click(screen.getByRole("button", { name: "Views" }));
  expect(
    screen.queryByRole("button", { name: "Open current view" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  expect(open).toHaveBeenLastCalledWith({
    viewId: f.grid.gridId,
    analyticalRead: { semantics: "own" },
  });
  expect(
    f.calls.some((call) => call.function === "facts.cube.resolved.read"),
  ).toBe(false);
});

it("does not offer a current-view recovery for a response belonging to another view", async () => {
  const f = canonicalReshapeFixture("raw");
  const existing = vi.mocked(fetch).getMockImplementation()!;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "grid.definition.read")
        return f.response({
          ...f.grid,
          gridId: "wrong-view",
          canonicalDigest: "d".repeat(64),
        });
      return existing(url, init);
    }),
  );
  f.view.rerender(
    <Analyze
      app={savedViewApp}
      catalog={{
        ...f.catalog,
        functions: { ...f.catalog.functions, "grid.definition.read": {} },
      }}
      index={0}
      subject="owner"
      targetViewId={f.grid.gridId}
      targetViewDigest={"e".repeat(64)}
      onOpenSavedView={vi.fn()}
    />,
  );
  expect(
    await screen.findByText(
      "The saved-view response does not match the requested view.",
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Open current view" }),
  ).not.toBeInTheDocument();
  expect(
    f.calls.some((call) => call.function === "facts.cube.resolved.read"),
  ).toBe(false);
});

it("keeps a linked view's local definition draft across an authority refresh and can reopen the same current location", async () => {
  const f = canonicalReshapeFixture("raw");
  f.grid.canonicalDigest = "d".repeat(64);
  const existing = vi.mocked(fetch).getMockImplementation()!;
  let definitionReads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "grid.definition.read") {
        definitionReads++;
        return f.response(f.grid);
      }
      return existing(url, init);
    }),
  );
  const open = vi.fn();
  const catalog = {
    ...f.catalog,
    functions: { ...f.catalog.functions, "grid.definition.read": {} },
  };
  const props = {
    app: savedViewApp,
    catalog,
    index: 0,
    subject: "owner",
    targetViewId: f.grid.gridId,
    targetAnalyticalRead: { semantics: "own" as const },
    onOpenSavedView: open,
  };
  f.view.rerender(<Analyze {...props} />);
  await screen.findByLabelText("Current empty result");
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Unpublished planning layout" },
  });
  f.view.rerender(
    <Analyze
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Views" })).toBeEnabled(),
  );
  expect(screen.getByLabelText("Display name")).toHaveValue(
    "Unpublished planning layout",
  );
  expect(definitionReads).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Views" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open view" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open view" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Display name")).toHaveValue(f.grid.name),
  );
  expect(open).not.toHaveBeenCalled();
  expect(definitionReads).toBe(1);
  // A targetless draft is a different location. Returning after the parent
  // authorizes discard must not be mistaken for a same-route catalogue update.
  fireEvent.change(screen.getByLabelText("Display name"), {
    target: { value: "Local copy draft" },
  });
  f.view.rerender(
    <Analyze
      {...props}
      targetViewId={undefined}
      targetAnalyticalRead={undefined}
    />,
  );
  f.view.rerender(<Analyze {...props} />);
  await waitFor(() => expect(definitionReads).toBe(2));
  await waitFor(() =>
    expect(screen.getByLabelText("Display name")).toHaveValue(f.grid.name),
  );
});

it.each([
  "confirmed",
  "retry",
  "retry-newer-edit",
  "newer-server-version",
  "changed-authority",
  "changed-application",
] as const)(
  "canonicalizes only the adopted exact-linked save after %s",
  async (mode) => {
    const f = canonicalReshapeFixture("raw");
    f.grid.canonicalDigest = "d".repeat(64);
    let current = f.grid;
    const delegate = vi.mocked(fetch).getMockImplementation()!;
    let definitionReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "grid.definition.read") {
          definitionReads++;
          return f.response(current);
        }
        return delegate(url, init);
      }),
    );
    const onSavedView = vi.fn(() => true);
    const catalog = {
      ...f.catalog,
      functions: { ...f.catalog.functions, "grid.definition.read": {} },
    };
    const props = {
      app: savedViewApp,
      catalog,
      index: 0,
      subject: "owner",
      targetViewId: f.grid.gridId,
      targetViewDigest: f.grid.canonicalDigest,
      targetAnalyticalRead: { semantics: "stored" as const },
      onSavedView,
    };
    f.view.rerender(<Analyze {...props} />);
    await screen.findByLabelText("Current empty result");
    const submissions: any[] = [];
    let finish!: (response: Response) => void;
    let saved: typeof f.grid;
    f.control.save = async (body) => {
      submissions.push(structuredClone(body));
      const definition = body.program.arguments.definition;
      saved = {
        ...f.grid,
        name: definition.name,
        definition,
        stateToken: "e".repeat(64),
        canonicalDigest: "f".repeat(64),
      };
      current = saved;
      if (mode.startsWith("retry") && submissions.length === 1)
        throw new TypeError("Lost acknowledgement");
      if (mode === "changed-authority" || mode === "changed-application")
        return new Promise((resolve) => {
          finish = resolve;
        });
      return f.response(saved);
    };
    f.control.list = () =>
      f.response({
        grids: [
          mode === "newer-server-version" && saved
            ? {
                ...current,
                stateToken: "8".repeat(64),
                canonicalDigest: "9".repeat(64),
              }
            : current,
        ],
        nextAfterGridId: null,
        collectionToken: "b".repeat(64),
      });
    showViewLibrary();
    fireEvent.click(screen.getByText("Name and save view"));
    fireEvent.change(screen.getByLabelText("Display name"), {
      target: { value: "Saved linked view" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save view" }));
    if (mode.startsWith("retry")) {
      const retry = await screen.findByRole("button", {
        name: "Check original view save",
      });
      await waitFor(() => expect(retry).toBeEnabled());
      expect(onSavedView).not.toHaveBeenCalled();
      if (mode === "retry-newer-edit")
        fireEvent.change(screen.getByLabelText("Display name"), {
          target: { value: "Keep newer edits" },
        });
      fireEvent.click(retry);
    }
    if (mode === "changed-authority" || mode === "changed-application") {
      await waitFor(() => expect(finish).toBeDefined());
      if (mode === "changed-authority")
        f.view.rerender(
          <Analyze
            {...props}
            catalog={{
              ...catalog,
              revisions: { ...catalog.revisions, security: 2 },
            }}
          />,
        );
      else
        f.view.rerender(
          <Analyze
            key="peer"
            {...props}
            app={{ ...savedViewApp, applicationId: "peer" }}
            targetViewId={undefined}
            targetViewDigest={undefined}
          />,
        );
      await act(async () => finish(f.response(saved!)));
      expect(onSavedView).not.toHaveBeenCalled();
      expect(
        screen.queryByText("Saved Saved linked view."),
      ).not.toBeInTheDocument();
      return;
    }
    if (mode === "retry-newer-edit") {
      await screen.findByText(/Your newer view edits are still unsaved/);
      expect(screen.getByLabelText("Display name")).toHaveValue(
        "Keep newer edits",
      );
      expect(onSavedView).not.toHaveBeenCalled();
    } else if (mode === "newer-server-version") {
      await screen.findByText(/but it changed again/);
      expect(onSavedView).not.toHaveBeenCalled();
    } else {
      await waitFor(() =>
        expect(onSavedView).toHaveBeenCalledExactlyOnceWith({
          viewId: f.grid.gridId,
          analyticalRead: { semantics: "stored" },
        }),
      );
      f.view.rerender(<Analyze {...props} targetViewDigest={undefined} />);
      await waitFor(() =>
        expect(
          f.calls.filter((c) => c.function === "facts.cube.resolved.read"),
        ).toHaveLength(2),
      );
      expect(definitionReads).toBe(1);
      expect(unsavedWorkSnapshot()).toHaveLength(0);
      expect(screen.getByLabelText("Display name")).toHaveValue(
        "Saved linked view",
      );
    }
    if (mode.startsWith("retry")) {
      expect(submissions).toHaveLength(2);
      expect(submissions[1]).toEqual(submissions[0]);
    } else expect(submissions).toHaveLength(1);
  },
);
