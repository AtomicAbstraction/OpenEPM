import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Analyze } from "./Analyze";
import { operationAdmissionResponse } from "./test-setup";
import { discardUnsavedWork } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";
import { canonicalProgramDigest } from "./canonical-program-digest";

afterEach(() => {
  vi.unstubAllGlobals();
  discardUnsavedWork();
});

function fixture(
  options: {
    group?: boolean;
    writer?: boolean;
    conflict?: boolean;
    holdDiscovery?: boolean;
    currentRead?: boolean;
    refreshMetadata?: boolean;
    saveName?: string;
    invalidIdentity?: "token" | "view" | "request" | "revision";
  } = {},
) {
  const original = {
    format: "openepm-cube-view-v1",
    viewId: "operating",
    name: "Operating children",
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision: 15,
      dimensions: [
        {
          dimensionId: "Account",
          include: {
            kind: "inline_expression",
            expressionFormat: "openepm-member-list-expression-v1",
            expression: {
              kind: "navigation",
              scope: "hierarchy",
              hierarchyId: "operating",
              operation: "children",
              anchor: { memberId: "Operating", pathRelationshipIds: [] },
              allParents: false,
              includeSelf: false,
            },
          },
          exclude: { kind: "members", memberIds: ["Excluded"] },
        },
        {
          dimensionId: "Scenario",
          include: { kind: "members", memberIds: ["Forecast", "Plan"] },
          exclude: null,
        },
      ],
    },
    layout: {
      rows: ["Account"],
      columns: ["Scenario"],
      pages: [],
      filters: [],
    },
    dataSource: { kind: "raw", resultKey: null },
    suppression: { missing: true, zero: false },
    pageSize: 23,
  };
  let grid = {
    gridId: original.viewId,
    name: original.name,
    definition: structuredClone(original),
    metadataRevision: 15,
    stateToken: "a".repeat(64),
    canonicalDigest: "a".repeat(64),
  };
  const requests: Array<{ path: string; body: any }> = [];
  let cachedMetadata = 16;
  let releaseDiscovery: (() => void) | null = null;
  const response = (result: unknown) => Response.json({ result });
  const error = (code: string) =>
    Response.json({ code, message: code }, { status: 409 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const path = String(url),
        body = JSON.parse(String(init?.body));
      requests.push({ path, body });
      if (path === "/api/operation-admission")
        return operationAdmissionResponse();
      const { function: fn, arguments: args } = body.program;
      if (fn === "metadata.dimension.list")
        return response({
          rows: ["Account", "Scenario"].map((id) => ({
            dimension_id: id,
            name: id,
            model_role: id,
            status: "Active",
          })),
          metadataRevision: cachedMetadata,
          nextAfterDimensionId: null,
        });
      if (fn === "metadata.member.list")
        return response({
          rows: (args.dimension === "Account"
            ? ["Operating", "Account", "Excluded"]
            : ["Forecast", "Plan"]
          ).map((id) => ({ member_id: id, name: id, status: "Active" })),
          metadataRevision: cachedMetadata,
          nextAfterMemberId: null,
        });
      if (fn === "grid.definition.read") return response(grid);
      if (fn === "grid.definition.list") {
        const current = () =>
          response({
            grids: [grid],
            nextAfterGridId: null,
            collectionToken: "c".repeat(64),
          });
        if (options.holdDiscovery && grid.metadataRevision === 16)
          return new Promise<Response>((resolve) => {
            releaseDiscovery = () => resolve(current());
          });
        return current();
      }
      if (fn === "grid.definition.save") {
        expect(options.writer).not.toBe(false);
        expect(args.expectedMetadataRevision).toBe(16);
        expect(args.expectedStateToken).toBe("a".repeat(64));
        expect(args.definition).toEqual({
          ...original,
          name: options.saveName ?? original.name,
          selection: { ...original.selection, metadataRevision: 16 },
        });
        if (options.conflict) return error("SAVED_GRID_STATE_CONFLICT");
        grid = {
          ...grid,
          name: args.definition.name,
          definition: structuredClone(args.definition),
          metadataRevision: 16,
          stateToken: "b".repeat(64),
          canonicalDigest: "b".repeat(64),
        };
        return response(grid);
      }
      if (fn === "facts.cube.resolved.read") {
        const reference = args.format === "openepm-saved-view-read-v1";
        if (reference) {
          expect(options.currentRead).toBe(true);
          expect(args.gridId).toBe(grid.gridId);
          expect(args.expectedStateToken).toBe(grid.stateToken);
          expect(args).not.toHaveProperty("view");
        } else if (args.view.selection.metadataRevision !== 16)
          return error("CUBE_SELECTION_METADATA_STALE");
        if (options.group && !reference)
          expect(args.view).toEqual(grid.definition);
        return response({
          format: args.format,
          ...(reference
            ? {
                viewDigest:
                  options.invalidIdentity === "view"
                    ? "d".repeat(64)
                    : grid.canonicalDigest,
                requestDigest:
                  options.invalidIdentity === "request"
                    ? "d".repeat(64)
                    : await canonicalProgramDigest(args, true),
                savedView: {
                  gridId: grid.gridId,
                  canonicalDigest: grid.canonicalDigest,
                  stateToken:
                    options.invalidIdentity === "token"
                      ? "d".repeat(64)
                      : grid.stateToken,
                },
              }
            : {}),
          complete: true,
          snapshot: {
            commitRevision: 20,
            metadataRevision: options.invalidIdentity === "revision" ? 15 : 17,
          },
          dataSource: grid.definition.dataSource,
          readPolicy: args.readPolicy,
          rows: [
            {
              members: { Account: "Account", Scenario: "Plan" },
              values: {
                raw: [
                  {
                    present: true,
                    value: "123.45678901",
                    unit: "amount",
                    origin: "input",
                    currentness: "current",
                  },
                ],
              },
            },
          ],
          presentation: {
            rowCount: 1,
            pageSize: 23,
            suppression: original.suppression,
            memberOrder: { Account: ["Account"], Scenario: ["Plan"] },
          },
        });
      }
      throw new Error("Unexpected fixture call: " + fn);
    }),
  );
  const catalog: ApplicationCatalog = {
    applicationAccess: {
      role: "Editor",
      workspaceAdministrator: false,
      subjectId: "author",
      issuer: "issuer",
      ...(options.group
        ? { authorizationModel: "group_assignments" as const }
        : {}),
    },
    revisions: { metadata: 16, data: 1, policy: 1, security: 1, commit: 20 },
    enabledCapabilities: [],
    functions: {
      "metadata.dimension.list": {},
      "metadata.member.list": {},
      "grid.definition.list": {},
      "grid.definition.read": {},
      ...(options.writer === false ? {} : { "grid.definition.save": {} }),
      "facts.cube.resolved.read": {
        canonicalViewRead: "openepm-cube-view-read-v1",
        ...(options.currentRead
          ? { currentSavedViewRead: "openepm-saved-view-read-v1" }
          : {}),
      },
    },
  };
  const refresh = vi.fn(async () => {
    cachedMetadata = 17;
    const fresh = {
      ...catalog,
      revisions: { ...catalog.revisions, metadata: 17 },
    };
    rendered.rerender(component(fresh));
    return fresh;
  });
  const component = (currentCatalog: ApplicationCatalog) => (
    <Analyze
      app={{
        workspaceId: "model-version",
        applicationId: "owned",
        name: "Owned",
        status: "Active",
      }}
      index={0}
      subject="author"
      catalog={currentCatalog}
      targetViewId="operating"
      onRefreshCatalog={options.refreshMetadata ? refresh : undefined}
    />
  );
  const rendered = render(component(catalog));
  return {
    requests,
    original,
    refresh,
    grid: () => grid,
    discoveryPending: () => Boolean(releaseDiscovery),
    releaseDiscovery: () => releaseDiscovery?.(),
  };
}

