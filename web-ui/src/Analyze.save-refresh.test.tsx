import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Analyze } from "./Analyze";
import { operationAdmissionResponse } from "./test-setup";
import { discardUnsavedWork, unsavedWorkSnapshot } from "./unsaved-work";

afterEach(() => {
  vi.unstubAllGlobals();
  discardUnsavedWork();
});

async function setup(mode: string) {
  let holdPoint = false;
  let releasePoint: (() => void) | undefined;
  let heldSignal: AbortSignal | undefined;
  const coordinate = { Account: "Revenue", Period: "February" };
  const firstCoordinate = { ...coordinate, Period: "January" };
  let failGrid = false,
    shortGrid = false,
    mixedSnapshot = false;
  let amount = "117.12500001",
    revision = 2;
  const digest = "a".repeat(64);
  const definition = {
    format: "openepm-cube-view-v1",
    viewId: "forecast",
    name: "Forecast",
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision: 2,
      dimensions: Object.entries(coordinate).map(([dimensionId, memberId]) => ({
        dimensionId,
        include:
          dimensionId === "Period"
            ? { kind: "members", memberIds: ["January", "February"] }
            : { kind: "member", memberId },
        exclude: null,
      })),
    },
    layout: {
      rows: ["Account"],
      columns: ["Period"],
      pages: [],
      filters: [],
    },
    dataSource: { kind: "raw", resultKey: null },
    suppression: { missing: false, zero: false },
    pageSize: 1,
  };
  const requests: Array<{
    path: string;
    program?: { function: string; arguments: any };
  }> = [];
  const response = (result: unknown) => Response.json({ result });
  const fetch = vi.fn(async (input, init) => {
    const path = String(input),
      body = JSON.parse(String(init?.body));
    requests.push({ path, program: body.program });
    if (path === "/api/operation-admission")
      return operationAdmissionResponse();
    if (path === "/api/preview")
      return Response.json({
        previewToken: "save-refresh-preview",
        programDigest: digest,
        revisionVector: { data_revision: 2 },
      });
    if (path === "/api/submit") {
      expect(body.program.arguments.mutations[0].expectedChangeId).toBe(
        "original",
      );
      amount = body.program.arguments.mutations[0].value.decimal;
      revision = 3;
      return Response.json({ jobId: "b".repeat(32), status: "ready" });
    }
    if (path === "/api/job")
      return Response.json({
        job_id: "b".repeat(32),
        status: "published",
        receipt_revision: 3,
      });
    const { function: fn, arguments: args } = body.program;
    if (fn === "metadata.dimension.list")
      return response({
        rows: Object.keys(coordinate).map((id) => ({
          dimension_id: id,
          name: id,
          model_role: id,
          status: "Active",
        })),
        metadataRevision: 2,
        nextAfterDimensionId: null,
      });
    if (fn === "metadata.member.list") {
      const id = coordinate[args.dimension as keyof typeof coordinate];
      return response({
        rows: (args.dimension === "Period"
          ? ["January", "February"]
          : [id]
        ).map((member) => ({
          member_id: member,
          name: member,
          status: "Active",
        })),
        metadataRevision: 2,
        nextAfterMemberId: null,
      });
    }
    if (fn === "grid.definition.read")
      return response({
        gridId: "forecast",
        name: "Forecast",
        stateToken: digest,
        canonicalDigest: digest,
        definition,
        metadataRevision: 2,
      });
    if (fn === "facts.cell.editability.read")
      return response({
        editable: true,
        reasonCode: "RAW_INPUT_EDITABLE",
        message: "Editable",
      });
    if (
      (fn === "facts.cube.scan" && args.limit !== 2) ||
      fn === "facts.cube.resolved.read"
    ) {
      if (failGrid) throw new Error("Temporary grid connection failure");
    }
    if (fn === "facts.cube.scan") {
      if (args.cursor) expect(args.cursor).toBe(`page-two-${revision}`);
      const second = args.limit === 2 || Boolean(args.cursor);
      if (args.limit === 2 && holdPoint) {
        heldSignal = init.signal;
        await new Promise<void>((resolve) => {
          releasePoint = resolve;
        });
      }
      return response({
        rows: [
          {
            members: second ? coordinate : firstCoordinate,
            kind: "numeric",
            amount: second ? amount : "10.00000000",
            numericChangeId: second
              ? revision === 2
                ? "original"
                : "saved"
              : "first",
            textChangeId: "",
          },
        ],
        nextCursor: second || shortGrid ? null : `page-two-${revision}`,
        snapshotRevision: revision + (mixedSnapshot && args.cursor ? 1 : 0),
      });
    }
    if (fn === "facts.cube.resolved.read") {
      const value = {
        present: true,
        value: amount,
        unit: "amount",
        origin: "input",
        currentness: "current",
        resultStateToken: null,
      };
      return response({
        ...(mode.startsWith("canonical")
          ? {
              format: "openepm-cube-view-read-v1",
              complete: true,
              dataSource: args.view.dataSource,
              readPolicy: args.readPolicy,
            }
          : {}),
        rows: (shortGrid
          ? [firstCoordinate]
          : [firstCoordinate, coordinate]
        ).map((members) => {
          const cellValue = {
            ...value,
            value: members.Period === "January" ? "10.00000000" : amount,
          };
          return mode.startsWith("canonical")
            ? { members, values: { raw: [cellValue] } }
            : {
                members,
                ...cellValue,
                resultUnit: "amount",
                lineage: [],
              };
        }),
        snapshot: { commitRevision: revision },
        stages: [],
        presentation: {
          rowCount: shortGrid ? 1 : 2,
          pageSize: 1,
          suppression: { missing: false, zero: false },
          memberOrder: {
            Account: ["Revenue"],
            Period: ["January", "February"],
          },
        },
      });
    }
    throw new Error(`Unexpected ${fn}`);
  });
  vi.stubGlobal("fetch", fetch);
  const element = (
    <Analyze
      app={{
        workspaceId: "save",
        applicationId: "model",
        name: "Model",
        status: "Active",
      }}
      index={0}
      subject="planner"
      catalog={{
        applicationAccess: { role: "Editor", workspaceAdministrator: false },
        enabledCapabilities: [],
        revisions: {
          metadata: 2,
          data: 2,
          policy: 0,
          security: 0,
          commit: 2,
        },
        functions: {
          "metadata.dimension.list": {},
          "metadata.member.list": {},
          "grid.definition.read": {},
          "facts.cube.scan": {},
          "facts.numeric.batch": {},
          "facts.cell.editability.read": {},
          ...(mode !== "stored"
            ? {
                "facts.cube.resolved.read": mode.startsWith("canonical")
                  ? { canonicalViewRead: "openepm-cube-view-read-v1" }
                  : {},
              }
            : {}),
        },
      }}
      targetViewId={mode === "stored" ? undefined : "forecast"}
      targetViewDigest={digest}
      targetAnalyticalRead={{
        semantics: mode.endsWith("own") ? "own" : "stored",
      }}
    />
  );
  const rendered = render(element);
  if (mode === "stored") {
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Rows")).toContainHTML("Account"),
    );
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Account" },
    });
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "Period" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  }
  return {
    requests,
    mixedSnapshot: (value: boolean) => {
      mixedSnapshot = value;
    },
    changeApplication: () =>
      rendered.rerender(
        <Analyze
          {...element.props}
          app={{ ...element.props.app, applicationId: "another-model" }}
        />,
      ),
    holdPoint: () => {
      holdPoint = true;
    },
    releasePoint: () => {
      expect(heldSignal?.aborted).toBe(true);
      releasePoint?.();
      holdPoint = false;
    },
    fail: (value: boolean) => {
      failGrid = value;
    },
    shrink: () => {
      shortGrid = true;
    },
  };
}

