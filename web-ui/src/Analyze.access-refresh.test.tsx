import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Analyze } from "./Analyze";
import { canonicalProgramDigest } from "./canonical-program-digest";
import type { ApplicationCatalog } from "./types";

afterEach(() => vi.unstubAllGlobals());

async function fixture({
  revision = "security",
  initiallyVisible = false,
  staleDiscovery = false,
}: {
  revision?: "security" | "policy";
  initiallyVisible?: boolean;
  staleDiscovery?: boolean;
} = {}) {
  let changed = false;
  let denied = false;
  const token = (value: string) => value.repeat(64);
  const definition = {
    format: "openepm-cube-view-v1",
    viewId: "budget",
    name: "Budget inputs",
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision: 7,
      dimensions: [
        ["Account", "Revenue"],
        ["Period", "January"],
      ].map(([dimensionId, memberId]) => ({
        dimensionId,
        include: { kind: "member", memberId },
        exclude: null,
      })),
    },
    layout: { rows: ["Account"], columns: ["Period"], pages: [], filters: [] },
    dataSource: { kind: "raw", resultKey: null },
    suppression: { missing: false, zero: false },
    pageSize: 100,
  };
  const saved = {
    gridId: "budget",
    name: definition.name,
    definition,
    metadataRevision: 7,
    stateToken: token("a"),
    canonicalDigest: token("b"),
  };
  const calls: Array<{ function: string; arguments: any }> = [];
  const result = (value: unknown) => Response.json({ result: value });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      expect(path).toBe("/api/read");
      const { program } = JSON.parse(String(init?.body));
      calls.push(program);
      const { function: fn, arguments: args } = program;
      if (fn === "metadata.dimension.list")
        return result({
          rows: ["Account", "Period"].map((id) => ({
            dimension_id: id,
            name: id,
            model_role: id,
            status: "Active",
          })),
          metadataRevision: 7,
          hasMore: false,
          nextAfterDimensionId: null,
        });
      if (fn === "metadata.member.list") {
        expect(args.expectedMetadataRevision).toBe(7);
        expect(args.memberIds.length).toBeGreaterThan(0);
        return result({
          dimensionId: args.dimension,
          rows: args.memberIds.map((member_id: string) => ({
            member_id,
            name: `Name ${member_id}`,
            status: "Active",
          })),
          metadataRevision: 7,
          readContext: token(changed ? "d" : "c"),
          hasMore: false,
          nextAfterMemberId: null,
        });
      }
      if (fn === "grid.definition.list")
        return result({ grids: [saved], nextAfterGridId: null });
      if (fn === "grid.definition.read") return result(saved);
      if (fn === "facts.cube.resolved.read") {
        expect(args.gridId).toBe(saved.gridId);
        expect(args.expectedStateToken).toBe(saved.stateToken);
        expect(args.readPolicy).toEqual({ semantics: "stored" });
        if (denied)
          return Response.json(
            { code: "APPLICATION_ACTION_REQUIRED", message: "Read denied" },
            { status: 403 },
          );
        const visible = changed ? !initiallyVisible : initiallyVisible;
        const rows = visible
          ? [
              {
                members: { Account: "Revenue", Period: "January" },
                values: {
                  raw: [
                    {
                      present: true,
                      value: "131.51250001",
                      unit: "amount",
                      origin: "input",
                      currentness: "current",
                    },
                  ],
                },
              },
            ]
          : [];
        return result({
          format: "openepm-saved-view-read-v1",
          viewDigest: saved.canonicalDigest,
          requestDigest: await canonicalProgramDigest(args, true),
          savedView: {
            gridId: saved.gridId,
            stateToken: saved.stateToken,
            canonicalDigest: saved.canonicalDigest,
          },
          complete: true,
          snapshot: {
            metadataRevision: 7,
            policyRevision: 3,
            securityRevision: 3,
            commitRevision: 10,
            [`${revision}Revision`]: changed ? 4 : 3,
          },
          dataSource: definition.dataSource,
          readPolicy: args.readPolicy,
          rows,
          presentation: {
            rowCount: rows.length,
            pageSize: 100,
            memberOrder: { Account: ["Revenue"], Period: ["January"] },
          },
        });
      }
      throw new Error(`Unexpected read: ${fn}`);
    }),
  );
  const catalog: ApplicationCatalog = {
    applicationAccess: {
      role: "Viewer",
      workspaceAdministrator: false,
      subjectId: "reader",
      issuer: "issuer",
      authorizationModel: "group_assignments",
    },
    metadataReadContext: token("c"),
    revisions: { metadata: 7, data: 1, policy: 3, security: 3, commit: 10 },
    enabledCapabilities: [],
    functions: {
      "metadata.dimension.list": {},
      "metadata.member.list": {
        programSchema: {
          properties: { arguments: { properties: { memberIds: {} } } },
        },
      },
      "grid.definition.list": {},
      "grid.definition.read": {},
      "facts.cube.resolved.read": {
        currentSavedViewRead: "openepm-saved-view-read-v1",
      },
    },
  };
  const refresh = vi.fn(async () => {
    const fresh = staleDiscovery
      ? catalog
      : {
          ...catalog,
          revisions: { ...catalog.revisions, [revision]: 4 },
          metadataReadContext: token("d"),
        };
    view.rerender(component(fresh));
    return fresh;
  });
  const component = (current: ApplicationCatalog) => (
    <Analyze
      app={{
        workspaceId: "access",
        applicationId: "owned",
        name: "Owned",
        status: "Active",
      }}
      catalog={current}
      index={0}
      subject="reader"
      targetViewId="budget"
      onRefreshCatalog={refresh}
    />
  );
  const view = render(component(catalog));
  if (initiallyVisible)
    await screen.findByRole("button", { name: /131\.51250001$/ });
  else await screen.findByText("No values for this selection");
  return {
    refresh,
    reads: () =>
      calls.filter((call) => call.function === "facts.cube.resolved.read"),
    changeAccess: (withdraw = false) => {
      changed = true;
      denied = withdraw;
      fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    },
  };
}

