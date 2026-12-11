import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MetadataRelationships } from "./MetadataRelationships";
import { MetadataHierarchyEditor } from "./MetadataHierarchyEditor";
import {
  collectMetadataHierarchies,
  collectHierarchyMembers,
  type MetadataHierarchy,
} from "./metadata-hierarchies";
import type { ApplicationCatalog } from "./types";
import { installOperationAdmissionFixture } from "./test-setup";
import { discardUnsavedWork, unsavedWorkSnapshot } from "./unsaved-work";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Application",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    issuer: "https://issuer",
    subjectId: "owner",
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "metadata.relationship.list",
      "metadata.relationship.create",
      "metadata.relationship.status.set",
      "metadata.relationship.aggregation-operator.set",
      "metadata.hierarchy.build",
      "metadata.hierarchy.relationships.preview",
      "metadata.hierarchy.relationships.apply",
      "application.operation.receipt.read",
      ...[
        "list",
        "members.list",
        "create",
        "rename",
        "members.set",
        "default.set",
        "status.set",
      ].map((name) => `metadata.hierarchy.${name}`),
    ].map((name) => [name, {}]),
  ),
  revisions: { metadata: 46, data: 0, commit: 1, policy: 0, security: 1 },
};
const hierarchy = (
  id: string,
  name: string,
  isDefault = false,
): MetadataHierarchy => ({
  hierarchyId: id,
  name,
  isDefault,
  membershipMode: "explicit",
  status: "Active",
  stateToken: (isDefault ? "3" : "8").repeat(64),
  builtMetadataRevision: 46,
  current: true,
});
const trees = [
  hierarchy("H_DEFAULT", "Default", true),
  hierarchy("H_ALT", "Alternate"),
];
const members = ["Root", "A", "B", "C", "Isolated", "Outside"].map((id) => ({
  member_id: id,
  name: id,
  status: "Active",
}));
const response = (result: unknown) =>
  new Response(JSON.stringify({ result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
const page = <T,>(rows: T[]) => ({
  dimensionId: "Account",
  rows,
  metadataRevision: 46,
  hasMore: false,
  nextAfterId: null,
});
function mockReads(hierarchies = trees) {
  const calls: Array<Record<string, any>> = [];
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    const p = body.program;
    if (p.function === "metadata.hierarchy.list")
      return response(page(hierarchies));
    if (p.function === "metadata.hierarchy.members.list")
      return response(
        page(
          (p.arguments.hierarchyId === "H_ALT"
            ? ["Root", "B", "C"]
            : ["Root", "A", "Isolated"]
          ).map((memberId) => ({ memberId, status: "Active" })),
        ),
      );
    if (p.function === "metadata.relationship.list") {
      const id = p.arguments.hierarchyId;
      const child = id === "H_ALT" ? "B" : "A";
      return response({
        hierarchyId: id,
        metadataRevision: 46,
        nextCursor: null,
        rows: [
          {
            relationship_id: `${id}-edge`,
            hierarchy_id: id,
            dimension_id: "Account",
            name: `${id} placement`,
            parent_member_id: "Root",
            child_member_id: child,
            status: "Active",
            aggregation_operator_override:
              id === "H_ALT" ? "NeverAggregate" : "Add",
          },
        ],
      });
    }
    if (p.function === "metadata.hierarchy.relationships.preview")
      return response({
        previewToken: "signed-hierarchy-preview",
        hierarchyId: p.arguments.hierarchyId,
        memberCount: 3,
        graphDigest: "a".repeat(64),
        closureDigest: "b".repeat(64),
        edgeCount: 2,
        closureCount: 5,
        affectedPathCount: 1,
        affectedRelationshipIds: ["hidden"],
      });
    if (p.function === "metadata.hierarchy.relationships.apply")
      return placementApplied(p.arguments.hierarchyId);
    if (p.function === "metadata.hierarchy.build")
      return hierarchyBuilt(p.arguments.hierarchyId, body.idempotencyKey);
    if (
      _url === "/api/metadata-action" &&
      p.function.startsWith("metadata.hierarchy.")
    )
      return namedHierarchyApplied(p.function, body.idempotencyKey);
    return response({ metadataRevision: 47, operationId: "saved" });
  });
  vi.stubGlobal("fetch", fetcher);
  installOperationAdmissionFixture("5");
  return { calls, fetcher };
}
function namedHierarchyApplied(functionName: string, operationId: string) {
  return new Response(
    JSON.stringify({
      languageVersion: 2,
      function: functionName,
      result: { operationId, committedRevision: 49, changedCount: 1 },
    }),
    { status: 200 },
  );
}
function hierarchyBuilt(hierarchyId: string, operationId: string) {
  return Response.json({
    languageVersion: 2,
    function: "metadata.hierarchy.build",
    result: {
      operationId,
      hierarchyId,
      stateToken: "c".repeat(64),
      closureCount: 4,
      membershipSemantics: "unique_member",
      committedRevision: 49,
    },
  });
}
function placementApplied(hierarchyId: string) {
  return new Response(
    JSON.stringify({
      languageVersion: 2,
      function: "metadata.hierarchy.relationships.apply",
      result: {
        kind: "hierarchy.build",
        operation: "relationship.patch",
        hierarchyId,
        metadataRevision: 47,
        committedRevision: 49,
        stateToken: "c".repeat(64),
        graphDigest: "a".repeat(64),
        closureDigest: "b".repeat(64),
        memberCount: 3,
        edgeCount: 2,
        closureCount: 5,
        affectedPathCount: 1,
        affectedRelationshipIds: ["hidden"],
      },
    }),
    { status: 200 },
  );
}

afterEach(() => {
  discardUnsavedWork();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("opens creation only after the hierarchy catalogue resolves and retains input while membership loads", async () => {
  const { calls, fetcher } = mockReads();
  const original = fetcher.getMockImplementation()!;
  let finishCatalogue!: (response: Response) => void;
  let finishMembership!: (response: Response) => void;
  fetcher.mockImplementation(async (url, init) => {
    const body = JSON.parse(String(init.body));
    if (body.program.function === "metadata.hierarchy.list")
      return new Promise<Response>((resolve) => {
        finishCatalogue = resolve;
      });
    if (body.program.function === "metadata.hierarchy.members.list")
      return new Promise<Response>((resolve) => {
        finishMembership = resolve;
      });
    return original(url, init);
  });
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="tree"
      onChanged={async () => {}}
    />,
  );
  expect(
    screen.queryByText("Create hierarchy", { selector: "summary" }),
  ).not.toBeInTheDocument();
  await act(async () => finishCatalogue(response(page(trees))));
  fireEvent.click(
    await screen.findByText("Create hierarchy", { selector: "summary" }),
  );
  const name = screen.getByLabelText("New hierarchy name");
  fireEvent.change(screen.getByLabelText("New hierarchy ID"), {
    target: { value: "H_NEW" },
  });
  fireEvent.change(name, { target: { value: "New reporting" } });
  const create = screen.getByRole("button", { name: "Create hierarchy" });
  expect(create).toBeDisabled();
  await act(async () =>
    finishMembership(
      response(
        page(
          ["Root", "A", "Isolated"].map((memberId) => ({
            memberId,
            status: "Active",
          })),
        ),
      ),
    ),
  );
  await waitFor(() => expect(create).toBeEnabled());
  expect(screen.getByLabelText("New hierarchy name")).toBe(name);
  expect(name).toHaveValue("New reporting");
  expect(screen.getByLabelText("New hierarchy ID")).toHaveValue("H_NEW");
  expect(
    calls.every((call) =>
      String((call.program as { function: string }).function).endsWith(".list"),
    ),
  ).toBe(true);
});

it("shows the member's named hierarchy context and opens its exact placement separately from member properties", async () => {
  const { calls } = mockReads();
  const select = vi.fn();
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      hierarchyId="H_ALT"
      members={members.map((member) =>
        member.member_id === "Root"
          ? { ...member, name: "Group total" }
          : member,
      )}
      metadataRevision={46}
      mode="members"
      onChanged={async () => {}}
      onSelectedMemberIdChange={select}
    />,
  );
  const placement = await screen.findByRole("button", {
    name: "Open placement of B under Group total Root in Alternate",
  });
  expect(
    screen.getByRole("columnheader", { name: "Parent placements Alternate" }),
  ).toBeVisible();
  const table = screen.getByRole("table", { name: "Member attribute grid" });
  expect(
    within(table)
      .getByRole("button", { name: "Select member A (A)" })
      .closest("tr"),
  ).toHaveTextContent("Not included");
  expect(
    within(table)
      .getByRole("button", { name: "Select member C (C)" })
      .closest("tr"),
  ).toHaveTextContent("No active parent");
  fireEvent.click(screen.getByRole("button", { name: "Select member B (B)" }));
  expect(select).toHaveBeenLastCalledWith("B", undefined);
  fireEvent.click(placement);
  expect(select).toHaveBeenLastCalledWith("B", "H_ALT-edge", "H_ALT");
  expect(
    calls.every((call) =>
      [
        "metadata.hierarchy.list",
        "metadata.hierarchy.members.list",
        "metadata.relationship.list",
      ].includes(call.program.function),
    ),
  ).toBe(true);
});

it("never labels members unplaced while relationships are pending or unavailable", async () => {
  const { fetcher } = mockReads();
  const original = fetcher.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetcher.mockImplementation(async (url, init) => {
    if (
      JSON.parse(String(init.body)).program.function ===
      "metadata.relationship.list"
    )
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return original(url, init);
  });
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      hierarchyId="H_ALT"
      members={members}
      metadataRevision={46}
      mode="members"
      onChanged={async () => {}}
    />,
  );
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const row = screen
    .getByRole("button", { name: "Select member B (B)" })
    .closest("tr");
  expect(row).toHaveTextContent("Loading…");
  expect(screen.queryByText("No active parent")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Open placement/ }),
  ).not.toBeInTheDocument();
  await act(async () =>
    finish(
      new Response(JSON.stringify({ code: "APPLICATION_ACCESS_DENIED" }), {
        status: 403,
      }),
    ),
  );
  await waitFor(() => expect(row).toHaveTextContent("Unavailable"));
  expect(screen.queryByText("No active parent")).not.toBeInTheDocument();
  expect(screen.queryByText("Unplaced")).not.toBeInTheDocument();
});