async function nextPage() {
  await screen.findByRole("button", { name: /10\.00000000$/ });
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("button", { name: /117\.12500001$/ });
}

it.each(["stored", "resolved-own", "canonical-own", "canonical-stored"])(
  "keeps a confirmed save on the same later %s page and refreshes its inspector without another write",
  async (mode) => {
    const { requests } = await setup(mode);
    await nextPage();
    const cell = await screen.findByRole("button", { name: /117\.12500001$/ });
    fireEvent.click(cell);
    const value = await screen.findByLabelText("Value");
    await waitFor(() => expect(value).toBeEnabled());
    fireEvent.change(value, { target: { value: "125.50000002" } });
    const save = screen.getByRole("button", { name: "Save changes" });
    await waitFor(() => expect(save).toBeEnabled());
    act(() => save.focus());
    fireEvent.click(save);
    await screen.findByText(/Changes submitted/);
    fireEvent.click(screen.getByText("Save details"));
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh save status" }),
    );
    await screen.findByText("Changes saved.");
    await screen.findByRole("button", { name: /125\.50000002$/ });
    await waitFor(() =>
      expect(screen.getByLabelText("Current cell details")).toHaveTextContent(
        "125.50000002",
      ),
    );
    await waitFor(() => expect(value).toBeEnabled());
    expect(value).toHaveValue("125.50000002");
    expect(unsavedWorkSnapshot()).not.toContainEqual(
      expect.objectContaining({
        label: "Unsaved grid writeback or definition",
      }),
    );
    expect(requests.filter((x) => x.path === "/api/submit")).toHaveLength(1);
    const grids = requests.filter(
      (x) =>
        x.program?.function ===
          (mode === "stored"
            ? "facts.cube.scan"
            : "facts.cube.resolved.read") && x.program?.arguments.limit !== 2,
    );
    expect(grids).toHaveLength(mode === "stored" ? 4 : 2);
    if (mode === "stored") {
      expect(grids.map((x) => x.program?.arguments.cursor)).toEqual([
        undefined,
        "page-two-2",
        undefined,
        "page-two-3",
      ]);
    } else expect(grids[1].program).toEqual(grids[0].program);
    expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(
      requests.filter(
        (x) =>
          x.program?.function === "facts.cube.scan" &&
          x.program.arguments.limit === 2,
      ),
    ).toHaveLength(2);
  },
);

