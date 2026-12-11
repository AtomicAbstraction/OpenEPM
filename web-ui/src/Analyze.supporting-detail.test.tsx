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

async function setup(
  mode: "stored" | "canonical" = "canonical",
  options: {
    readOnly?: boolean;
    noDetailRead?: boolean;
    kind?: "numeric" | "text";
    source?: "raw" | "combined";
  } = {},
) {
  const target = { Account: "Travel", Period: "February" };
  const first = { Account: "Travel", Period: "January" };
  const state = {
    amount: "117.12500001",
    revision: 2,
    items: null as null | { description: string; amount: string }[],
    denied: false,
  };
  const calls: { path: string; body: any }[] = [];
  const response = (result: unknown) => Response.json({ result });
  const digest = "a".repeat(64);
  const definition = {
    format: "openepm-cube-view-v1",
    viewId: "forecast",
    name: "Travel forecast",
    selection: {
      format: "openepm-cube-selection-v1",
      metadataRevision: 2,
      dimensions: [
        {
          dimensionId: "Account",
          include: { kind: "member", memberId: "Travel" },
          exclude: null,
        },
        {
          dimensionId: "Period",
          include: { kind: "members", memberIds: ["January", "February"] },
          exclude: null,
        },
      ],
    },
    layout: { rows: ["Account"], columns: ["Period"], pages: [], filters: [] },
    dataSource: { kind: options.source || "raw", resultKey: null },
    suppression: { missing: false, zero: false },
    pageSize: 1,
  };
  const row = (members: Record<string, string>) => ({
    members,
    kind: options.kind || "numeric",
    text: options.kind === "text" ? "A note" : undefined,
    amount: members.Period === "January" ? "10.00000000" : state.amount,
    numericChangeId: `change-${state.revision}`,
    textChangeId: "text-current",
  });
  const fetch = vi.fn(async (input, init) => {
    const path = String(input),
      body = JSON.parse(String(init?.body));
    calls.push({ path, body });
    if (path === "/api/operation-admission")
      return operationAdmissionResponse();
    if (path === "/api/preview")
      return Response.json({
        previewToken: "detail-exact-preview",
        programDigest: digest,
        revisionVector: { data: state.revision },
        detail: {
          coordinate: target,
          replacement: "complete_set",
          itemCount: 1,
          present: true,
          total: { type: "AmountLiteral", decimal: "40.00000000" },
        },
      });
    if (path === "/api/submit") {
      state.items = body.program.arguments.items;
      state.amount = "40.00000000";
      state.revision = 3;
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
        rows: ["Account", "Period"].map((id) => ({
          dimension_id: id,
          name: id,
          model_role: id,
          status: "Active",
        })),
        metadataRevision: 2,
        nextAfterDimensionId: null,
      });
    if (fn === "metadata.member.list")
      return response({
        rows: (args.dimension === "Account"
          ? ["Travel"]
          : ["January", "February"]
        ).map((id) => ({ member_id: id, name: id, status: "Active" })),
        metadataRevision: 2,
        nextAfterMemberId: null,
      });
    if (fn === "grid.definition.read")
      return response({
        gridId: "forecast",
        name: definition.name,
        stateToken: digest,
        canonicalDigest: digest,
        definition,
        metadataRevision: 2,
      });
    if (fn === "facts.cell.editability.read")
      return response({
        editable: !options.readOnly,
        reasonCode: "RAW_INPUT_EDITABLE",
        message: "Current input",
      });
    if (fn === "facts.cube.scan") {
      if (state.denied)
        return Response.json(
          { code: "CUBE_READ_AUTHORIZATION_STALE", error: "Access changed" },
          { status: 403 },
        );
      if (args.includeMissing)
        return response({
          rows: [row(args.members)],
          snapshotRevision: state.revision,
        });
      if (args.cursor) {
        expect(args.cursor).toBe(`page-two-${state.revision}`);
        return response({
          rows: [row(target)],
          snapshotRevision: state.revision,
          nextCursor: null,
        });
      }
      return response({
        rows: [row(first)],
        snapshotRevision: state.revision,
        nextCursor: `page-two-${state.revision}`,
      });
    }
    if (fn === "facts.export.page") {
      expect(args).toEqual({
        members: target,
        limit: 2,
        snapshotRevision: state.revision,
      });
      return response({
        rows: [
          {
            members: target,
            sourceRef: "export:travel-february",
            value: state.items
              ? {
                  type: "LineDetailLiteral",
                  items: state.items.map((x) => ({
                    description: x.description,
                    decimal: x.amount,
                  })),
                }
              : { type: "AmountLiteral", decimal: state.amount },
          },
        ],
        snapshotRevision: state.revision,
        nextCursor: null,
      });
    }
    if (fn === "facts.cube.resolved.read")
      return response({
        format: "openepm-cube-view-read-v1",
        complete: true,
        dataSource: args.view.dataSource,
        readPolicy: args.readPolicy,
        rows: [first, target].map((members) => ({
          members,
          values: {
            raw: [
              {
                present: true,
                value: row(members).amount,
                unit: "amount",
                origin: "input",
                currentness: "current",
                resultStateToken: null,
              },
            ],
          },
        })),
        snapshot: { commitRevision: state.revision },
        stages: [],
        presentation: {
          rowCount: 2,
          pageSize: 1,
          suppression: { missing: false, zero: false },
          memberOrder: { Account: ["Travel"], Period: ["January", "February"] },
        },
      });
    throw new Error(`Unexpected ${fn}`);
  });
  vi.stubGlobal("fetch", fetch);
  const catalog = {
    applicationAccess: {
      role: options.readOnly ? "Reader" : "Editor",
      workspaceAdministrator: false,
    },
    enabledCapabilities: [],
    revisions: { metadata: 2, data: 2, policy: 0, security: 0, commit: 2 },
    functions: {
      "metadata.dimension.list": {},
      "metadata.member.list": {},
      "grid.definition.read": {},
      "facts.cube.scan": {},
      "facts.cell.editability.read": {},
      ...(!options.noDetailRead ? { "facts.export.page": {} } : {}),
      ...(!options.readOnly
        ? { "facts.numeric.batch": {}, "facts.line-detail.replace": {} }
        : {}),
      ...(mode === "canonical"
        ? {
            "facts.cube.resolved.read": {
              canonicalViewRead: "openepm-cube-view-read-v1",
            },
          }
        : {}),
    },
  };
  const props = {
    app: {
      workspaceId: "detail",
      applicationId: "navigation",
      name: "Plan",
      status: "Active",
    },
    index: 0,
    subject: "planner",
    catalog,
    targetViewId: mode === "stored" ? undefined : "forecast",
    targetViewDigest: digest,
    targetAnalyticalRead: { semantics: "stored" as const },
  };
  const view = render(<Analyze {...props} />);
  if (mode === "stored") {
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Suggest layout" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Apply layout" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  }
  const next = await screen.findByRole("button", { name: "Next page" });
  fireEvent.click(next);
  const cell = await screen.findByRole("button", {
    name:
      options.kind === "text"
        ? /Period February.*A note/
        : /Period February.*117\.12500001/,
  });
  fireEvent.click(cell);
  await waitFor(() =>
    expect(
      screen.queryByText("Reading the current value…"),
    ).not.toBeInTheDocument(),
  );
  return { state, calls, view, props, cell, target };
}