it("switches independent named trees with isolated roots and placement-specific operators", async () => {
  const { calls } = mockReads();
  const guard = vi.fn((change: () => void) => change());
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={async () => {}}
      onRequestTransition={guard}
    />,
  );
  await screen.findByText(/1 current relationships/);
  fireEvent.click(screen.getByRole("button", { name: "Tree View" }));
  let tree = screen.getByRole("tree");
  expect(
    within(tree).getByRole("treeitem", {
      name: "Select Isolated in hierarchy",
    }),
  ).toBeVisible();
  expect(
    within(tree).queryByRole("treeitem", {
      name: "Select Outside in hierarchy",
    }),
  ).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "Hierarchy" }), {
    target: { value: "H_ALT" },
  });
  await waitFor(() =>
    expect(
      within(screen.getByRole("tree")).getByRole("treeitem", {
        name: "Select B in hierarchy under Root",
      }),
    ).toBeVisible(),
  );
  tree = screen.getByRole("tree");
  expect(
    within(tree).queryByRole("treeitem", { name: "Select A in hierarchy" }),
  ).toBeNull();
  expect(
    within(tree).queryByRole("treeitem", {
      name: "Select Isolated in hierarchy",
    }),
  ).toBeNull();
  fireEvent.click(
    within(tree).getByRole("treeitem", {
      name: "Select B in hierarchy under Root",
    }),
  );
  expect(
    screen.getByLabelText("Selected metadata properties"),
  ).toHaveTextContent("NeverAggregate");
  expect(guard).toHaveBeenCalled();
  expect(
    calls
      .filter((c) => c.program.function === "metadata.relationship.list")
      .map((c) => c.program.arguments.hierarchyId),
  ).toEqual(["H_DEFAULT", "H_ALT"]);
});

async function openPlacementReview() {
  await screen.findByText(/1 current relationships/);
  fireEvent.change(screen.getByRole("combobox", { name: "Hierarchy" }), {
    target: { value: "H_ALT" },
  });
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: "Hierarchy" }),
    ).not.toBeDisabled(),
  );
  expect(screen.queryByLabelText("Stable ID")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add placement…" }));
  fireEvent.click(screen.getByRole("button", { name: /^Parent member:/ }));
  const parentChooser = await screen.findByRole("dialog", {
    name: /Choose a (parent|member to place)/,
  });
  const rootChoice = (
    await within(parentChooser).findByText("Root", { selector: "strong" })
  ).closest("button");
  fireEvent.click(rootChoice!);

  fireEvent.click(
    within(parentChooser).getByRole("button", { name: "Apply selection" }),
  );
  fireEvent.click(screen.getByRole("button", { name: /^Child member:/ }));
  const chooser = await screen.findByRole("dialog", {
    name: /Choose a (parent|member to place)/,
  });
  const cChoice = (
    await within(chooser).findByText("C", { selector: "strong" })
  ).closest("button");
  expect(cChoice).not.toBeNull();
  fireEvent.click(cChoice!);

  fireEvent.click(
    within(chooser).getByRole("button", { name: "Apply selection" }),
  );
  await screen.findByText("Change preview");
}

it("renews the preview when the same parent is selected again without changing the exact draft", async () => {
  const { calls } = mockReads();
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={async () => {}}
    />,
  );
  await openPlacementReview();
  const reads = () =>
    calls.filter(
      (c) => c.program.function === "metadata.hierarchy.relationships.preview",
    );
  expect(reads()).toHaveLength(1);
  const original = structuredClone(reads()[0].program.arguments);
  fireEvent.click(screen.getByRole("button", { name: /^Parent member:/ }));
  const chooser = await screen.findByRole("dialog", {
    name: /Choose a parent/,
  });
  const root = (
    await within(chooser).findByText("Root", {
      selector: ".member-source-choice strong",
    })
  ).closest("button");
  fireEvent.click(root!);
  fireEvent.click(
    within(chooser).getByRole("button", { name: "Apply selection" }),
  );
  await waitFor(() => expect(reads()).toHaveLength(2));
  await screen.findByText("Change preview");
  expect(reads()[1].program.arguments).toEqual(original);
  expect(screen.getByRole("button", { name: /^Parent member:/ })).toHaveFocus();
  expect(
    calls.some(
      (c) => c.program.function === "metadata.hierarchy.relationships.apply",
    ),
  ).toBe(false);
});

