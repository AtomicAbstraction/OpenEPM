import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { MetadataRelationships } from "./MetadataRelationships";
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog } from "./types";
import { installOperationAdmissionFixture } from "./test-setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const app = {
  workspaceId: "fixture",
  applicationId: "one",
  name: "Planning",
  status: "Active",
};
const members = ["Total", "Reporting", "Sales"].map((id) => ({
  member_id: id,
  name: id,
  status: "Active",
}));
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    subjectId: "owner",
    issuer: "https://fixture.example",
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "metadata.relationship.list",
      "metadata.hierarchy.list",
      "metadata.hierarchy.members.list",
      "metadata.hierarchy.relationships.preview",
      "metadata.hierarchy.relationships.apply",
    ].map((fn) => [fn, {}]),
  ),
  revisions: { metadata: 7, data: 1, policy: 1, security: 1, commit: 7 },
};
const preview = {
  previewToken: "original-draft",
  hierarchyId: "H",
  graphDigest: "a".repeat(64),
  closureDigest: "b".repeat(64),
  memberCount: 3,
  edgeCount: 1,
  closureCount: 4,
  affectedPathCount: 1,
  affectedRelationshipIds: ["new-placement"],
};
const response = (result: unknown) => new Response(JSON.stringify({ result }));
function fixture(rows: unknown[] = [], revision = () => 7) {
  const pending: Array<{
    finish: (r: Response) => void;
    signal: AbortSignal | null | undefined;
  }> = [];
  let previewSignal: AbortSignal | null | undefined;
  const calls: any[] = [];
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    calls.push(body);
    switch (body.program.function) {
      case "metadata.hierarchy.list":
        return response({
          dimensionId: "Account",
          metadataRevision: revision(),
          rows: [
            {
              hierarchyId: "H",
              name: "Reporting",
              status: "Active",
              membershipMode: "all_active",
              isDefault: true,
              stateToken: "a".repeat(64),
              builtMetadataRevision: revision(),
              current: true,
            },
          ],
          hasMore: false,
          nextAfterId: null,
        });
      case "metadata.hierarchy.members.list":
        return response({
          dimensionId: "Account",
          hierarchyId: "H",
          metadataRevision: revision(),
          rows: [],
          hasMore: false,
          nextAfterId: null,
        });
      case "metadata.relationship.list":
        return response({
          hierarchyId: "H",
          rows,
          metadataRevision: revision(),
          nextCursor: null,
        });
      case "metadata.hierarchy.relationships.preview":
        previewSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          pending.push({ finish: resolve, signal: init?.signal });
        });
      default:
        throw new Error("Unexpected fixture call: " + body.program.function);
    }
  });
  vi.stubGlobal("fetch", fetcher);
  return {
    calls,
    fetcher,
    finish: (r: Response, index = pending.length - 1) =>
      pending[index].finish(r),
    pending,
    signal: () => previewSignal,
  };
}
function draft(parent: string) {
  const back = screen.queryByRole("button", {
    name: "Back to hierarchy",
  });
  if (back) fireEvent.click(back);
  const child = screen.getByRole("treeitem", {
    name: /^Select Sales in hierarchy/,
  });
  const target = screen.getByRole("treeitem", {
    name: `Select ${parent} in hierarchy`,
  });
  fireEvent.dragStart(child.querySelector(".hierarchy-tree-node")!);
  fireEvent.dragOver(target.querySelector(".hierarchy-tree-node")!);
  fireEvent.drop(target.querySelector(".hierarchy-tree-node")!);
}
it.each(["draft", "application", "authority", "revision"])(
  "does not present a late placement preview after %s changes",
  async (change) => {
    const f = fixture();
    const props = {
      app,
      catalog,
      dimensionId: "Account",
      members,
      metadataRevision: 7,
      onChanged: async () => undefined,
      mode: "tree" as const,
    };
    const view = render(<MetadataRelationships {...props} />);
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Hierarchy" }),
      ).not.toBeDisabled(),
    );
    draft("Total");
    await waitFor(() =>
      expect(
        f.calls.some((c) =>
          c.program.function.endsWith("relationships.preview"),
        ),
      ).toBe(true),
    );
    if (change === "draft") draft("Reporting");
    else
      view.rerender(
        <MetadataRelationships
          {...props}
          {...(change === "application"
            ? { app: { ...app, applicationId: "two" } }
            : change === "authority"
              ? {
                  catalog: {
                    ...catalog,
                    revisions: { ...catalog.revisions, security: 2 },
                  },
                }
              : { metadataRevision: 8 })}
        />,
      );
    expect(f.pending[0].signal?.aborted).toBe(true);
    await act(async () => {
      f.finish(response(preview), 0);
    });
    expect(
      screen.queryByRole("button", { name: "Create placement" }),
    ).toBeNull();
    expect(screen.queryByText("Change preview")).toBeNull();
    expect(
      f.calls.filter((c) => c.program.function.endsWith("relationships.apply")),
    ).toHaveLength(0);
  },
);