it.each(["stored", "canonical"] as const)(
  "opens current detail and returns to the same %s page after exact saving",
  async (mode) => {
    const { state, calls, cell, target } = await setup(mode);
    const launch = screen.getByRole("button", {
      name: "Supporting detail",
    });
    // The point changed after its grid inspector was read. Navigation must not use that old value/token.
    state.amount = "125.00000001";
    act(() => launch.focus());
    fireEvent.click(launch);
    expect(cell).not.toBeVisible();
    const description = await screen.findByLabelText("Description");
    expect(screen.getByLabelText("Amount")).toHaveValue("125.00000001");
    expect(
      screen.queryByRole("region", { name: "Browse detail coordinates" }),
    ).not.toBeInTheDocument();
    fireEvent.change(description, { target: { value: "Travel plan" } });
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "40.00000000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
    await screen.findByText(/Proposed total: 40.00000000/);
    fireEvent.click(screen.getByRole("button", { name: "Save detail" }));
    await screen.findByText(/Changes submitted/);
    fireEvent.click(screen.getByText("Save details", { selector: "summary" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh save status" }),
    );
    await screen.findByText("Stored total: 40.00000000");
    const back = screen.getByRole("button", { name: "Back to cell" });
    act(() => back.focus());
    fireEvent.click(back);
    await waitFor(() => expect(launch).toHaveFocus());
    await screen.findByRole("button", {
      name: /Period February.*40\.00000000/,
    });
    expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(screen.getByLabelText("Current cell details")).toHaveTextContent(
      "40.00000000",
    );
    const submissions = calls.filter((x) => x.path === "/api/submit");
    expect(submissions).toHaveLength(1);
    expect(submissions[0].body.program.arguments).toEqual({
      coordinate: target,
      items: [{ description: "Travel plan", amount: "40.00000000" }],
      expectedCellChangeId: "change-2",
      expectedDetailChangeId: "",
    });
    if (mode === "stored")
      expect(
        calls
          .filter((x) => x.body.program?.arguments.cursor)
          .map((x) => x.body.program.arguments.cursor),
      ).toEqual(["page-two-2", "page-two-3"]);
  },
);

it("preserves a separate grid draft and its concurrency identity when returning without a detail save", async () => {
  const { calls } = await setup();
  const value = screen.getByLabelText("Value");
  fireEvent.change(value, { target: { value: "999.12500001" } });
  fireEvent.click(screen.getByRole("button", { name: "Supporting detail" }));
  await screen.findByLabelText("Description");
  const back = screen.getByRole("button", { name: "Back to cell" });
  act(() => back.focus());
  fireEvent.click(back);
  expect(value).toBeVisible();
  expect(value).toHaveValue("999.12500001");
  expect(unsavedWorkSnapshot()).toContainEqual(
    expect.objectContaining({ label: "Unsaved grid writeback or definition" }),
  );
  fireEvent.click(
    screen.getByText("More cell actions", { selector: "summary" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview change" }));
  await waitFor(() =>
    expect(calls.filter((x) => x.path === "/api/preview")).toHaveLength(1),
  );
  expect(
    calls.find((x) => x.path === "/api/preview")!.body.program.arguments
      .mutations[0].expectedChangeId,
  ).toBe("change-2");
});

it("allows a reader to inspect the current detail without enabling its write actions", async () => {
  await setup("canonical", { readOnly: true });
  fireEvent.click(screen.getByRole("button", { name: "Supporting detail" }));
  expect(await screen.findByLabelText("Description")).toHaveAttribute(
    "readonly",
  );
  expect(screen.getByRole("button", { name: "Save detail" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(screen.getByRole("button", { name: "Back to cell" })).toBeEnabled();
});

it("omits the shortcut when the current catalogue cannot read detail", async () => {
  await setup("canonical", { noDetailRead: true });
  expect(
    screen.queryByRole("button", { name: "Supporting detail" }),
  ).not.toBeInTheDocument();
});

it("discards only detail edits while retaining the independent grid draft", async () => {
  await setup();
  const value = screen.getByLabelText("Value");
  fireEvent.change(value, { target: { value: "999.12500001" } });
  fireEvent.click(screen.getByRole("button", { name: "Supporting detail" }));
  const description = await screen.findByLabelText("Description");
  fireEvent.change(description, { target: { value: "Unsubmitted detail" } });
  fireEvent.click(screen.getByRole("button", { name: "Back to cell" }));
  expect(
    screen.getByRole("dialog", { name: "Discard supporting-detail edits?" }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(description).toHaveValue("Unsubmitted detail");
  fireEvent.click(screen.getByRole("button", { name: "Back to cell" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard detail edits" }));
  expect(value).toBeVisible();
  expect(value).toHaveValue("999.12500001");
  expect(unsavedWorkSnapshot()).toEqual([
    expect.objectContaining({ label: "Unsaved grid writeback or definition" }),
  ]);
});

it("retires an open detail editor when its capability owner changes", async () => {
  const { view, props } = await setup();
  fireEvent.click(screen.getByRole("button", { name: "Supporting detail" }));
  await screen.findByLabelText("Description");
  const functions = { ...props.catalog.functions };
  delete functions["facts.export.page"];
  view.rerender(
    <Analyze
      {...props}
      catalog={{
        ...props.catalog,
        functions,
        revisions: { ...props.catalog.revisions, security: 1, commit: 3 },
      }}
    />,
  );
  expect(
    screen.queryByLabelText("Supporting detail editor"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Supporting detail" }),
  ).not.toBeInTheDocument();
});

it("keeps a retained raw-cell draft pinned after the detail replacement changes that cell", async () => {
  const { calls } = await setup();
  const value = screen.getByLabelText("Value");
  fireEvent.change(value, { target: { value: "999.12500001" } });
  fireEvent.click(screen.getByRole("button", { name: "Supporting detail" }));
  fireEvent.change(await screen.findByLabelText("Description"), {
    target: { value: "Saved detail" },
  });
  fireEvent.change(screen.getByLabelText("Amount"), {
    target: { value: "40.00000000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  await screen.findByText(/Proposed total: 40.00000000/);
  fireEvent.click(screen.getByRole("button", { name: "Save detail" }));
  await screen.findByText(/Changes submitted/);
  fireEvent.click(screen.getByText("Save details", { selector: "summary" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  await screen.findByText("Stored total: 40.00000000");
  fireEvent.click(screen.getByRole("button", { name: "Back to cell" }));
  await screen.findByRole("button", { name: /Period February.*40\.00000000/ });
  expect(value).toHaveValue("999.12500001");
  fireEvent.click(
    screen.getByText("More cell actions", { selector: "summary" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Preview change" }));
  await waitFor(() =>
    expect(calls.filter((x) => x.path === "/api/preview")).toHaveLength(2),
  );
  expect(
    calls.filter((x) => x.path === "/api/preview").at(-1)!.body.program
      .arguments.mutations[0].expectedChangeId,
  ).toBe("change-2");
});