it("creates a placement and builds only the selected canonical hierarchy", async () => {
  const { calls } = mockReads();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  const changed = vi.fn(async () => {});
  const view = render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={changed}
    />,
  );
  await openPlacementReview();
  fireEvent.click(screen.getByRole("button", { name: "Create placement" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(
    calls.find(
      (c) => c.program.function === "metadata.hierarchy.relationships.preview",
    )?.program.arguments,
  ).toMatchObject({
    dimensionId: "Account",
    hierarchyId: "H_ALT",
    expectedMetadataRevision: 46,
    expectedHierarchyStateToken: "8".repeat(64),
    changes: [
      {
        action: "Create",
        parentMemberId: "Root",
        childMemberId: "C",
      },
    ],
  });
  view.unmount();
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={changed}
    />,
  );
  await screen.findByText(/1 current relationships/);

  fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
  await waitFor(() =>
    expect(
      calls.some((c) => c.program.function === "metadata.hierarchy.build"),
    ).toBe(true),
  );
  expect(
    calls.find((c) => c.program.function === "metadata.hierarchy.build")
      ?.program.arguments,
  ).toEqual({
    dimensionId: "Account",
    hierarchyId: "H_DEFAULT",
    expectedMetadataRevision: 46,
    expectedStateToken: "3".repeat(64),
  });
  await screen.findByText("The hierarchy was built.");
});

it("omits the prior token when the reviewed named hierarchy is unbuilt", async () => {
  const { calls } = mockReads(
    trees.map((tree) =>
      tree.isDefault
        ? {
            ...tree,
            stateToken: null,
            builtMetadataRevision: null,
            current: false,
          }
        : tree,
    ),
  );
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={async () => {}}
    />,
  );
  await screen.findByText(/1 current relationships/);

  fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
  await screen.findByText("The hierarchy was built.");
  expect(
    calls.find((c) => c.program.function === "metadata.hierarchy.build")
      ?.program.arguments,
  ).toEqual({
    dimensionId: "Account",
    hierarchyId: "H_DEFAULT",
    expectedMetadataRevision: 46,
  });
});

it.each(["lost", "wrong hierarchy"])(
  "reconciles a %s build reply using its original historical receipt",
  async (result) => {
    mockReads();
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    const supportedFetch = globalThis.fetch;
    const writes: Array<Record<string, any>> = [];
    const receipts: Array<Record<string, any>> = [];
    const refresh = vi.fn(async () => {});
    let receiptFunction = "metadata.hierarchy.rename";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (url === "/api/metadata-action") {
          writes.push(body);
          if (result === "lost") throw new TypeError("Failed to fetch");
          return hierarchyBuilt("H_ALT", body.idempotencyKey);
        }
        if (body.program.function === "application.operation.receipt.read") {
          receipts.push(body);
          return response({
            operationId: writes[0].idempotencyKey,
            actorId: "owner",
            commandDigest: "e".repeat(64),
            committedRevision: 48,
            committedAt: "2026-11-21T11:12:00Z",
            outcome: { function: receiptFunction },
          });
        }
        return supportedFetch(url, init);
      }),
    );
    function editor(access: ApplicationCatalog) {
      return (
        <MetadataRelationships
          app={app}
          catalog={access}
          dimensionId="Account"
          members={members}
          metadataRevision={46}
          mode="relationships"
          onChanged={refresh}
        />
      );
    }
    const original = render(editor(catalog));
    await screen.findByText(/1 current relationships/);

    fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
    const pending = await screen.findByRole("heading", {
      name: "Hierarchy build awaiting confirmation",
    });
    await waitFor(() => expect(pending).toHaveFocus());
    expect(screen.queryByText("The hierarchy was built.")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    original.unmount();
    const { "metadata.hierarchy.build": _build, ...readerFunctions } =
      catalog.functions;
    render(
      editor({
        ...catalog,
        functions: readerFunctions,
        applicationAccess: { ...catalog.applicationAccess, role: "Reader" },
      }),
    );
    const receipt = await screen.findByRole("button", {
      name: "Check original hierarchy build receipt",
    });
    await waitFor(() => expect(receipt).toBeEnabled());
    fireEvent.click(receipt);
    await screen.findByText(
      "The receipt could not confirm the original hierarchy build.",
    );
    expect(refresh).not.toHaveBeenCalled();
    receiptFunction = "metadata.hierarchy.build";
    fireEvent.click(receipt);
    const recorded = await screen.findByText(
      "The original hierarchy build was recorded.",
    );
    await waitFor(() => expect(recorded).toHaveFocus());
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
    expect(
      receipts.map((body) => [
        body.workspaceId,
        body.applicationId,
        body.program.arguments,
      ]),
    ).toEqual(
      Array.from({ length: 2 }, () => [
        "ws",
        "app",
        { operationId: writes[0].idempotencyKey },
      ]),
    );
  },
);