const journeyProps = {
  app,
  catalog,
  dimensionId: "Account",
  members,
  metadataRevision: 7,
  onChanged: async () => undefined,
  mode: "tree" as const,
};
async function ready() {
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: "Hierarchy" }),
    ).not.toBeDisabled(),
  );
}
it("keeps a newer preview and its loading state when an obsolete read fails", async () => {
  const f = fixture();
  render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  draft("Reporting");
  await waitFor(() => expect(f.pending).toHaveLength(2));
  await act(async () => {
    f.finish(
      new Response(JSON.stringify({ code: "OLD_PREVIEW_FAILURE" }), {
        status: 409,
      }),
      0,
    );
  });
  expect(screen.getByText("Preparing placement preview…")).toBeInTheDocument();
  expect(screen.queryByText(/OLD_PREVIEW_FAILURE/)).toBeNull();
  await act(async () => {
    f.finish(
      response({ ...preview, previewToken: "new-draft", edgeCount: 2 }),
      1,
    );
  });
  expect(
    screen.getByText(
      "Hierarchy after change: 2 active placements · 1 affected hierarchy path",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Create placement" }),
  ).toBeEnabled();
});
it("removes a completed preview immediately when its authority changes", async () => {
  const f = fixture();
  const view = render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  await act(async () => {
    f.finish(response(preview));
  });
  expect(
    screen.getByRole("button", { name: "Create placement" }),
  ).toBeEnabled();
  view.rerender(
    <MetadataRelationships
      {...journeyProps}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Create placement" })).toBeNull();
});
it("cancelling a new destination choice preserves the prior placement draft", async () => {
  const f = fixture([
    {
      relationship_id: "total-sales",
      dimension_id: "Account",
      hierarchy_id: "H",
      parent_member_id: "Total",
      child_member_id: "Sales",
      status: "Active",
    },
  ]);
  render(
    <MetadataRelationships
      {...journeyProps}
      selectedMemberId="Sales"
      selectedRelationshipId="total-sales"
    />,
  );
  await ready();
  expect(screen.queryByText(/This member is already placed under/)).toBeNull();
  await screen.findByRole("treeitem", { name: /^Select Sales in hierarchy/ });
  draft("Reporting");
  fireEvent.click(screen.getByRole("button", { name: "Back to hierarchy" }));
  fireEvent.click(screen.getByRole("button", { name: "Copy placement…" }));
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Continue placement change" }),
  );
  expect(
    screen.getByRole("heading", { name: "Move placement" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /Parent member: Reporting/ }),
  ).toBeInTheDocument();
  expect(
    f.calls.some((c) => c.program.function.endsWith("relationships.apply")),
  ).toBe(false);
});

it("starts creation explicitly, preserves it on Back and discards only the unsubmitted placement", async () => {
  const f = fixture();
  render(<MetadataRelationships {...journeyProps} />);
  await ready();
  expect(
    screen.queryByRole("heading", { name: "Create placement" }),
  ).toBeNull();
  expect(screen.queryByText(/^Draft:/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add placement…" }));
  expect(
    screen.getByRole("button", { name: /Child member: Choose child/ }),
  ).toHaveFocus();
  expect(
    screen.getByRole("button", { name: /Parent member: Choose parent/ }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Create placement" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to hierarchy" }));
  expect(
    screen.getByRole("button", { name: "Continue placement change" }),
  ).toHaveFocus();
  expect(
    screen.queryByRole("heading", { name: "Create placement" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Continue placement change" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Discard placement change" }),
  );
  expect(screen.getByRole("button", { name: "Add placement…" })).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Continue placement change" }),
  ).toBeNull();
  expect(
    f.calls.some((c) =>
      /relationships.(preview|apply)$/.test(c.program.function),
    ),
  ).toBe(false);
});
it("discards a pending read and cannot restore its obsolete preview", async () => {
  const f = fixture();
  render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  fireEvent.click(
    screen.getByRole("button", { name: "Discard placement change" }),
  );
  expect(f.signal()?.aborted).toBe(true);
  await act(async () => f.finish(response(preview)));
  expect(screen.queryByText("Change preview")).toBeNull();
  expect(screen.getByRole("button", { name: "Add placement…" })).toBeEnabled();
  expect(
    f.calls.some((c) => c.program.function.endsWith("relationships.apply")),
  ).toBe(false);
});
it("retains a chosen member when current hierarchy membership changes instead of substituting a default", async () => {
  fixture();
  const view = render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  view.rerender(
    <MetadataRelationships
      {...journeyProps}
      members={members.filter((m) => m.member_id !== "Sales")}
    />,
  );
  expect(
    screen.getByRole("button", { name: /Child member: Sales/ }),
  ).toBeVisible();
  expect(
    screen.getByText(/A selected member is no longer available/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Create placement" })).toBeNull();
});

it("reads a valid draft once automatically without moving focus or applying it", async () => {
  const f = fixture();
  const view = render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  const heading = screen.getByRole("heading", { name: "Create placement" });
  expect(heading).toHaveFocus();
  await waitFor(() => expect(f.pending).toHaveLength(1));
  expect(screen.queryByRole("button", { name: "Preview changes" })).toBeNull();
  view.rerender(
    <MetadataRelationships {...journeyProps} members={[...members]} />,
  );
  await act(async () => f.finish(response(preview)));
  expect(
    screen.getByRole("button", { name: "Create placement" }),
  ).toBeEnabled();
  expect(heading).toHaveFocus();
  expect(f.pending).toHaveLength(1);
  expect(
    f.calls.some((c) => c.program.function.endsWith("relationships.apply")),
  ).toBe(false);
});

it("waits for explicit retry after failure and restores usable retry or apply focus", async () => {
  const f = fixture();
  const view = render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  const failed = () =>
    new Response(JSON.stringify({ code: "PREVIEW_READ_FAILED" }), {
      status: 503,
    });
  await act(async () => f.finish(failed()));
  const retry = screen.getByRole("button", { name: "Retry preview" });
  expect(retry).toBeEnabled();
  view.rerender(
    <MetadataRelationships {...journeyProps} members={[...members]} />,
  );
  expect(f.pending).toHaveLength(1);
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(f.pending).toHaveLength(2));
  expect(retry).toBeDisabled();
  await act(async () => f.finish(failed()));
  expect(retry).toBeEnabled();
  expect(retry).toHaveFocus();
  fireEvent.click(retry);
  await waitFor(() => expect(f.pending).toHaveLength(3));
  await act(async () => f.finish(response(preview)));
  expect(
    screen.getByRole("button", { name: "Create placement" }),
  ).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Retry preview" })).toBeNull();
  const reads = f.calls.filter((c) =>
    c.program.function.endsWith("relationships.preview"),
  );
  expect(
    reads.every(
      (c) =>
        JSON.stringify(c.program.arguments) ===
        JSON.stringify(reads[0].program.arguments),
    ),
  ).toBe(true);
  expect(
    f.calls.some((c) => c.program.function.endsWith("relationships.apply")),
  ).toBe(false);
});

it("keeps deliberate focus elsewhere when an explicit retry returns", async () => {
  const f = fixture();
  render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  await act(async () => f.finish(new Response("{}", { status: 503 })));
  const retry = screen.getByRole("button", { name: "Retry preview" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(f.pending).toHaveLength(2));
  const parent = screen.getByRole("button", { name: /Parent member: Total/ });
  parent.focus();
  await act(async () => f.finish(response(preview)));
  expect(parent).toHaveFocus();
});

it("cancels a closed preview and reads the retained draft anew without reviving a late result", async () => {
  const f = fixture();
  render(<MetadataRelationships {...journeyProps} />);
  await ready();
  draft("Total");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Back to hierarchy" }));
  expect(f.pending[0].signal?.aborted).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Continue placement change" }),
  );
  await waitFor(() => expect(f.pending).toHaveLength(2));
  await act(async () => f.finish(response(preview), 0));
  expect(screen.queryByRole("button", { name: "Create placement" })).toBeNull();
  expect(screen.getByText("Preparing placement preview…")).toBeInTheDocument();
  await act(async () =>
    f.finish(response({ ...preview, previewToken: "reopened" }), 1),
  );
  expect(
    screen.getByRole("button", { name: "Create placement" }),
  ).toBeEnabled();
  const reads = f.calls.filter((c) =>
    c.program.function.endsWith("relationships.preview"),
  );
  expect(reads[1].program.arguments).toEqual(reads[0].program.arguments);
});

it("shows an existing parent when creating an additional placement", async () => {
  const f = fixture([
    {
      relationship_id: "existing",
      hierarchy_id: "H",
      dimension_id: "Account",
      parent_member_id: "Total",
      child_member_id: "Sales",
      status: "Active",
    },
  ]);
  render(<MetadataRelationships {...journeyProps} />);
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Add placement…" }));
  async function choose(field: string, member: string) {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^${field} member:`) }),
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      (
        await within(dialog).findByText(member, {
          selector: ".member-source-choice strong",
        })
      ).closest("button")!,
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Apply selection" }),
    );
  }
  await choose("Child", "Sales");
  await choose("Parent", "Reporting");
  await waitFor(() => expect(f.pending).toHaveLength(1));
  await act(async () => f.finish(response({ ...preview, edgeCount: 2 })));
  expect(screen.queryByText("No placement")).toBeNull();
  const table = screen.getByRole("table", {
    name: "Parent placements for Sales",
  });
  expect(
    within(table).getByRole("row", { name: "Total Placed Kept" }),
  ).toBeInTheDocument();
  expect(
    within(table).getByRole("row", { name: "Reporting Not placed Added" }),
  ).toBeInTheDocument();
  expect(
    f.calls.some((c) => c.program.function.endsWith("relationships.apply")),
  ).toBe(false);
});

it.each([
  "reply",
  "receipt",
  "newer selection",
  "parent remount",
  "parent remount receipt",
  "parent remount authority",
  "parent remount default hierarchy",
])(
  "selects the recorded destination after a current read through %s recovery",
  async (mode) => {
    const rows = [
      {
        relationship_id: "old",
        hierarchy_id: "H",
        dimension_id: "Account",
        parent_member_id: "Total",
        child_member_id: "Sales",
        status: "Active",
      },
    ];
    let revision = 7;
    const f = fixture(rows, () => revision);
    const delegated = globalThis.fetch;
    const writes: any[] = [];
    let refreshReads = 0;
    let destinationId = "";
    vi.stubGlobal(
      "fetch",
      async (url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)),
          fn = body.program.function;
        if (fn === "metadata.hierarchy.relationships.apply") {
          writes.push(body);
          const created = body.program.arguments.changes.find(
            (change: any) => change.action === "Create",
          );
          destinationId = created.relationshipId;
          rows.push({
            ...rows[0],
            relationship_id: destinationId,
            parent_member_id: "Reporting",
            status: "Active",
          });
          revision = 8;
          if (mode.includes("receipt"))
            throw new TypeError("Reply interrupted");
          return new Response(
            JSON.stringify({
              languageVersion: 2,
              function: fn,
              result: {
                ...preview,
                affectedRelationshipIds: [destinationId],
                edgeCount: 2,
                kind: "hierarchy.build",
                operation: "relationship.patch",
                metadataRevision: 8,
                committedRevision: 8,
                stateToken: "c".repeat(64),
              },
            }),
          );
        }
        if (fn === "application.operation.receipt.read")
          return response({
            operationId: writes[0].idempotencyKey,
            actorId: "owner",
            committedRevision: 8,
            commandDigest: "d".repeat(64),
            committedAt: "2026-12-05T12:00:00Z",
            outcome: {},
          });
        if (fn === "metadata.relationship.list" && revision >= 8)
          refreshReads++;
        if (mode === "parent remount default hierarchy" && revision >= 8) {
          if (fn === "metadata.hierarchy.list")
            return response({
              dimensionId: "Account",
              metadataRevision: revision,
              rows: [
                {
                  hierarchyId: "Other",
                  name: "Other reporting",
                  status: "Active",
                  membershipMode: "all_active",
                  isDefault: true,
                  stateToken: "e".repeat(64),
                  builtMetadataRevision: revision,
                  current: true,
                },
              ],
              hasMore: false,
              nextAfterId: null,
            });
          if (fn === "metadata.hierarchy.members.list")
            return response({
              dimensionId: "Account",
              hierarchyId: "Other",
              rows: [],
              metadataRevision: revision,
              hasMore: false,
              nextAfterId: null,
            });
          if (fn === "metadata.relationship.list")
            return response({
              hierarchyId: "Other",
              rows: rows.map((row) => ({ ...row, hierarchy_id: "Other" })),
              metadataRevision: revision,
              nextCursor: null,
            });
        }
        return delegated(url, init);
      },
    );
    installOperationAdmissionFixture();
    const selected = vi.fn();
    const access = {
      ...catalog,
      functions: {
        ...catalog.functions,
        "application.operation.receipt.read": {},
      },
    };
    let routeMember = "Reporting";
    let resumeParent!: () => void;
    let publishParent!: (value: {
      visible: boolean;
      revision: number;
      member: string | null;
    }) => void;
    const changed = vi.fn(async () => {
      if (mode.startsWith("parent remount")) {
        publishParent({ visible: false, revision, member: null });
        await new Promise<void>((resolve) => {
          resumeParent = resolve;
        });
      }
      publishParent({
        visible: true,
        revision,
        member: mode === "newer selection" ? routeMember : null,
      });
    });
    function ParentModel() {
      const [parent, setParent] = useState({
        visible: true,
        revision: 7,
        member: null as string | null,
      });
      publishParent = setParent;
      return (
        <ViewMemoryProvider identity="placement-owner">
          {parent.visible ? (
            <MetadataRelationships
              {...journeyProps}
              catalog={{
                ...access,
                applicationAccess: {
                  ...access.applicationAccess,
                  ...(mode === "parent remount authority" &&
                  parent.revision >= 8
                    ? { subjectId: "different-owner" }
                    : {}),
                },
                revisions: { ...catalog.revisions, metadata: parent.revision },
              }}
              metadataRevision={parent.revision}
              {...(parent.member !== null
                ? {
                    selectedMemberId: parent.member,
                    selectedRelationshipId: "",
                  }
                : {})}
              onChanged={changed}
              onSelectedMemberIdChange={selected}
            />
          ) : (
            <p>Loading the current parent model</p>
          )}
        </ViewMemoryProvider>
      );
    }
    render(<ParentModel />);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Add placement…" }));
    for (const [field, id] of [
      ["Child", "Sales"],
      ["Parent", "Reporting"],
    ]) {
      fireEvent.click(
        screen.getByRole("button", { name: new RegExp(`^${field} member:`) }),
      );
      const dialog = screen.getByRole("dialog");
      fireEvent.click(
        (
          await within(dialog).findByText(id, {
            selector: ".member-source-choice strong",
          })
        ).closest("button")!,
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Apply selection" }),
      );
    }
    await waitFor(() => expect(f.pending).toHaveLength(1));
    const request = f.calls.find((call) =>
      call.program.function.endsWith("relationships.preview"),
    );
    const newId = request.program.arguments.changes.find(
      (change: any) => change.action === "Create",
    ).relationshipId;
    await act(async () =>
      f.finish(
        response({
          ...preview,
          edgeCount: 2,
          affectedRelationshipIds: [newId],
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create placement" }));
    if (mode.includes("receipt")) {
      const check = await screen.findByRole("button", {
        name: "Check original placement receipt",
      });
      expect(selected).not.toHaveBeenCalledWith("Sales", newId);
      fireEvent.click(check);
    }
    if (mode.startsWith("parent remount")) {
      await waitFor(() => expect(changed).toHaveBeenCalledOnce());
      await screen.findByText("Loading the current parent model");
      await act(async () => {
        resumeParent();
      });
    }
    if (
      mode === "parent remount authority" ||
      mode === "parent remount default hierarchy"
    ) {
      await waitFor(() => expect(refreshReads).toBeGreaterThan(0));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Add placement…" }),
        ).toBeEnabled(),
      );
      if (mode === "parent remount default hierarchy")
        expect(
          screen.getByRole("combobox", { name: "Hierarchy" }),
        ).toHaveDisplayValue("Default hierarchy · Other reporting");
      expect(selected).not.toHaveBeenCalledWith("Sales", newId);
      expect(writes).toHaveLength(1);
      return;
    }
    if (mode === "newer selection") {
      await waitFor(() => expect(refreshReads).toBeGreaterThan(0));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Add placement…" }),
        ).toBeEnabled(),
      );
      expect(
        screen.getByRole("treeitem", { name: "Select Reporting in hierarchy" }),
      ).toHaveAttribute("aria-selected", "true");
      expect(selected).not.toHaveBeenCalledWith("Sales", newId);
      // Returning to the earlier route and reading a later revision must not
      // revive the superseded completion navigation.
      routeMember = "Total";
      revision = 9;
      await act(async () => changed());
      await waitFor(() => expect(refreshReads).toBeGreaterThan(1));
      expect(
        screen.getByRole("treeitem", { name: "Select Total in hierarchy" }),
      ).toHaveAttribute("aria-selected", "true");
      expect(selected).not.toHaveBeenCalledWith("Sales", newId);
      expect(writes).toHaveLength(1);
      return;
    }
    await waitFor(() => expect(selected).toHaveBeenCalledWith("Sales", newId));
    expect(
      screen.getByRole("treeitem", {
        name: "Select Sales in hierarchy under Reporting",
      }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("heading", { name: "Sales under Reporting" }),
    ).toBeInTheDocument();
    expect(refreshReads).toBeGreaterThan(0);
    expect(writes).toHaveLength(1);
    expect(writes[0].program.arguments.previewToken).toBe(preview.previewToken);
  },
);