it.each(["stored", "resolved-own", "canonical-own", "canonical-stored"])(
  "recovers the current %s page after a failed refresh and clamps a shorter result",
  async (mode) => {
    const fixture = await setup(mode);
    await nextPage();
    const refresh = () =>
      fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    refresh();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh data" }),
      ).toBeEnabled(),
    );
    expect(
      screen.getByRole("button", { name: /117\.12500001$/ }),
    ).toBeVisible();
    fixture.fail(true);
    refresh();
    await screen.findByText("Temporary grid connection failure");
    expect(
      screen.queryByRole("button", { name: /117\.12500001$/ }),
    ).not.toBeInTheDocument();
    fixture.fail(false);
    refresh();
    await screen.findByRole("button", { name: /117\.12500001$/ });
    expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
    fixture.shrink();
    refresh();
    await screen.findByRole("button", { name: /10\.00000000$/ });
    expect(
      screen.queryByRole("button", { name: /117\.12500001$/ }),
    ).not.toBeInTheDocument();
    expect(
      fixture.requests.filter((x) => x.path === "/api/submit"),
    ).toHaveLength(0);
  },
);

it("does not reopen an inspector from a delayed point read after its grid refresh failed", async () => {
  const fixture = await setup("canonical-stored");
  await nextPage();
  fireEvent.click(screen.getByRole("button", { name: /117\.12500001$/ }));
  await waitFor(() => expect(screen.getByLabelText("Value")).toBeEnabled());
  fixture.holdPoint();
  fixture.fail(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  // A point read starts before the pending grid request rejects.
  fireEvent.click(screen.getByRole("button", { name: /117\.12500001$/ }));
  await screen.findByText("Temporary grid connection failure");
  await act(async () => fixture.releasePoint());
  expect(
    screen.queryByRole("complementary", { name: "Cell details" }),
  ).not.toBeInTheDocument();
  fixture.fail(false);
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await screen.findByRole("button", { name: /117\.12500001$/ });
  expect(
    screen.queryByRole("complementary", { name: "Cell details" }),
  ).not.toBeInTheDocument();
});

it("drops a failed refresh position when the application changes", async () => {
  const fixture = await setup("canonical-stored");
  await nextPage();
  fixture.fail(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await screen.findByText("Temporary grid connection failure");
  fixture.fail(false);
  fixture.changeApplication();
  await screen.findByRole("button", { name: /10\.00000000$/ });
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Refresh data" })).toBeEnabled(),
  );
  expect(screen.getByRole("button", { name: /10\.00000000$/ })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /117\.12500001$/ }),
  ).not.toBeInTheDocument();
});

it("rejects a fresh cursor chain that changes snapshot while restoring the page", async () => {
  const fixture = await setup("stored");
  await nextPage();
  fixture.mixedSnapshot(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await screen.findByText(
    "The refreshed grid pages did not share one snapshot.",
  );
  expect(
    screen.queryByRole("button", { name: /117\.12500001$/ }),
  ).not.toBeInTheDocument();
  fixture.mixedSnapshot(false);
  fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
  await screen.findByRole("button", { name: /117\.12500001$/ });
  expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
});