it("hides old hierarchy context immediately and discards late responses after authority changes", async () => {
  let resolve!: (value: Response) => void;
  let priorSignal: AbortSignal | undefined;
  const fetcher = vi.fn((_url: string, init: RequestInit) => {
    const p = JSON.parse(String(init.body)).program;
    if (fetcher.mock.calls.length === 1) {
      priorSignal = init.signal as AbortSignal;
      return new Promise<Response>((done) => {
        resolve = done;
      });
    }
    if (p.function === "metadata.hierarchy.list")
      return Promise.resolve(
        response(page([hierarchy("H_NEW", "New authorized tree", true)])),
      );
    if (p.function === "metadata.hierarchy.members.list")
      return Promise.resolve(
        response(page([{ memberId: "C", status: "Active" }])),
      );
    return Promise.resolve(
      response({
        hierarchyId: "H_NEW",
        metadataRevision: 46,
        nextCursor: null,
        rows: [],
      }),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  const props = {
    app,
    dimensionId: "Account",
    members,
    metadataRevision: 46,
    mode: "relationships" as const,
    onChanged: async () => {},
  };
  const view = render(<MetadataRelationships {...props} catalog={catalog} />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  view.rerender(
    <MetadataRelationships
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  expect(priorSignal?.aborted).toBe(true);
  await screen.findByRole("option", { name: "New authorized tree" });
  await act(async () => resolve(response(page(trees))));
  expect(screen.queryByRole("option", { name: "Alternate" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tree View" }));
  expect(
    within(screen.getByRole("tree")).getByRole("treeitem", {
      name: "Select C in hierarchy",
    }),
  ).toBeVisible();
  expect(
    within(screen.getByRole("tree")).queryByRole("treeitem", {
      name: "Select A in hierarchy",
    }),
  ).toBeNull();
});

it("deactivates the selected nondefault hierarchy directly without personal confirmation", async () => {
  const { calls } = mockReads();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const changed = vi.fn(async () => {});
  render(
    <MetadataHierarchyEditor
      app={app}
      catalog={catalog}
      dimensionId="Account"
      metadataRevision={46}
      members={members}
      current
      hierarchy={trees[1]}
      hierarchies={trees}
      memberships={[]}
      onChanged={changed}
    />,
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Deactivate hierarchy" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(confirm).not.toHaveBeenCalled();
  expect(calls.at(-1)?.program).toEqual({
    languageVersion: 2,
    function: "metadata.hierarchy.status.set",
    arguments: {
      dimensionId: "Account",
      hierarchyId: "H_ALT",
      status: "Inactive",
      expectedMetadataRevision: 46,
    },
  });
});

it("uses ordinary typed controls for hierarchy creation, renaming and membership changes", async () => {
  const { calls } = mockReads();
  const changed = vi.fn(async () => {});
  const props = {
    app,
    catalog,
    dimensionId: "Account",
    metadataRevision: 46,
    members,
    current: true,
    onChanged: changed,
  };
  const view = render(
    <MetadataHierarchyEditor {...props} hierarchies={[]} memberships={[]} />,
  );
  fireEvent.click(
    screen.getByText("Create hierarchy", { selector: "summary" }),
  );
  fireEvent.change(screen.getByLabelText("New hierarchy ID"), {
    target: { value: "H_FIRST" },
  });
  fireEvent.change(screen.getByLabelText("New hierarchy name"), {
    target: { value: "First tree" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create hierarchy" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(calls.at(-1)?.program.arguments).toEqual({
    dimensionId: "Account",
    hierarchyId: "H_FIRST",
    name: "First tree",
    membershipMode: "explicit",
    isDefault: true,
    expectedMetadataRevision: 46,
  });
  view.unmount();
  const membershipView = render(
    <MetadataHierarchyEditor
      {...props}
      hierarchy={trees[1]}
      hierarchies={trees}
      memberships={[{ memberId: "Root", status: "Active" }]}
    />,
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  fireEvent.click(screen.getByLabelText("Include Isolated in Alternate"));
  fireEvent.click(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  expect(calls.at(-1)?.program.arguments).toEqual({
    dimensionId: "Account",
    hierarchyId: "H_ALT",
    members: [{ memberId: "Isolated", status: "Active" }],
    expectedMetadataRevision: 46,
  });
  expect(
    screen.getByRole("button", { name: "Save hierarchy name" }),
  ).toBeDisabled();
  membershipView.rerender(
    <MetadataHierarchyEditor
      {...props}
      metadataRevision={47}
      hierarchy={trees[1]}
      hierarchies={trees}
      memberships={[
        { memberId: "Root", status: "Active" },
        { memberId: "Isolated", status: "Active" },
      ]}
    />,
  );
  fireEvent.change(screen.getByLabelText("Hierarchy name"), {
    target: { value: "Renamed alternate" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save hierarchy name" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
  expect(calls.at(-1)?.program.function).toBe("metadata.hierarchy.rename");
  expect(calls.at(-1)?.program.arguments.name).toBe("Renamed alternate");
});

it("paginates hierarchy membership with revision pins and rejects foreign or stale pages", async () => {
  const calls: Record<string, unknown>[] = [];
  const nextPageToken = "2000000000." + "a".repeat(64);
  const result = await collectHierarchyMembers(
    "Account",
    "H_ALT",
    46,
    async (args) => {
      calls.push(args);
      return calls.length === 1
        ? {
            ...page([{ memberId: "A", status: "Active" as const }]),
            hasMore: true,
            nextAfterId: "A",
            nextPageToken,
          }
        : page([{ memberId: "B", status: "Inactive" as const }]);
    },
  );
  expect(result.rows).toHaveLength(2);
  expect(calls[1]).toMatchObject({
    hierarchyId: "H_ALT",
    afterId: "A",
    expectedMetadataRevision: 46,
    expectedPageToken: nextPageToken,
  });
  await expect(
    collectMetadataHierarchies("Account", 46, async () => ({
      ...page(trees),
      metadataRevision: 47,
    })),
  ).rejects.toThrow(/Metadata changed/);
  await expect(
    collectMetadataHierarchies("Account", 46, async () => ({
      ...page(trees),
      dimensionId: "Other",
    })),
  ).rejects.toThrow(/Invalid/);
});

it("rejects unavailable explicit route identity instead of rendering the default graph", async () => {
  const { calls } = mockReads();
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      hierarchyId="H_MISSING"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={async () => {}}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "selected hierarchy is unavailable",
  );
  expect(
    screen.getByRole("combobox", { name: "Hierarchy" }),
  ).toHaveDisplayValue("Unavailable hierarchy · H_MISSING");
  expect(
    calls.some(
      (call) => call.program.function === "metadata.relationship.list",
    ),
  ).toBe(false);
});

it("does not expose mutation controls to readers and keeps draft membership changes through navigation", async () => {
  const { discardUnsavedWork } = await import("./unsaved-work");
  discardUnsavedWork();
  const props = {
    app,
    catalog,
    dimensionId: "Account",
    metadataRevision: 46,
    members,
    current: true,
    onChanged: async () => {},
    hierarchy: trees[1],
    hierarchies: trees,
    memberships: [{ memberId: "Root", status: "Active" as const }],
  };
  let view = render(<MetadataHierarchyEditor {...props} />);
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  fireEvent.click(screen.getByLabelText("Include Isolated in Alternate"));
  await waitFor(() =>
    expect(screen.getByText(/1 pending changes/)).toBeVisible(),
  );
  view.unmount();
  view = render(<MetadataHierarchyEditor {...props} hierarchy={trees[0]} />);
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  expect(
    screen.getByLabelText("Include Isolated in Default"),
  ).not.toBeChecked();
  view.unmount();
  view = render(<MetadataHierarchyEditor {...props} />);
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByLabelText("Include Isolated in Alternate"),
    ).toBeChecked(),
  );
  view.unmount();
  discardUnsavedWork();
  render(
    <MetadataHierarchyEditor
      {...props}
      catalog={{ ...catalog, functions: {} }}
    />,
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  expect(
    screen.queryByRole("button", { name: "Save hierarchy membership" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Save hierarchy name" }),
  ).toBeNull();
  expect(screen.getByLabelText("Include Isolated in Alternate")).toBeDisabled();
});

it("pins a changed placement operator to its exact named-graph relationship", async () => {
  const { calls } = mockReads();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      hierarchyId="H_ALT"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={async () => {}}
    />,
  );
  await screen.findByText(/1 current relationships/);
  fireEvent.click(screen.getByRole("button", { name: "Tree View" }));
  fireEvent.click(
    within(screen.getByRole("tree")).getByRole("treeitem", {
      name: "Select B in hierarchy under Root",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Placement properties" }));
  expect(screen.getByLabelText("Placement aggregation operator")).toHaveValue(
    "NeverAggregate",
  );
  fireEvent.change(screen.getByLabelText("Placement aggregation operator"), {
    target: { value: "Subtract" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Save placement operator" }),
  );
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.program.function ===
          "metadata.relationship.aggregation-operator.set",
      ),
    ).toBe(true),
  );
  const mutation = calls.find(
    (call) =>
      call.program.function ===
      "metadata.relationship.aggregation-operator.set",
  );
  expect(mutation?.program.arguments).toEqual({
    relationshipId: "H_ALT-edge",
    aggregationOperatorOverride: "Subtract",
    expectedMetadataRevision: 46,
  });
});

it("checks only the original receipt after a lost response and preserves the attempt across remount", async () => {
  mockReads();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  const changed = vi.fn(async () => {});
  const fetchWithAdmission = globalThis.fetch;
  const packets: Array<{ path: string; body: any }> = [];
  let operationId: string;
  let receiptActor = "wrong-actor";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      packets.push({ path: url, body });
      if (url === "/api/metadata-action") {
        operationId = body.idempotencyKey;
        throw new TypeError("Failed to fetch");
      }
      if (body.program.function === "application.operation.receipt.read") {
        return response({
          operationId,
          actorId: receiptActor,
          committedRevision: 49,
          committedAt: "2026-11-20T14:25:00Z",
          commandDigest: "d".repeat(64),
          outcome: {},
        });
      }
      return fetchWithAdmission(url, init);
    }),
  );
  function editor(currentApp = app, access = catalog) {
    return (
      <MetadataRelationships
        app={currentApp}
        catalog={access}
        dimensionId="Account"
        members={members}
        metadataRevision={46}
        mode="relationships"
        onChanged={changed}
      />
    );
  }
  const first = render(editor());
  await openPlacementReview();
  fireEvent.click(screen.getByRole("button", { name: "Create placement" }));
  const heading = await screen.findByRole("heading", {
    name: "Placement change awaiting confirmation",
  });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(screen.queryByRole("button", { name: "Create placement" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry preview" })).toBeNull();
  expect(
    packets.filter(({ path }) => path === "/api/metadata-action"),
  ).toHaveLength(1);
  first.unmount();

  const other = render(editor({ ...app, applicationId: "other" }));
  await screen.findByText(/current relationships/);
  expect(
    screen.queryByRole("button", { name: "Check original placement receipt" }),
  ).toBeNull();
  other.unmount();
  const readerCatalog: ApplicationCatalog = {
    ...catalog,
    applicationAccess: { ...catalog.applicationAccess, role: "Reader" },
    functions: Object.fromEntries(
      Object.entries(catalog.functions).filter(
        ([name]) => name !== "metadata.hierarchy.relationships.apply",
      ),
    ),
  };
  render(editor(app, readerCatalog));
  const check = await screen.findByRole("button", {
    name: "Check original placement receipt",
  });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  await screen.findByText(
    "The receipt could not confirm the original placement change.",
  );
  expect(changed).not.toHaveBeenCalled();
  receiptActor = "owner";
  fireEvent.click(check);
  await screen.findByText("The original placement creation was recorded.");
  await screen.findByText(/1 current relationships/);
  expect(changed).toHaveBeenCalledTimes(1);
  const receipts = packets.filter(
    ({ body }) =>
      body.program.function === "application.operation.receipt.read",
  );
  expect(
    receipts.map(({ path, body }) => [
      path,
      body.workspaceId,
      body.applicationId,
      body.program.arguments,
    ]),
  ).toEqual(
    Array.from({ length: 2 }, () => [
      "/api/read",
      "ws",
      "app",
      { operationId },
    ]),
  );
  expect(
    packets.filter(({ path }) => path === "/api/metadata-action"),
  ).toHaveLength(1);
  expect(
    packets.filter(({ path }) => path === "/api/operation-admission"),
  ).toHaveLength(1);
});

it("retries only the exact admitted placement packet after an absent receipt", async () => {
  mockReads();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  const changed = vi.fn(async () => {});
  const fetchWithAdmission = globalThis.fetch;
  const sent: unknown[] = [];
  let admissions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (url === "/api/operation-admission") admissions += 1;
      if (url === "/api/metadata-action") {
        sent.push(body);
        if (sent.length === 1) throw new TypeError("Failed to fetch");
        return placementApplied(body.program.arguments.hierarchyId);
      }
      if (body.program.function === "application.operation.receipt.read") {
        return new Response(
          JSON.stringify({ code: "OPERATION_RECEIPT_NOT_FOUND" }),
          { status: 400 },
        );
      }
      return fetchWithAdmission(url, init);
    }),
  );
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="relationships"
      onChanged={changed}
    />,
  );
  await openPlacementReview();
  fireEvent.click(screen.getByRole("button", { name: "Create placement" }));
  const check = await screen.findByRole("button", {
    name: "Check original placement receipt",
  });
  await waitFor(() => expect(check).toBeEnabled());
  expect(
    screen.queryByRole("button", { name: "Retry original placement change" }),
  ).toBeNull();
  fireEvent.click(check);
  const retry = await screen.findByRole("button", {
    name: "Retry original placement change",
  });
  expect(
    screen.getByText(
      "No receipt is visible yet. The original placement change remains unconfirmed.",
    ),
  ).toBeVisible();
  fireEvent.click(retry);
  await screen.findByText("The placement creation was applied.");
  expect(admissions).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  expect(changed).toHaveBeenCalledTimes(1);
});

function fillNewHierarchy(id: string, name: string) {
  fireEvent.click(
    screen.getByText("Create hierarchy", { selector: "summary" }),
  );
  fireEvent.change(screen.getByLabelText("New hierarchy ID"), {
    target: { value: id },
  });
  fireEvent.change(screen.getByLabelText("New hierarchy name"), {
    target: { value: name },
  });
}

function hierarchyEditorProps(onChanged: () => Promise<void>) {
  return {
    app,
    catalog,
    dimensionId: "Account",
    metadataRevision: 46,
    members,
    current: true,
    onChanged,
    hierarchies: [],
    memberships: [],
  };
}

it("recovers the original named hierarchy creation after remount under current read access", async () => {
  mockReads();
  const changed = vi.fn(async () => {});
  const props = hierarchyEditorProps(changed);
  const fetchWithAdmission = globalThis.fetch;
  const effectPackets: Record<string, any>[] = [];
  const receiptRequests: Record<string, any>[] = [];
  let admissions = 0;
  let changedCount = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (path === "/api/operation-admission") admissions += 1;
      if (path === "/api/metadata-action") {
        effectPackets.push(body);
        throw new TypeError("Failed to fetch");
      }
      if (body.program.function === "application.operation.receipt.read") {
        receiptRequests.push(body);
        return response({
          operationId: effectPackets[0].idempotencyKey,
          actorId: "owner",
          committedRevision: 49,
          committedAt: "2026-11-20T14:25:00Z",
          commandDigest: "d".repeat(64),
          outcome: { changedCount },
        });
      }
      return fetchWithAdmission(path, init);
    }),
  );
  const original = render(<MetadataHierarchyEditor {...props} />);
  fillNewHierarchy("H_FIRST", "First hierarchy");
  fireEvent.click(screen.getByRole("button", { name: /^Create hierarchy$/ }));
  const pending = await screen.findByRole("heading", {
    name: "Hierarchy change awaiting confirmation",
  });
  await waitFor(() => expect(pending).toHaveFocus());
  expect(
    screen.getByRole("button", { name: /^Create hierarchy$/ }),
  ).toBeDisabled();
  original.unmount();

  const other = render(
    <MetadataHierarchyEditor
      {...props}
      app={{ ...app, applicationId: "other" }}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "Check original hierarchy receipt" }),
  ).toBeNull();
  other.unmount();
  render(
    <MetadataHierarchyEditor
      {...props}
      hierarchy={hierarchy("H_FIRST", "First hierarchy", true)}
      hierarchies={[hierarchy("H_FIRST", "First hierarchy", true)]}
      catalog={{
        ...catalog,
        applicationAccess: { ...catalog.applicationAccess, role: "Reader" },
        functions: { "application.operation.receipt.read": {} },
      }}
    />,
  );
  const check = await screen.findByRole("button", {
    name: "Check original hierarchy receipt",
  });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  await screen.findByText(
    "The receipt could not confirm the original hierarchy change.",
  );
  expect(changed).not.toHaveBeenCalled();

  changedCount = 1;
  fireEvent.click(check);
  await screen.findByText("The original hierarchy change was recorded.");
  expect(changed).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(unsavedWorkSnapshot()).toHaveLength(0));
  expect(effectPackets).toHaveLength(1);
  expect(admissions).toBe(1);
  expect(receiptRequests).toEqual(
    Array.from({ length: 2 }, () => ({
      workspaceId: "ws",
      applicationId: "app",
      program: {
        languageVersion: 2,
        function: "application.operation.receipt.read",
        arguments: { operationId: effectPackets[0].idempotencyKey },
      },
    })),
  );
});

it("retries the exact hierarchy packet after an absent receipt and keeps a denied retry unconfirmed", async () => {
  mockReads();
  const changed = vi.fn(async () => {});
  const props = hierarchyEditorProps(changed);
  const fetchWithAdmission = globalThis.fetch;
  const writes: unknown[] = [];
  let admissions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (path === "/api/operation-admission") admissions += 1;
      if (path === "/api/metadata-action") {
        writes.push(body);
        if (writes.length === 1) throw new TypeError("Failed to fetch");
        if (writes.length === 2)
          return new Response(
            JSON.stringify({ code: "APPLICATION_GRANT_REQUIRED" }),
            { status: 403 },
          );
        return namedHierarchyApplied(
          body.program.function,
          body.idempotencyKey,
        );
      }
      if (body.program.function === "application.operation.receipt.read")
        return new Response(
          JSON.stringify({ code: "OPERATION_RECEIPT_NOT_FOUND" }),
          { status: 400 },
        );
      return fetchWithAdmission(path, init);
    }),
  );
  render(<MetadataHierarchyEditor {...props} />);
  fillNewHierarchy("H_FIRST", "First hierarchy");
  fireEvent.click(screen.getByRole("button", { name: /^Create hierarchy$/ }));
  const check = await screen.findByRole("button", {
    name: "Check original hierarchy receipt",
  });
  await waitFor(() => expect(check).toBeEnabled());
  expect(
    screen.queryByRole("button", { name: "Retry original hierarchy change" }),
  ).toBeNull();
  fireEvent.click(check);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry original hierarchy change",
    }),
  );
  await screen.findByText(
    "The original hierarchy change is still unconfirmed.",
  );
  expect(changed).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: /^Create hierarchy$/ }),
  ).toBeDisabled();
  fireEvent.click(check);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry original hierarchy change",
    }),
  );
  await screen.findByText("Hierarchy change saved.");
  expect(admissions).toBe(1);
  expect(writes).toHaveLength(3);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[2]).toEqual(writes[0]);
  expect(changed).toHaveBeenCalledTimes(1);
});