it("refreshes older labels and resumes the same reference when a read observes newer metadata", async () => {
  const f = fixture({
    currentRead: true,
    writer: false,
    refreshMetadata: true,
  });
  await screen.findByRole("button", { name: /123\.45678901$/ });
  expect(f.refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("heading", { name: "Model changed" })).toBeNull();
  expect(screen.queryByText("Values unavailable")).toBeNull();
  expect(f.grid().definition).toEqual(f.original);
  const reads = f.requests.filter(
    (r) => r.body.program.function === "facts.cube.resolved.read",
  );
  expect(reads.length).toBeGreaterThanOrEqual(2);
  expect(
    reads.every(
      (r) => r.body.program.arguments.expectedStateToken === "a".repeat(64),
    ),
  ).toBe(true);
  expect(
    f.requests.filter((r) =>
      ["/api/metadata-action", "/api/operation-admission"].includes(r.path),
    ),
  ).toHaveLength(0);
});

it("saves an explicit name edit using the current model without a separate model-update save", async () => {
  const name = "Renamed operating view";
  const f = fixture({ currentRead: true, saveName: name });
  await screen.findByRole("button", { name: /123\.45678901$/ });
  fireEvent.click(document.querySelector(".saved-grid-save > summary")!);
  fireEvent.change(screen.getByLabelText("Display name", { exact: true }), {
    target: { value: name },
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await waitFor(() =>
    expect(
      f.requests.filter(
        (r) => r.body.program.function === "facts.cube.resolved.read",
      ),
    ).toHaveLength(2),
  );
  expect(
    f.requests
      .filter((r) => r.body.program.function === "facts.cube.resolved.read")
      .at(-1)?.body.program.arguments.format,
  ).toBe("openepm-saved-view-read-v1");
  fireEvent.click(screen.getByRole("button", { name: "Save view" }));
  await waitFor(() =>
    expect(
      f.requests.filter((r) => r.path === "/api/metadata-action"),
    ).toHaveLength(1),
  );
  const saved = f.requests.find((r) => r.path === "/api/metadata-action")!.body
    .program.arguments;
  expect(saved.definition.name).toBe(name);
  expect(saved.definition.selection.metadataRevision).toBe(16);
  expect(saved.expectedMetadataRevision).toBe(16);
  expect(saved.expectedStateToken).toBe("a".repeat(64));
  await waitFor(() => expect(f.grid().definition.name).toBe(name));
});

it.each([false, true])(
  "updates a stale view only by explicit save, retaining exact selectors and current group boundary (%s)",
  async (group) => {
    const f = fixture({ group });
    const update = await screen.findByRole("button", {
      name: "Update view to current model",
    });
    await waitFor(() => expect(update).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Refresh data" })).toBeNull();
    expect(
      f.requests.filter((r) => r.path === "/api/metadata-action"),
    ).toHaveLength(0);
    update.focus();
    fireEvent.click(update);
    await waitFor(() =>
      expect(
        f.requests.filter((r) => r.path === "/api/metadata-action"),
      ).toHaveLength(1),
    );
    await screen.findByRole("button", { name: /123\.45678901$/ });
    expect(document.querySelector("[data-grid-focus-status]")).toHaveFocus();
    expect(
      f.requests.filter((r) => r.path === "/api/metadata-action"),
    ).toHaveLength(1);
    expect(f.grid().definition.selection.dimensions).toEqual(
      f.original.selection.dimensions,
    );
    expect(
      screen.queryByRole("button", { name: "Update view to current model" }),
    ).toBeNull();
    const reads = f.requests.filter(
      (r) => r.body.program.function === "facts.cube.resolved.read",
    );
    expect(reads.at(-1)?.body.program.arguments.view).toEqual(
      f.grid().definition,
    );
  },
);

it("keeps consumers read-only when the saved model version is stale", async () => {
  const f = fixture({ writer: false });
  await screen.findByText(
    "A view author needs to update this saved view for the current model.",
  );
  expect(
    screen.queryByRole("button", { name: "Update view to current model" }),
  ).toBeNull();
  expect(
    f.requests.filter(
      (r) =>
        r.path === "/api/metadata-action" ||
        r.path === "/api/operation-admission",
    ),
  ).toHaveLength(0);
  expect(f.grid().metadataRevision).toBe(15);
});

it.each([false, true])(
  "reads an unchanged saved view in current metadata without an author save (%s)",
  async (group) => {
    const f = fixture({ currentRead: true, writer: false, group });
    await screen.findByRole("button", { name: /123\.45678901$/ });
    expect(screen.queryByText("Values unavailable")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Model changed" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Update view to current model" }),
    ).toBeNull();
    expect(f.grid().definition).toEqual(f.original);
    expect(f.grid().stateToken).toBe("a".repeat(64));
    expect(
      f.requests.filter((r) =>
        ["/api/metadata-action", "/api/operation-admission"].includes(r.path),
      ),
    ).toHaveLength(0);
    const reads = f.requests.filter(
      (r) => r.body.program.function === "facts.cube.resolved.read",
    );
    expect(reads).toHaveLength(1);
    expect(reads[0].body.program.arguments.format).toBe(
      "openepm-saved-view-read-v1",
    );
  },
);

it.each(["token", "view", "request", "revision"] as const)(
  "does not display a saved read with a mismatched %s identity",
  async (invalidIdentity) => {
    fixture({ currentRead: true, writer: false, invalidIdentity });
    await screen.findByText(
      "The returned read does not match the requested view and read policy.",
    );
    expect(screen.queryByRole("button", { name: /123\.45678901$/ })).toBeNull();
  },
);

it("does not take focus back after the author moves to another control during update", async () => {
  const f = fixture({ holdDiscovery: true });
  const update = await screen.findByRole("button", {
    name: "Update view to current model",
  });
  await waitFor(() => expect(update).toBeEnabled());
  update.focus();
  fireEvent.click(update);
  await waitFor(() => expect(f.discoveryPending()).toBe(true));
  const names = screen.getByRole("button", { name: "Names" });
  names.focus();
  expect(names).toHaveFocus();
  f.releaseDiscovery();
  await screen.findByRole("button", { name: /123\.45678901$/ });
  expect(names).toHaveFocus();
});

it("retains the original definition when another author changed the saved view", async () => {
  const f = fixture({ conflict: true });
  const update = await screen.findByRole("button", {
    name: "Update view to current model",
  });
  await waitFor(() => expect(update).toBeEnabled());
  fireEvent.click(update);
  await waitFor(() =>
    expect(
      f.requests.filter((r) => r.path === "/api/metadata-action"),
    ).toHaveLength(1),
  );
  await screen.findByText(/Someone updated this saved view/);
  expect(f.grid().definition).toEqual(f.original);
  expect(
    f.requests.filter((r) => r.path === "/api/metadata-action"),
  ).toHaveLength(1);
  expect(
    f.requests.some(
      (r) =>
        r.body.program.function === "facts.cube.resolved.read" &&
        r.body.program.arguments.view.selection.metadataRevision === 16,
    ),
  ).toBe(false);
});