it.each(["security", "policy"] as const)(
  "refreshes stale %s discovery before rereading the exact view and its labels",
  async (revision) => {
    const f = await fixture({ revision });
    f.changeAccess();
    await screen.findByRole("button", { name: /131\.51250001$/ });
    expect(
      screen.queryByRole("heading", { name: "Values unavailable" }),
    ).toBeNull();
    expect(f.refresh).toHaveBeenCalledTimes(1);
    expect(f.reads()).toHaveLength(3);
    expect(f.reads()[0].arguments).toEqual(f.reads()[2].arguments);
    expect(screen.getAllByText("Name Revenue").length).toBeGreaterThan(0);
  },
);

it("clears previously visible values when the scope is narrowed", async () => {
  const f = await fixture({ initiallyVisible: true });
  f.changeAccess();
  await screen.findByText("No values for this selection");
  expect(screen.queryByRole("button", { name: /131\.51250001$/ })).toBeNull();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(f.reads()).toHaveLength(3);
});

it("fails closed without retrying when discovery remains behind the read", async () => {
  const f = await fixture({ staleDiscovery: true });
  f.changeAccess();
  await screen.findByText(
    /The model or access changed while reading this view/,
  );
  expect(screen.queryByRole("button", { name: /131\.51250001$/ })).toBeNull();
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(f.reads()).toHaveLength(2);
});

it("does not retry a denied read or retain the previously visible values", async () => {
  const f = await fixture({ initiallyVisible: true });
  f.changeAccess(true);
  await screen.findByRole("heading", { name: "View access unavailable" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /131\.51250001$/ })).toBeNull(),
  );
  expect(f.refresh).not.toHaveBeenCalled();
  expect(f.reads()).toHaveLength(2);
});