async function openRefreshingHierarchy() {
  let savedName = "Alternate";
  let savedRevision = 46;
  const { calls, fetcher } = mockReads();
  fetcher.mockImplementation(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    const { function: fn, arguments: args } = body.program;
    const revision = args.expectedMetadataRevision ?? savedRevision;
    if (fn === "metadata.hierarchy.list")
      return response({
        ...page([hierarchy("H_ALT", savedName)]),
        metadataRevision: revision,
      });
    if (fn === "metadata.hierarchy.members.list")
      return response({
        ...page([{ memberId: "Root", status: "Active" }]),
        metadataRevision: revision,
      });
    if (fn === "metadata.relationship.list")
      return response({
        hierarchyId: "H_ALT",
        metadataRevision: revision,
        nextCursor: null,
        rows: [],
      });
    throw new Error(`Unexpected operation: ${fn}`);
  });
  const element = (revision: number) => (
    <MetadataRelationships
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, metadata: revision },
      }}
      dimensionId="Account"
      hierarchyId="H_ALT"
      metadataRevision={revision}
      members={members}
      onChanged={async () => {}}
    />
  );
  const view = render(element(46));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled(),
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  const input = screen.getByLabelText("Hierarchy name") as HTMLInputElement;
  return {
    input,
    calls,
    view,
    element,
    async renameRemotely(next: string, revision = 47) {
      savedName = next;
      savedRevision = revision;
      view.rerender(element(revision));
      await waitFor(() =>
        expect(screen.getByLabelText(`Include Root in ${next}`)).toBeVisible(),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Build hierarchy" }),
        ).toBeEnabled(),
      );
    },
  };
}

it("updates a clean hierarchy name from a current parent read without inventing unsaved work", async () => {
  const { input, renameRemotely, calls } = await openRefreshingHierarchy();
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  input.focus();
  await renameRemotely("Regional reporting");
  expect(screen.getByLabelText("Hierarchy name")).toBe(input);
  expect(input).toHaveValue("Regional reporting");
  expect(input).toHaveFocus();
  expect(
    screen.getByRole("button", { name: "Save hierarchy name" }),
  ).toBeDisabled();
  expect(
    screen.queryByRole("button", { name: "Update hierarchy draft" }),
  ).toBeNull();
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  expect(calls.every((call) => call.program.function.endsWith(".list"))).toBe(
    true,
  );
});

it("refreshes an untouched name independently of pending membership and retains only user edits on remount", async () => {
  const { input, renameRemotely, view, element } =
    await openRefreshingHierarchy();
  fireEvent.click(screen.getByLabelText("Include Isolated in Alternate"));
  await renameRemotely("Regional reporting");
  expect(input).toHaveValue("Regional reporting");
  expect(
    screen.getByLabelText("Include Isolated in Regional reporting"),
  ).toBeChecked();
  expect(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Save hierarchy name" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Update hierarchy draft" }),
  ).toBeEnabled();
  view.unmount();
  render(element(47));
  await screen.findByLabelText("Hierarchy name");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled(),
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  expect(screen.getByLabelText("Hierarchy name")).toHaveValue(
    "Regional reporting",
  );
  expect(
    screen.getByLabelText("Include Isolated in Regional reporting"),
  ).toBeChecked();
  fireEvent.click(
    screen.getByRole("button", { name: "Update hierarchy draft" }),
  );
  expect(
    screen.getByRole("button", { name: "Save hierarchy name" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  ).toBeEnabled();
});

it("retains an intentional hierarchy rename through refresh and clears it only when current saved data matches", async () => {
  const { input, renameRemotely } = await openRefreshingHierarchy();
  fireEvent.change(input, { target: { value: "My reporting name" } });
  input.focus();
  input.setSelectionRange(3, 12);
  await renameRemotely("Regional reporting");
  expect(input).toHaveValue("My reporting name");
  expect(input).toHaveFocus();
  expect([input.selectionStart, input.selectionEnd]).toEqual([3, 12]);
  expect(
    screen.getByRole("button", { name: "Save hierarchy name" }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Update hierarchy draft" }),
  );
  expect(
    screen.getByRole("button", { name: "Save hierarchy name" }),
  ).toBeEnabled();
  await renameRemotely("My reporting name", 48);
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  await renameRemotely("Latest reporting name", 49);
  expect(input).toHaveValue("Latest reporting name");
  expect(unsavedWorkSnapshot()).toHaveLength(0);
});

it("keeps hierarchy properties open through a snapshot remount and isolates the preference by authority", async () => {
  const { ViewMemoryProvider } = await import("./view-memory");
  const props = hierarchyEditorProps(async () => {});
  const element = (present: boolean, access = catalog, saved = trees[1]) => (
    <ViewMemoryProvider identity="owner">
      {present ? (
        <MetadataHierarchyEditor
          {...props}
          catalog={access}
          hierarchy={saved}
        />
      ) : (
        <p>Reading current model</p>
      )}
    </ViewMemoryProvider>
  );
  const view = render(element(true));
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Hierarchy name")).toBeVisible(),
  );
  // Native details toggle events are asynchronous; wait for preference storage.
  fireEvent(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }).parentElement!,
    new Event("toggle"),
  );
  view.rerender(element(false));
  expect(screen.queryByLabelText("Hierarchy name")).toBeNull();
  view.rerender(
    element(true, catalog, { ...trees[1], name: "Current reporting" }),
  );
  expect(screen.getByLabelText("Hierarchy name")).toBeVisible();
  expect(screen.getByLabelText("Hierarchy name")).toHaveValue(
    "Current reporting",
  );
  view.rerender(element(false));
  view.rerender(
    element(true, {
      ...catalog,
      revisions: { ...catalog.revisions, security: 2 },
    }),
  );
  expect(screen.getByLabelText("Hierarchy name")).not.toBeVisible();
});

it("submits only unmatched membership intent at the adopted current revision", async () => {
  const { calls } = mockReads();
  const changed = vi.fn(async () => {});
  const props = {
    ...hierarchyEditorProps(changed),
    hierarchy: trees[1],
    hierarchies: trees,
  };
  const view = render(
    <MetadataHierarchyEditor
      {...props}
      memberships={[{ memberId: "Root", status: "Active" }]}
    />,
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  fireEvent.click(screen.getByLabelText("Include Root in Alternate"));
  fireEvent.click(screen.getByLabelText("Include A in Alternate"));
  view.rerender(
    <MetadataHierarchyEditor
      {...props}
      metadataRevision={47}
      memberships={[]}
    />,
  );
  expect(screen.getByText(/1 pending changes/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Update hierarchy draft" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(
    calls
      .filter(
        (call) => call.program.function === "metadata.hierarchy.members.set",
      )
      .map((call) => call.program),
  ).toEqual([
    {
      languageVersion: 2,
      function: "metadata.hierarchy.members.set",
      arguments: {
        dimensionId: "Account",
        hierarchyId: "H_ALT",
        expectedMetadataRevision: 47,
        members: [{ memberId: "A", status: "Active" }],
      },
    },
  ]);
});

it("keeps the original unconfirmed membership packet when current state matches, including remount", async () => {
  mockReads();
  const changed = vi.fn(async () => {});
  const props = {
    ...hierarchyEditorProps(changed),
    hierarchy: trees[1],
    hierarchies: trees,
  };
  const fetchWithAdmission = globalThis.fetch;
  const writes: Record<string, any>[] = [];
  const receipts: Record<string, any>[] = [];
  let admissions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (path === "/api/operation-admission") admissions++;
      if (path === "/api/metadata-action") {
        writes.push(body);
        throw new TypeError("Failed to fetch");
      }
      if (body.program.function === "application.operation.receipt.read") {
        receipts.push(body);
        return response({
          operationId: writes[0].idempotencyKey,
          actorId: "owner",
          committedRevision: 49,
          committedAt: "2026-11-20T14:25:00Z",
          commandDigest: "d".repeat(64),
          outcome: { changedCount: 1 },
        });
      }
      return fetchWithAdmission(path, init);
    }),
  );
  const view = render(<MetadataHierarchyEditor {...props} />);
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  fireEvent.click(screen.getByLabelText("Include A in Alternate"));
  fireEvent.click(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  );
  await screen.findByRole("heading", {
    name: "Hierarchy change awaiting confirmation",
  });
  const current = (
    <MetadataHierarchyEditor
      {...props}
      metadataRevision={47}
      memberships={[{ memberId: "A", status: "Active" }]}
    />
  );
  view.rerender(current);
  expect(screen.getByText(/1 pending changes/)).toBeVisible();
  expect(changed).not.toHaveBeenCalled();
  view.unmount();
  render(current);
  const check = await screen.findByRole("button", {
    name: "Check original hierarchy receipt",
  });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  expect(screen.getByText(/1 pending changes/)).toBeVisible();
  expect(unsavedWorkSnapshot().some((item) => item.retainedOperation)).toBe(
    true,
  );
  expect(changed).not.toHaveBeenCalled();
  fireEvent.click(check);
  await screen.findByText("The original hierarchy change was recorded.");
  await waitFor(() => expect(unsavedWorkSnapshot()).toHaveLength(0));
  expect(changed).toHaveBeenCalledOnce();
  expect(admissions).toBe(1);
  expect(writes).toHaveLength(1);
  expect(writes[0].program.arguments.members).toEqual([
    { memberId: "A", status: "Active" },
  ]);
  expect(receipts.map((call) => call.program.arguments)).toEqual([
    { operationId: writes[0].idempotencyKey },
  ]);
});

it("presents a broad set of isolated roots once with one tree keyboard entry", async () => {
  const { fetcher } = mockReads([
    { ...trees[0], membershipMode: "all_active" },
  ]);
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (url, init) => {
    if (
      JSON.parse(String(init.body)).program.function ===
      "metadata.relationship.list"
    )
      return response({
        hierarchyId: "H_DEFAULT",
        metadataRevision: 46,
        rows: [],
        nextCursor: null,
      });
    return original(url, init);
  });
  const roots = Array.from({ length: 512 }, (_, i) => ({
    member_id: `Root${String(i).padStart(4, "0")}`,
    name: `Root${String(i).padStart(4, "0")}`,
    status: "Active",
  }));
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={roots}
      metadataRevision={46}
      mode="tree"
      onChanged={async () => {}}
    />,
  );
  const tree = await screen.findByRole("tree", { name: "Hierarchy" });
  const nodes = within(tree).getAllByRole("treeitem");
  console.info(
    "Root presentation",
    JSON.stringify({
      roots: nodes.length,
      duplicateCards: document.querySelectorAll(".hierarchy-member-card")
        .length,
      treeTabEntries: tree.querySelectorAll('[tabindex="0"]').length,
    }),
  );
  expect(nodes).toHaveLength(512);
  expect(document.querySelectorAll(".hierarchy-member-card")).toHaveLength(0);
  expect(tree.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  nodes[0].focus();
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(nodes.at(-1)).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  expect(
    screen.getByLabelText("Selected metadata properties"),
  ).toHaveTextContent("Root0511");
});

it("selects an explicit isolated root by keyboard and drags its tree node to the exact preview", async () => {
  const { calls } = mockReads();
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="tree"
      onChanged={async () => {}}
    />,
  );
  const source = await screen.findByRole("treeitem", {
    name: "Select Isolated in hierarchy",
  });
  source.focus();
  fireEvent.keyDown(source, { key: "Enter" });
  expect(
    screen.getByLabelText("Selected metadata properties"),
  ).toHaveTextContent("Isolated");
  const target = screen.getByRole("treeitem", {
    name: "Select Root in hierarchy",
  });
  fireEvent.dragStart(source.querySelector(".hierarchy-tree-node")!);
  fireEvent.dragOver(target.querySelector(".hierarchy-tree-node")!);
  fireEvent.drop(target.querySelector(".hierarchy-tree-node")!);
  await screen.findByRole("heading", { name: "Change preview" });
  expect(
    calls.filter(
      (c) => c.program?.function === "metadata.hierarchy.relationships.preview",
    ),
  ).toHaveLength(1);
  const preview = calls.find(
    (c) => c.program?.function === "metadata.hierarchy.relationships.preview",
  )!;
  expect(preview.program.arguments).toMatchObject({
    dimensionId: "Account",
    hierarchyId: "H_DEFAULT",
    expectedMetadataRevision: 46,
    expectedHierarchyStateToken: trees[0].stateToken,
    changes: [
      { action: "Create", parentMemberId: "Root", childMemberId: "Isolated" },
    ],
  });
  expect(
    calls.some(
      (c) => c.program?.function === "metadata.hierarchy.relationships.apply",
    ),
  ).toBe(false);
});

it("does not call a member a hierarchy root before current membership and placement reads succeed", async () => {
  const { fetcher } = mockReads();
  const original = fetcher.getMockImplementation()!;
  let finish!: (value: Response) => void;
  fetcher.mockImplementation(async (url, init) => {
    if (
      JSON.parse(String(init.body)).program.function ===
      "metadata.relationship.list"
    )
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return original(url, init);
  });
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      selectedMemberId="Isolated"
      metadataRevision={46}
      mode="tree"
      onChanged={async () => {}}
    />,
  );
  const pane = screen.getByLabelText("Selected metadata properties");
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(pane).toHaveTextContent("Loading hierarchy placement…");
  expect(pane).not.toHaveTextContent("Hierarchy root");
  await act(async () =>
    finish(
      new Response(JSON.stringify({ code: "READ_UNAVAILABLE" }), {
        status: 503,
      }),
    ),
  );
  await waitFor(() =>
    expect(pane).toHaveTextContent("Hierarchy placement unavailable."),
  );
  expect(pane).not.toHaveTextContent("Hierarchy root");
});

it("identifies a selected member outside explicit membership without turning it into a root", async () => {
  mockReads();
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      selectedMemberId="Outside"
      metadataRevision={46}
      mode="tree"
      onChanged={async () => {}}
    />,
  );
  const pane = screen.getByLabelText("Selected metadata properties");
  await waitFor(() =>
    expect(pane).toHaveTextContent("Not included in this hierarchy."),
  );
  expect(pane).toHaveTextContent("Outside");
  expect(pane).not.toHaveTextContent("Hierarchy root");
  expect(
    screen.queryByRole("treeitem", { name: "Select Outside in hierarchy" }),
  ).toBeNull();
});

it("keeps a committed build loading through parent and graph reads before enabling another hierarchy action", async () => {
  const { calls, fetcher } = mockReads();
  const original = fetcher.getMockImplementation()!;
  let finishParent!: () => void;
  let finishGraph!: () => void;
  let holdGraph = false;
  const changed = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishParent = resolve;
      }),
  );
  fetcher.mockImplementation(async (url, init) => {
    const fn = JSON.parse(String(init.body)).program.function;
    if (holdGraph && fn === "metadata.relationship.list")
      return new Promise<Response>((resolve) => {
        finishGraph = async () => resolve(await original(url, init));
      });
    return original(url, init);
  });
  render(
    <MetadataRelationships
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members}
      metadataRevision={46}
      mode="tree"
      selectedMemberId="Isolated"
      onChanged={changed}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled(),
  );
  holdGraph = true;
  fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(screen.getByText("Loading hierarchy members…")).toBeVisible();
  expect(
    screen.queryByText(/Hierarchy members unavailable/),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Build hierarchy" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "Add placement…" })).toBeDisabled();
  expect(
    screen.getByRole("group", { name: "Metadata Tree View" }),
  ).toHaveAttribute("aria-busy", "true");
  expect(
    screen.queryByRole("tree", { name: "Hierarchy" }),
  ).not.toBeInTheDocument();
  await act(async () => finishParent());
  await waitFor(() => expect(finishGraph).toBeTypeOf("function"));
  expect(screen.getByText("Loading hierarchy members…")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Build hierarchy" }),
  ).toBeDisabled();
  await act(async () => finishGraph());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled(),
  );
  expect(screen.getByRole("tree", { name: "Hierarchy" })).toBeVisible();
  expect(
    screen.getByRole("group", { name: "Metadata Tree View" }),
  ).toHaveAttribute("aria-busy", "false");
  expect(
    calls.filter((c) => c.program.function === "metadata.hierarchy.build"),
  ).toHaveLength(1);
});

it.each(["parent", "graph"])(
  "ends post-build loading on a failed %s read without replaying the build",
  async (failedStage) => {
    const { calls, fetcher } = mockReads();
    const original = fetcher.getMockImplementation()!;
    let fail = false;
    const changed = vi.fn(async () => {
      fail = true;
      if (failedStage === "parent") throw new Error("Model unavailable");
    });
    fetcher.mockImplementation(async (url, init) => {
      if (
        fail &&
        JSON.parse(String(init.body)).program.function ===
          "metadata.relationship.list"
      )
        return Response.json(
          {
            code: "READ_UNAVAILABLE",
            message: "Current hierarchy read failed",
          },
          { status: 503 },
        );
      return original(url, init);
    });
    render(
      <MetadataRelationships
        app={app}
        catalog={catalog}
        dimensionId="Account"
        members={members}
        metadataRevision={46}
        mode="tree"
        onChanged={changed}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Build hierarchy" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
    await screen.findByRole("alert");
    expect(screen.getByText(/Hierarchy members unavailable/)).toBeVisible();
    expect(
      screen.queryByText("Loading hierarchy members…"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("tree", { name: "Hierarchy" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Metadata Tree View" }),
    ).toHaveAttribute("aria-busy", "false");
    expect(
      calls.filter((c) => c.program.function === "metadata.hierarchy.build"),
    ).toHaveLength(1);
    fail = false;
    changed.mockImplementation(async () => {});
    fireEvent.click(
      screen.getByRole("button", { name: "Retry hierarchy read" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Build hierarchy" }),
      ).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("tree", { name: "Hierarchy" })).toBeVisible();
    expect(
      calls.filter((c) => c.program.function === "metadata.hierarchy.build"),
    ).toHaveLength(1);
  },
);

it.each(["resolve", "reject"])(
  "ignores a previous hierarchy's parent refresh when it later %ss",
  async (outcome) => {
    const { calls } = mockReads();
    let finish!: () => void;
    const changed = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = () =>
            outcome === "resolve"
              ? resolve()
              : reject(new Error("Old hierarchy read failed"));
        }),
    );
    const props = {
      app,
      catalog,
      dimensionId: "Account",
      members,
      metadataRevision: 46,
      mode: "tree" as const,
      onChanged: changed,
    };
    const view = render(
      <MetadataRelationships {...props} hierarchyId="H_DEFAULT" />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Build hierarchy" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    view.rerender(<MetadataRelationships {...props} hierarchyId="H_ALT" />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Build hierarchy" }),
      ).toBeEnabled(),
    );
    const reads = calls.length;
    await act(async () => finish());
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Metadata Tree View" }),
    ).toHaveAttribute("aria-busy", "false");
    expect(calls).toHaveLength(reads);
  },
);

it("does not let a read started before build confirmation republish its hierarchy snapshot", async () => {
  const { calls, fetcher } = mockReads();
  const original = fetcher.getMockImplementation()!;
  let finishBuild!: () => void;
  let finishOldRead!: () => void;
  let finishParent!: () => void;
  let holdReads = true;
  let revision = 46;
  const changed = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishParent = resolve;
      }),
  );
  fetcher.mockImplementation(async (url, init) => {
    const body = JSON.parse(String(init.body));
    const fn = body.program.function;
    if (fn === "metadata.hierarchy.build")
      return new Promise<Response>((resolve) => {
        finishBuild = async () => resolve(await original(url, init));
      });
    const readRevision = revision;
    const read = async () => {
      const source = await original(url, init);
      const value = await source.json();
      if (readRevision === 47) value.result.metadataRevision = 47;
      return Response.json(value);
    };
    if (holdReads && revision === 47 && fn === "metadata.relationship.list")
      return new Promise<Response>((resolve) => {
        finishOldRead = async () => resolve(await read());
      });
    return read();
  });
  const props = {
    app,
    catalog,
    dimensionId: "Account",
    members,
    mode: "tree" as const,
    onChanged: changed,
  };
  const view = render(
    <MetadataRelationships {...props} metadataRevision={46} />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Build hierarchy" }));
  await waitFor(() => expect(finishBuild).toBeTypeOf("function"));
  revision = 47;
  view.rerender(<MetadataRelationships {...props} metadataRevision={47} />);
  await waitFor(() => expect(finishOldRead).toBeTypeOf("function"));
  await act(async () => finishBuild());
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  await act(async () => finishOldRead());
  expect(screen.getByText("Loading hierarchy members…")).toBeVisible();
  expect(
    screen.queryByRole("tree", { name: "Hierarchy" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Build hierarchy" }),
  ).toBeDisabled();
  holdReads = false;
  await act(async () => finishParent());
  await waitFor(() =>
    expect(screen.getByRole("tree", { name: "Hierarchy" })).toBeVisible(),
  );
  expect(
    screen.queryByText("Loading hierarchy members…"),
  ).not.toBeInTheDocument();
  expect(
    calls.filter((c) => c.program.function === "metadata.hierarchy.build"),
  ).toHaveLength(1);
});
