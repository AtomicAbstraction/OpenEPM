import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  SupportingDetail,
  supportingDetailProgram,
  validDetailItems,
} from "./SupportingDetail";
import { unsavedWorkSnapshot } from "./unsaved-work";
import { installOperationAdmissionFixture } from "./test-setup";

vi.mock("./member-selection/MemberSelectionDialog", () => ({
  MemberSelectionDialog: ({ request, onApply, onCancel }: any) => (
    <div role="dialog" aria-label={request.title}>
      <button
        onClick={() =>
          onApply({
            dimensionId: request.dimensionId,
            metadataRevision: request.metadataRevision,
            include: { kind: "member", memberId: "Travel" },
            exclude: null,
            displaySummary: "Travel breakdown",
          })
        }
      >
        Choose travel fixture
      </button>
      <button onClick={onCancel}>Cancel member fixture</button>
    </div>
  ),
}));

afterEach(() => vi.unstubAllGlobals());

// Existing edit/recovery fixtures describe both a portable export and a list.
// Project their declared values into the compact wire shape only for list reads.
// Multi-line fixtures must declare the stored amount; no financial arithmetic.
function stubDetailFetch(name: "fetch", fixture: typeof fetch) {
  vi.stubGlobal(name, async (...args: Parameters<typeof fetch>) => {
    const response = await fixture(...args);
    const request = JSON.parse(String(args[1]?.body));
    if (request.program?.function !== "facts.line-detail.list" || !response.ok)
      return response;
    const body = await response.json();
    body.result.rows = body.result.rows
      .filter((row: any) => row.value?.type !== "TextLiteral")
      .map((row: any) => {
        if ("detailCount" in row) return row;
        const detail = row.value.type === "LineDetailLiteral";
        const amount = detail
          ? (row.value.storedAmount ??
            (row.value.items.length === 0
              ? "0.00000000"
              : row.value.items.length === 1
                ? row.value.items[0].decimal
                : undefined))
          : row.value.decimal;
        if (amount === undefined)
          throw new Error("Declare the fixture's stored amount");
        return {
          seriesKey: row.sourceRef.replace(/^export:/, ""),
          members: row.members,
          amount,
          detailCount: detail ? row.value.items.length : null,
        };
      });
    return Response.json(body);
  });
}

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "Active",
};
const catalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {
    "facts.export.page": {},
    "facts.line-detail.list": {},
    "facts.cube.scan": {},
    "facts.line-detail.replace": {},
  },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};

const detailRow = (id: string) => ({
  members: { Account: id },
  sourceRef: `export:${id}`,
  value: {
    type: "LineDetailLiteral",
    items: [{ description: id, decimal: "12.50" }],
  },
});

it("keeps unfiltered dimensions aligned across pages and displays exact amounts and empty breakdowns", async () => {
  const precise = "12345678901234567890.12345678";
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const program = JSON.parse(String(init?.body)).program;
      expect(program.function).toBe("facts.line-detail.list");
      const args = program.arguments;
      return new Response(
        JSON.stringify({
          result: {
            snapshotRevision: 1,
            nextCursor: args.cursor ? null : "next-coordinates",
            rows: args.cursor
              ? [
                  {
                    seriesKey: "south",
                    amount: "0.00000000",
                    detailCount: null,
                    members: {
                      Account: "Travel",
                      Entity: "South",
                      Year: "FY2027",
                    },
                  },
                ]
              : [
                  {
                    seriesKey: "north",
                    amount: precise,
                    detailCount: 500,
                    members: {
                      Account: "Travel",
                      Entity: "North",
                      Year: "FY2027",
                    },
                  },
                  {
                    seriesKey: "empty",
                    amount: "0.00000000",
                    detailCount: 0,
                    members: {
                      Account: "EmptyDetail",
                      Entity: "North",
                      Year: "FY2027",
                    },
                  },
                ],
          },
        }),
      );
    }),
  );
  render(<SupportingDetail app={app} catalog={catalog} />);
  await screen.findByRole("cell", { name: precise });
  expect(
    screen
      .getAllByRole("columnheader")
      .slice(0, 3)
      .map((cell) => cell.textContent),
  ).toEqual(["Account", "Stored amount", "Lines"]);
  for (const axis of ["Account", "Entity", "Year"])
    expect(screen.getByRole("columnheader", { name: axis })).toBeVisible();
  const emptyRow = screen
    .getByRole("rowheader", { name: "EmptyDetail" })
    .closest("tr")!;
  expect(within(emptyRow).getByRole("cell", { name: "0" })).toBeVisible();
  expect(within(emptyRow).getByRole("button", { name: "Open" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Next source rows" }));
  await screen.findByRole("cell", { name: "South" });
  expect(screen.getAllByRole("cell", { name: "North" })).toHaveLength(2);
  expect(screen.getAllByRole("cell", { name: "FY2027" })).toHaveLength(3);
  expect(screen.getByRole("cell", { name: precise })).toBeVisible();
  expect(screen.getAllByRole("cell", { name: "0.00000000" })).toHaveLength(2);
  expect(screen.getByRole("cell", { name: "500" })).toBeVisible();
});

it("loads one bounded source page on entry, preserving its continuation across unrelated writes", async () => {
  const reads: any[] = [];
  let release: (response: Response) => void = () => {};
  stubDetailFetch(
    "fetch",
    vi.fn((_, init) => {
      reads.push(JSON.parse(String(init?.body)));
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    }),
  );
  const { rerender } = render(<SupportingDetail app={app} catalog={catalog} />);
  await waitFor(() => expect(reads).toHaveLength(1));
  expect(reads[0].program.arguments).toEqual({ members: {}, limit: 50 });
  expect(
    screen.queryByText(/No numeric values or supporting detail were found/),
  ).not.toBeInTheDocument();
  await act(async () =>
    release(
      new Response(
        JSON.stringify({
          result: {
            rows: [detailRow("Travel")],
            snapshotRevision: 1,
            nextCursor: "opaque-page-two",
          },
        }),
      ),
    ),
  );
  expect(screen.getByRole("rowheader", { name: "Travel" })).toBeInTheDocument();
  rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 2, commit: 2 },
      }}
    />,
  );
  expect(screen.getByRole("rowheader", { name: "Travel" })).toBeInTheDocument();
  expect(reads).toHaveLength(1);
  expect(screen.getByText(/Newer data is available/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next source rows" }));
  expect(reads[1].program.arguments).toEqual({
    cursor: "opaque-page-two",
    limit: 50,
  });
  await act(async () =>
    release(
      new Response(
        JSON.stringify({
          result: {
            rows: [detailRow("Training")],
            snapshotRevision: 1,
            nextCursor: null,
          },
        }),
      ),
    ),
  );
  expect(screen.getByRole("rowheader", { name: "Travel" })).toBeInTheDocument();
  expect(
    screen.getByRole("rowheader", { name: "Training" }),
  ).toBeInTheDocument();
  expect(reads).toHaveLength(2);
});

it("preserves exact line-detail replacement semantics", () => {
  expect(
    supportingDetailProgram(
      { Account: "Sales" },
      [{ description: "Units", decimal: "12.50" }],
      "change-1",
    ),
  ).toEqual({
    languageVersion: 2,
    function: "facts.line-detail.replace",
    arguments: {
      coordinate: { Account: "Sales" },
      items: [
        {
          description: "Units",
          amount: "12.50",
        },
      ],
      expectedCellChangeId: "change-1",
      expectedDetailChangeId: "change-1",
    },
  });
  expect(validDetailItems([{ description: "", decimal: "0" }])).toBe(false);
  expect(validDetailItems([{ description: "Zero", decimal: "0" }])).toBe(true);
  expect(validDetailItems([{ description: "x", decimal: "1e2" }])).toBe(false);
  for (const description of ["𠮷".repeat(80), "e\u0301".repeat(40)])
    expect(validDetailItems([{ description, decimal: "0" }])).toBe(true);
  for (const description of [
    "𠮷".repeat(81),
    "e\u0301".repeat(40) + "x",
    "a\0b",
    "a\ud800b",
    "a\udfff",
  ])
    expect(validDetailItems([{ description, decimal: "0" }])).toBe(false);
});

it("keeps valid Unicode descriptions editable and preserves over-limit input with a field-specific error", async () => {
  const description = "𠮷" + "e\u0301".repeat(39) + "\n";
  const requests: any[] = [];
  stubDetailFetch(
    "fetch",
    vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push({ path: String(input), ...body });
      if (String(input) === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "unicode-detail-preview",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 1 },
            detail: {
              coordinate: { Account: "Travel" },
              replacement: "complete_set",
              itemCount: 1,
              present: true,
              total: { type: "AmountLiteral", decimal: "12.50" },
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            snapshotRevision: 1,
            nextCursor: null,
            rows:
              body.program.function === "facts.cube.scan"
                ? [
                    {
                      members: { Account: "Travel" },
                      kind: "numeric",
                      amount: "12.50",
                      numericChangeId: "detail-1",
                    },
                  ]
                : [
                    {
                      ...detailRow("Travel"),
                      value: {
                        type: "LineDetailLiteral",
                        items: [{ description, decimal: "12.50" }],
                      },
                    },
                  ],
          },
        }),
      );
    }),
  );
  render(<SupportingDetail app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  const field = await screen.findByLabelText("Description", { exact: true });
  const preview = screen.getByRole("button", {
    name: "Preview total",
  });
  expect(field).toHaveValue(description);
  expect(field).not.toHaveAttribute("maxlength");
  expect(preview).not.toHaveAttribute("aria-disabled", "true");
  fireEvent.change(field, { target: { value: description + "X" } });
  expect(field).toHaveValue(description + "X");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription(
    "Description has 81 characters; use 80 or fewer.",
  );
  expect(preview).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(preview);
  expect(requests.filter((r) => r.path === "/api/preview")).toHaveLength(0);
  fireEvent.change(field, { target: { value: description } });
  expect(field).not.toHaveAttribute("aria-invalid");
  fireEvent.click(preview);
  await screen.findByText(/Proposed total: 12.50/);
  expect(
    requests.find((r) => r.path === "/api/preview").program.arguments.items,
  ).toEqual([{ description, amount: "12.50" }]);
});

it("creates a breakdown with an empty detail identity and retains edits when another breakdown appears", async () => {
  let stored = {
    amount: "100.00000000",
    changeId: "first",
    revision: 1,
    detail: false,
  };
  const calls: any[] = [];
  stubDetailFetch(
    "fetch",
    vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ path: String(input), ...body });
      if (String(input) === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "current-detail-preview",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: stored.revision },
            detail: {
              coordinate: { Account: "Travel" },
              replacement: "complete_set",
              itemCount: 1,
              present: true,
              total: { type: "AmountLiteral", decimal: "70.00000000" },
            },
          }),
        );
      const result =
        body.program.function === "facts.cube.scan"
          ? {
              snapshotRevision: stored.revision,
              rows: [
                {
                  members: { Account: "Travel" },
                  kind: "numeric",
                  amount: stored.amount,
                  numericChangeId: stored.changeId,
                },
              ],
            }
          : {
              snapshotRevision: stored.revision,
              nextCursor: null,
              rows: [
                {
                  ...detailRow("Travel"),
                  value: stored.detail
                    ? {
                        type: "LineDetailLiteral",
                        items: [
                          {
                            description: "Other planner's lines",
                            decimal: stored.amount,
                          },
                        ],
                      }
                    : { type: "AmountLiteral", decimal: stored.amount },
                },
              ],
            };
      return new Response(JSON.stringify({ result }));
    }),
  );
  const view = render(<SupportingDetail app={app} catalog={catalog} />);
  const add = await screen.findByRole("button", { name: "Add detail" });
  expect(screen.getByText("100.00000000")).toBeVisible();
  add.focus();
  fireEvent.click(add);
  const description = await screen.findByLabelText("Description");
  expect(description).toHaveFocus();
  expect(description).toHaveValue("");
  expect(screen.getByLabelText("Amount")).toHaveValue("100.00000000");
  expect(screen.getByRole("button", { name: "Save detail" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  fireEvent.change(description, { target: { value: "My proposed breakdown" } });
  fireEvent.change(screen.getByLabelText("Amount"), {
    target: { value: "70.00000000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  expect(await screen.findByText(/Proposed total: 70.00000000/)).toBeVisible();
  expect(calls.at(-1).program.arguments).toMatchObject({
    expectedCellChangeId: "first",
    expectedDetailChangeId: "",
  });
  expect(
    calls.find((c) => c.program.arguments.snapshotRevision)?.program.arguments,
  ).toEqual({
    members: { Account: "Travel" },
    limit: 2,
    snapshotRevision: 1,
  });

  stored = {
    amount: "50.00000000",
    changeId: "second",
    revision: 2,
    detail: true,
  };
  view.rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 2, commit: 2 },
      }}
    />,
  );
  expect(screen.getByRole("button", { name: "Save detail" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "Reload current value" }));
  expect(await screen.findByText("Stored total: 50.00000000")).toBeVisible();
  expect(description).toHaveValue("My proposed breakdown");
  expect(screen.getByLabelText("Amount")).toHaveValue("70.00000000");
  expect(screen.getByText("Other planner's lines")).toBeVisible();
  expect(
    screen.getByText(/A breakdown was added while you were editing/),
  ).toBeVisible();
  expect(
    screen.getByText("Compare stored lines").closest("details"),
  ).toHaveAttribute("open");
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  await waitFor(() =>
    expect(calls.at(-1).program.arguments).toMatchObject({
      expectedCellChangeId: "second",
      expectedDetailChangeId: "second",
    }),
  );
  expect(calls.some((c) => c.path === "/api/submit")).toBe(false);
});

it("does not offer creation without write authority or use a mismatched snapshot as an editable value", async () => {
  const calls: any[] = [];
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program);
      return new Response(
        JSON.stringify({
          result:
            body.program.function === "facts.cube.scan"
              ? {
                  snapshotRevision: 2,
                  rows: [
                    {
                      members: { Account: "Travel" },
                      kind: "numeric",
                      amount: "100.00000000",
                      numericChangeId: "first",
                    },
                  ],
                }
              : {
                  snapshotRevision: 3,
                  nextCursor: null,
                  rows: [
                    {
                      ...detailRow("Travel"),
                      value: { type: "AmountLiteral", decimal: "100.00000000" },
                    },
                  ],
                },
        }),
      );
    }),
  );
  const readOnly = {
    ...catalog,
    functions: {
      "facts.export.page": {},
      "facts.cube.scan": {},
      "facts.line-detail.list": {},
    },
  };
  const view = render(<SupportingDetail app={app} catalog={readOnly} />);
  expect(await screen.findByText("Not added")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add detail" })).toBeNull();
  view.rerender(<SupportingDetail app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Add detail" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "SUPPORTING_DETAIL_SNAPSHOT_MISMATCH",
  );
  expect(screen.queryByLabelText("Description")).toBeNull();
  expect(
    calls.every((c) =>
      [
        "facts.export.page",
        "facts.cube.scan",
        "facts.line-detail.list",
      ].includes(c.function),
    ),
  ).toBe(true);
});

it("shows numeric values for creation without automatic paging, and retains a failed page cursor", async () => {
  const reads: any[] = [];
  let failNext = true;
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      reads.push(body);
      if (body.program.arguments.cursor && failNext)
        return new Response(
          JSON.stringify({ error: "SOURCE_PAGE_UNAVAILABLE" }),
          { status: 503 },
        );
      return new Response(
        JSON.stringify({
          result: {
            rows: body.program.arguments.cursor
              ? [detailRow("Travel")]
              : [
                  {
                    ...detailRow("Numeric"),
                    value: { type: "AmountLiteral", decimal: "12.50" },
                  },
                ],
            snapshotRevision: 1,
            nextCursor: body.program.arguments.cursor ? null : "next",
          },
        }),
      );
    }),
  );
  render(<SupportingDetail app={app} catalog={catalog} />);
  expect(
    await screen.findByRole("button", { name: "Add detail" }),
  ).toBeInTheDocument();
  expect(reads).toHaveLength(1);
  const next = screen.getByRole("button", { name: "Next source rows" });
  fireEvent.click(next);
  await screen.findByRole("alert");
  expect(
    screen.queryByText(/No numeric values or supporting detail were found/),
  ).not.toBeInTheDocument();
  failNext = false;
  fireEvent.click(next);
  expect(
    await screen.findByRole("rowheader", { name: "Travel" }),
  ).toBeInTheDocument();
  expect(reads[2].program).toEqual(reads[1].program);
  expect(
    screen.queryByRole("button", { name: "Next source rows" }),
  ).not.toBeInTheDocument();
});

it("cancels old authority reads and never exposes their late pages", async () => {
  const reads: {
    signal: AbortSignal;
    release: (response: Response) => void;
  }[] = [];
  stubDetailFetch(
    "fetch",
    vi.fn(
      (_, init) =>
        new Promise<Response>((release) => {
          reads.push({ signal: init!.signal as AbortSignal, release });
        }),
    ),
  );
  const { rerender, unmount } = render(
    <SupportingDetail app={app} catalog={catalog} />,
  );
  expect(reads).toHaveLength(1);
  rerender(
    <SupportingDetail
      app={app}
      catalog={{ ...catalog, accessContext: "new-authority" } as any}
    />,
  );
  expect(reads[0].signal.aborted).toBe(true);
  expect(reads).toHaveLength(2);
  await act(async () =>
    reads[0].release(
      new Response(
        JSON.stringify({
          result: {
            rows: [detailRow("Private")],
            snapshotRevision: 1,
            nextCursor: "private-next",
          },
        }),
      ),
    ),
  );
  expect(
    screen.queryByRole("rowheader", { name: "Private" }),
  ).not.toBeInTheDocument();
  await act(async () =>
    reads[1].release(
      new Response(
        JSON.stringify({
          result: {
            rows: [],
            snapshotRevision: 1,
            nextCursor: null,
          },
        }),
      ),
    ),
  );
  expect(
    screen.getByText(/No numeric values or supporting detail were found/),
  ).toBeInTheDocument();
  rerender(
    <SupportingDetail app={app} catalog={{ ...catalog, functions: {} }} />,
  );
  expect(reads).toHaveLength(2);
  expect(
    screen.queryByRole("region", { name: "Supporting detail" }),
  ).not.toBeInTheDocument();
  unmount();
});

it("resolves a pinned authoritative detail before enabling reviewed replacement", async () => {
  const calls: Array<{ url: string; body: any }> = [];
  let acceptTransition: (() => void) | undefined;
  stubDetailFetch(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ url: String(input), body });
      if (String(input) === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "detail-preview-token",
            programDigest: "2".repeat(64),
            revisionVector: { data: 9 },
            detail: {
              coordinate: { Account: "Sales" },
              replacement: "complete_set",
              itemCount: 1,
              present: true,
              total: { type: "AmountLiteral", decimal: "12.50" },
            },
          }),
        );
      if (String(input) === "/api/submit")
        return new Response(
          JSON.stringify({ jobId: "a".repeat(32), status: "ready" }),
        );
      if (body.program.function === "facts.cube.scan")
        return new Response(
          JSON.stringify({
            result: {
              snapshotRevision: 9,
              rows: [
                {
                  members: { Account: "Sales" },
                  kind: "numeric",
                  numericChangeId: "change-1",
                  amount: "12.50",
                },
              ],
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            snapshotRevision: 9,
            nextCursor: null,
            rows: [
              {
                members: { Account: "Sales" },
                sourceRef: "export:key",
                value: {
                  type: "LineDetailLiteral",
                  items: [{ description: "Units", decimal: "12.50" }],
                },
              },
            ],
          },
        }),
      );
    }),
  );
  installOperationAdmissionFixture("6");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(
    <SupportingDetail
      app={app}
      catalog={catalog}
      onRequestTransition={(action) => {
        acceptTransition = action;
      }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() =>
    expect(
      screen.getByLabelText("Supporting detail editor"),
    ).toBeInTheDocument(),
  );
  expect(calls[2].body.program.arguments).toEqual({
    members: { Account: "Sales" },
    limit: 2,
    snapshotRevision: 9,
  });
  fireEvent.click(screen.getByRole("button", { name: "Add line" }));
  expect(unsavedWorkSnapshot()).toContainEqual(
    expect.objectContaining({ label: "Unsaved supporting-detail replacement" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }));
  fireEvent.change(screen.getByLabelText("Description"), {
    target: { value: "Preserve these edits" },
  });
  const beforeSelection = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByLabelText("Description")).toHaveValue(
    "Preserve these edits",
  );
  expect(calls).toHaveLength(beforeSelection);
  expect(acceptTransition).toBeTypeOf("function");
  act(() => acceptTransition?.());
  await waitFor(() =>
    expect(screen.getByLabelText("Description")).toHaveValue("Units"),
  );
  const review = screen.getByRole("button", {
    name: "Save detail",
  });
  expect(review).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  expect(await screen.findByText(/Proposed total: 12.50/)).toBeInTheDocument();
  await waitFor(() =>
    expect(review).not.toHaveAttribute("aria-disabled", "true"),
  );

  const replace = screen.getByRole("button", {
    name: "Save detail",
  });
  await waitFor(() => expect(replace).toBeEnabled());
  act(() => replace.focus());
  fireEvent.click(replace);
  await waitFor(
    () => expect(screen.getByText(/Changes submitted/)).toBeInTheDocument(),
    { timeout: 3000 },
  );
  expect(
    screen.getByRole("region", { name: "Supporting detail outcome" }),
  ).toHaveFocus();
  expect(calls.at(-1)?.body.program).toEqual(
    supportingDetailProgram(
      { Account: "Sales" },
      [{ description: "Units", decimal: "12.50" }],
      "change-1",
    ),
  );
});

it("retains the proposal while rereading a concurrently changed complete detail set", async () => {
  let training = "40";
  let identity = "first";
  const calls: any[] = [];
  stubDetailFetch(
    "fetch",
    vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ path: String(input), ...body });
      if (String(input) === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "detail-current-preview",
            programDigest: "a".repeat(64),
            revisionVector: { data_revision: 2 },
            detail: {
              coordinate: { Account: "Sales" },
              replacement: "complete_set",
              itemCount: 2,
              present: true,
              total: {
                type: "AmountLiteral",
                decimal: training === "40" ? "110" : "115",
              },
            },
          }),
        );
      if (body.program.function === "facts.cube.scan")
        return new Response(
          JSON.stringify({
            result: {
              snapshotRevision: training === "40" ? 1 : 2,
              rows: [
                {
                  members: { Account: "Sales" },
                  kind: "numeric",
                  amount: training === "40" ? "100" : "105",
                  numericChangeId: identity,
                },
              ],
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            snapshotRevision: training === "40" ? 1 : 2,
            nextCursor: null,
            rows: [
              {
                members: { Account: "Sales" },
                sourceRef: "detail",
                value: {
                  type: "LineDetailLiteral",
                  storedAmount:
                    training === "40" ? "100.00000000" : "105.00000000",
                  items: [
                    { description: "Travel", decimal: "60" },
                    { description: "Training", decimal: training },
                  ],
                },
              },
            ],
          },
        }),
      );
    }),
  );
  const { rerender } = render(<SupportingDetail app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  await waitFor(() =>
    expect(screen.getAllByLabelText("Amount")[0]).toBeEnabled(),
  );
  fireEvent.change(screen.getAllByLabelText("Amount")[0], {
    target: { value: "70" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  const review = screen.getByRole("button", {
    name: "Save detail",
  });
  await waitFor(() =>
    expect(review).not.toHaveAttribute("aria-disabled", "true"),
  );

  training = "45";
  identity = "second";
  rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 2, commit: 2 },
      }}
    />,
  );
  expect(screen.getByRole("rowheader", { name: "Sales" })).toBeInTheDocument();
  expect(screen.getAllByLabelText("Amount")[0]).toHaveValue("70");
  expect(review).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("button", { name: "Preview total" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Reload stored lines",
    }),
  );
  expect(
    (
      await screen.findByText("Training", {
        selector: ".detail-comparison span",
      })
    )
      .closest("li")
      ?.querySelector("strong"),
  ).toHaveTextContent("45");
  expect(screen.getAllByLabelText("Amount")[0]).toHaveValue("70");
  expect(screen.getAllByLabelText("Amount")[1]).toHaveValue("40");

  expect(review).toHaveAttribute("aria-disabled", "true");
  fireEvent.change(screen.getAllByLabelText("Amount")[1], {
    target: { value: "45" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  expect(await screen.findByText(/Proposed total: 115/)).toBeInTheDocument();
  expect(calls.at(-1).program).toEqual(
    supportingDetailProgram(
      { Account: "Sales" },
      [
        { description: "Travel", decimal: "70" },
        { description: "Training", decimal: "45" },
      ],
      "second",
    ),
  );
  rerender(
    <SupportingDetail
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  expect(screen.queryByText(/Stored total: 105/)).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Preview total" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await waitFor(() =>
    expect(
      screen.getByRole("rowheader", { name: "Sales" }),
    ).toBeInTheDocument(),
  );
});

it("finds a known coordinate without paging unrelated facts, and binds continuation to the applied filters", async () => {
  const reads: any[] = [];
  const filteredCatalog = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "metadata.dimension.list": {},
      "metadata.member.select": {},
    },
  };
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      reads.push(body.program);
      const args = body.program.arguments;
      const result =
        body.program.function === "metadata.dimension.list"
          ? {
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
              ],
              metadataRevision: 1,
              nextAfterDimensionId: null,
            }
          : {
              rows:
                args.members?.Account || args.cursor
                  ? [
                      {
                        ...detailRow("Travel"),
                        members: {
                          Account: "Travel",
                          Entity: args.cursor ? "South" : "North",
                        },
                        sourceRef:
                          "export:" + (args.cursor ? "b" : "a").repeat(64),
                      },
                    ]
                  : Array.from({ length: 50 }, (_, i) => ({
                      ...detailRow("Raw" + i),
                      members: { Account: "Raw" + i, Entity: "North" },
                      value: { type: "AmountLiteral", decimal: "1" },
                    })),
              snapshotRevision: 1,
              nextCursor: args.cursor
                ? null
                : args.members?.Account
                  ? "filtered-page-two"
                  : "unfiltered-page-two",
            };
      return new Response(JSON.stringify({ result }));
    }),
  );
  render(<SupportingDetail app={app} catalog={filteredCatalog} />);
  await screen.findByRole("button", { name: "Next source rows" });
  expect(reads).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Filter coordinates" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Choose Account" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Choose travel fixture" }),
  );
  expect(
    reads.filter((r) => r.function === "facts.line-detail.list"),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  await screen.findByRole("rowheader", { name: "North" });
  expect(screen.queryByRole("columnheader", { name: "Account" })).toBeNull();
  expect(screen.getByRole("columnheader", { name: "Entity" })).toBeVisible();
  expect(reads.at(-1).arguments).toEqual({
    members: { Account: "Travel" },
    limit: 50,
  });
  expect(
    screen.getByRole("region", { name: "Applied coordinate filters" }),
  ).toHaveTextContent("Travel breakdown");
  fireEvent.click(screen.getByRole("button", { name: "Next source rows" }));
  await waitFor(() =>
    expect(reads.at(-1).arguments).toEqual({
      cursor: "filtered-page-two",
      limit: 50,
    }),
  );
  await screen.findByRole("rowheader", {
    name: "South",
  });
  expect(
    screen.getByRole("rowheader", {
      name: "North",
    }),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  await waitFor(() =>
    expect(reads.at(-1).arguments).toEqual({ members: {}, limit: 50 }),
  );
  expect(reads.some((r) => r.arguments.cursor === "unfiltered-page-two")).toBe(
    false,
  );
});

it("retires applied filters and discards a late filtered page after authority changes", async () => {
  const reads: any[] = [];
  let release: (response: Response) => void = () => {};
  let filteredSignal: AbortSignal | undefined;
  const filteredCatalog = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "metadata.dimension.list": {},
      "metadata.member.select": {},
    },
  };
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const program = JSON.parse(String(init?.body)).program;
      reads.push(program);
      if (program.function === "metadata.dimension.list")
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
              ],
              metadataRevision: 1,
              nextAfterDimensionId: null,
            },
          }),
        );
      if (program.arguments.members?.Account) {
        filteredSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return new Response(
        JSON.stringify({
          result: { rows: [], snapshotRevision: 1, nextCursor: null },
        }),
      );
    }),
  );
  const { rerender } = render(
    <SupportingDetail app={app} catalog={filteredCatalog} />,
  );
  await screen.findByText(/No numeric values or supporting detail were found/);
  fireEvent.click(screen.getByRole("button", { name: "Filter coordinates" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Choose Account" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Choose travel fixture" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  await waitFor(() => expect(filteredSignal).toBeDefined());
  rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...filteredCatalog,
        accessContext: "new-authority",
        revisions: { ...catalog.revisions, security: 2 },
      }}
    />,
  );
  await waitFor(() =>
    expect(reads.at(-1).arguments).toEqual({ members: {}, limit: 50 }),
  );
  expect(filteredSignal?.aborted).toBe(true);
  await act(async () =>
    release(
      new Response(
        JSON.stringify({
          result: {
            rows: [detailRow("Travel")],
            snapshotRevision: 1,
            nextCursor: "retired-cursor",
          },
        }),
      ),
    ),
  );
  expect(
    screen.queryByRole("rowheader", { name: /Travel/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Applied coordinate filters" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Next source rows" }),
  ).not.toBeInTheDocument();
});

it("keeps an unsaved detail edit until the filter transition is accepted", async () => {
  let accept: (() => void) | undefined;
  const reads: any[] = [];
  const filteredCatalog = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "metadata.dimension.list": {},
      "metadata.member.select": {},
    },
  };
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const program = JSON.parse(String(init?.body)).program;
      reads.push(program);
      const result =
        program.function === "metadata.dimension.list"
          ? {
              rows: [
                {
                  dimension_id: "Account",
                  name: "Account",
                  model_role: "Account",
                  status: "Active",
                },
              ],
              metadataRevision: 1,
              nextAfterDimensionId: null,
            }
          : program.function === "facts.cube.scan"
            ? {
                rows: [
                  {
                    members: { Account: "Travel" },
                    kind: "numeric",
                    numericChangeId: "current",
                    amount: "12.50",
                  },
                ],
                snapshotRevision: 1,
              }
            : {
                rows: [detailRow("Travel")],
                snapshotRevision: 1,
                nextCursor: null,
              };
      return new Response(JSON.stringify({ result }));
    }),
  );
  render(
    <SupportingDetail
      app={app}
      catalog={filteredCatalog}
      onRequestTransition={(action) => {
        accept = action;
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  const description = await screen.findByLabelText("Description");
  fireEvent.change(description, { target: { value: "Unsubmitted edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Filter coordinates" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Choose Account" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Choose travel fixture" }),
  );
  const before = reads.length;
  fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
  expect(accept).toBeTypeOf("function");
  expect(description).toHaveValue("Unsubmitted edit");
  expect(reads).toHaveLength(before);
  act(() => accept?.());
  await waitFor(() =>
    expect(reads.at(-1).arguments).toEqual({
      members: { Account: "Travel" },
      limit: 50,
    }),
  );
  expect(screen.queryByLabelText("Description")).not.toBeInTheDocument();
});

function savingDetailFixture(
  options: {
    holdRefresh?: boolean;
    failRefresh?: boolean;
    submitOutcome?: "failed" | "uncertain";
  } = {},
) {
  const calls: Array<{ path: string; body: any }> = [];
  let published = false;
  let submission: any;
  let refreshFailure = Boolean(options.failRefresh);
  let delayed: {
    release: (response: Response) => void;
    signal: AbortSignal;
  } | null = null;
  const current = () => ({
    members: { Account: "Travel" },
    sourceRef: "export:Travel",
    value: published
      ? {
          type: "LineDetailLiteral",
          items: submission.arguments.items.map((item: any) => ({
            description: item.description,
            decimal: item.amount,
          })),
        }
      : { type: "AmountLiteral", decimal: "15.25000000" },
  });
  const response = (result: unknown) =>
    new Response(JSON.stringify({ result }));
  const point = () =>
    response({
      snapshotRevision: published ? 2 : 1,
      rows: [
        {
          members: { Account: "Travel" },
          kind: "numeric",
          amount: published ? "40.00000000" : "15.25000000",
          numericChangeId: published ? "saved" : "original",
        },
      ],
    });
  stubDetailFetch(
    "fetch",
    vi.fn(async (input, init) => {
      const path = String(input),
        body = JSON.parse(String(init?.body));
      calls.push({ path, body });
      if (path === "/api/preview")
        return new Response(
          JSON.stringify({
            previewToken: "detail-preview-after-edit",
            programDigest: "b".repeat(64),
            revisionVector: { data: published ? 2 : 1 },
            detail: {
              coordinate: { Account: "Travel" },
              replacement: "complete_set",
              itemCount: body.program.arguments.items.length,
              present: true,
              total: {
                type: "AmountLiteral",
                decimal: "40.00000000",
              },
            },
          }),
        );
      if (path === "/api/submit") {
        submission = body.program;
        if (options.submitOutcome === "uncertain")
          throw new TypeError("Connection lost after dispatch");
        if (options.submitOutcome === "failed")
          return new Response(
            JSON.stringify({
              jobId: "b".repeat(32),
              status: "failed",
              error_code: "NUMERIC_OVERFLOW",
            }),
          );
        return new Response(
          JSON.stringify({ jobId: "b".repeat(32), status: "ready" }),
        );
      }
      if (path === "/api/job")
        return new Response(
          JSON.stringify({
            jobId: "b".repeat(32),
            status: published ? "published" : "ready",
            receipt_revision: published ? 2 : undefined,
          }),
        );
      if (body.program.function === "facts.cube.scan") {
        if (published && refreshFailure)
          return new Response(
            JSON.stringify({ error: "Current read unavailable" }),
            { status: 503 },
          );
        if (published && options.holdRefresh)
          return new Promise<Response>((release) => {
            delayed = { release, signal: init?.signal as AbortSignal };
          });
        return point();
      }
      const args = body.program.arguments;
      if (args.cursor)
        return response({
          snapshotRevision: 1,
          rows: [detailRow("Training")],
          nextCursor: null,
        });
      if (args.limit === 2)
        return response({
          snapshotRevision: published ? 2 : 1,
          rows: [current()],
          nextCursor: null,
        });
      return response({
        snapshotRevision: 1,
        rows: [current()],
        nextCursor: "original-continuation",
      });
    }),
  );
  installOperationAdmissionFixture("b");
  return {
    calls,
    publish: () => {
      published = true;
    },
    recover: () => {
      refreshFailure = false;
    },
    delayed: () => delayed,
    release: () => delayed?.release(point()),
  };
}

async function submitDetailFixture() {
  fireEvent.click(await screen.findByRole("button", { name: "Add detail" }));
  fireEvent.change(await screen.findByLabelText("Description"), {
    target: { value: "Saved breakdown" },
  });
  fireEvent.change(screen.getByLabelText("Amount"), {
    target: { value: "40.00000000" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
  await screen.findByText(/Proposed total: 40.00000000/);
  fireEvent.click(screen.getByRole("button", { name: "Save detail" }));
  await screen.findByText(/Changes submitted/);
  fireEvent.click(screen.getByText("Save details", { selector: "summary" }));
}

it("reconciles only the confirmed saved coordinate, preserves the cursor and survives catalogue catch-up", async () => {
  const fixture = savingDetailFixture();
  const transition = vi.fn();
  const view = render(
    <SupportingDetail
      app={app}
      catalog={catalog}
      onRequestTransition={transition}
    />,
  );
  await submitDetailFixture();
  expect(screen.getByText("Stored total: 15.25000000")).toBeVisible();
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unsaved supporting-detail replacement",
    ),
  ).toBe(true);
  fixture.publish();
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  await screen.findByText("Stored total: 40.00000000");
  expect(
    screen.queryByRole("button", { name: "Read saved cell" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Add detail" }),
  ).not.toBeInTheDocument();
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unsaved supporting-detail replacement",
    ),
  ).toBe(false);
  const currentReads = fixture.calls.filter(
    (call) => call.body.program?.function === "facts.cube.scan",
  ).length;
  view.rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 2, commit: 2 },
      }}
      onRequestTransition={transition}
    />,
  );
  expect(screen.getByText("Stored total: 40.00000000")).toBeVisible();
  expect(
    fixture.calls.filter(
      (call) => call.body.program?.function === "facts.cube.scan",
    ),
  ).toHaveLength(currentReads);
  fireEvent.click(screen.getByRole("button", { name: "Next source rows" }));
  await screen.findByRole("rowheader", { name: "Training" });
  expect(
    fixture.calls.some(
      (call) =>
        call.body.program?.arguments?.cursor === "original-continuation",
    ),
  ).toBe(true);
  expect(
    fixture.calls.filter(
      (call) =>
        call.body.program?.arguments?.limit === 50 &&
        !call.body.program.arguments.cursor,
    ),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Back to coordinates" }));
  expect(transition).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("group", { name: "Supporting detail editor" }),
  ).not.toBeInTheDocument();
});

it("moves a completed result into history when its exact draft changes", async () => {
  const fixture = savingDetailFixture();
  render(<SupportingDetail app={app} catalog={catalog} />);
  await submitDetailFixture();
  fixture.publish();
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  await screen.findByText("Stored total: 40.00000000");
  expect(screen.getByText("Changes saved.")).toBeVisible();
  const previous = screen.getByText("Previous save", { selector: "summary" });
  expect(previous).not.toBeVisible();
  fireEvent.change(screen.getByLabelText("Amount"), {
    target: { value: "40.00" },
  });
  expect(previous).toBeVisible();
  expect(previous.closest("details")).not.toHaveAttribute("open");
  expect(screen.getByText("Changes saved.")).not.toBeVisible();
  expect(screen.getByLabelText("Amount")).toHaveValue("40.00");
  fireEvent.click(screen.getByRole("button", { name: "Back to coordinates" }));
  expect(previous).toBeVisible();
  expect(screen.getByText("Changes saved.")).not.toBeVisible();
  expect(
    fixture.calls.filter((call) => call.path === "/api/submit"),
  ).toHaveLength(1);
  expect(
    fixture.calls.find((call) => call.path === "/api/submit")?.body.program
      .arguments.items,
  ).toEqual([{ description: "Saved breakdown", amount: "40.00000000" }]);
});

it.each(["failed", "uncertain"] as const)(
  "keeps a current %s save visible and preserves its original packet",
  async (submitOutcome) => {
    const fixture = savingDetailFixture({ submitOutcome });
    render(<SupportingDetail app={app} catalog={catalog} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add detail" }));
    fireEvent.change(await screen.findByLabelText("Description"), {
      target: { value: "Original proposal" },
    });
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "40" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Preview total" }));
    await screen.findByText(/Proposed total: 40.00000000/);
    fireEvent.click(screen.getByRole("button", { name: "Save detail" }));
    const message = await screen.findByText(
      submitOutcome === "uncertain"
        ? "Unable to confirm the save. Check status before making another change."
        : "The value exceeds the supported numeric range. Enter a smaller value and preview again.",
    );
    const previous = screen.getByText("Previous save", { selector: "summary" });
    expect(message).toBeVisible();
    expect(previous).not.toBeVisible();
    fireEvent.change(screen.getByLabelText("Amount"), {
      target: { value: "41" },
    });
    if (submitOutcome === "uncertain") {
      expect(screen.getByLabelText("Amount")).toHaveValue("40");
      expect(message).toBeVisible();
      expect(previous).not.toBeVisible();
      expect(
        screen.getByRole("button", { name: "Check original save status" }),
      ).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Back to coordinates" }),
      ).toHaveAttribute("aria-disabled", "true");
    } else {
      expect(screen.getByLabelText("Amount")).toHaveValue("41");
      expect(previous).toBeVisible();
      expect(message).not.toBeVisible();
    }
    expect(
      fixture.calls.filter((call) => call.path === "/api/submit"),
    ).toHaveLength(1);
    expect(
      fixture.calls.find((call) => call.path === "/api/submit")?.body.program
        .arguments.items,
    ).toEqual([{ description: "Original proposal", amount: "40" }]);
  },
);

it("keeps a confirmed save clean when its reread fails and recovers without another write", async () => {
  const fixture = savingDetailFixture({ failRefresh: true });
  render(<SupportingDetail app={app} catalog={catalog} />);
  await submitDetailFixture();
  fixture.publish();
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  expect(await screen.findByText("Changes saved.")).toBeVisible();
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Read saved cell" })).toBeVisible();
  expect(
    screen.queryByText("Stored total: 15.25000000"),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Preview total" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unsaved supporting-detail replacement",
    ),
  ).toBe(false);
  fixture.recover();
  fireEvent.click(screen.getByRole("button", { name: "Reload current value" }));
  expect(await screen.findByText("Stored total: 40.00000000")).toBeVisible();
  expect(screen.getByRole("button", { name: "Open" })).toBeVisible();
  expect(
    fixture.calls.filter((call) => call.path === "/api/submit"),
  ).toHaveLength(1);
});

it("discards a late saved-value read after authority changes", async () => {
  const fixture = savingDetailFixture({ holdRefresh: true });
  const view = render(<SupportingDetail app={app} catalog={catalog} />);
  await submitDetailFixture();
  fixture.publish();
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  await waitFor(() => expect(fixture.delayed()).not.toBeNull());
  view.rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        functions: {},
        revisions: { ...catalog.revisions, security: 2, commit: 3 },
      }}
    />,
  );
  expect(fixture.delayed()?.signal.aborted).toBe(true);
  await act(async () => fixture.release());
  expect(
    screen.queryByRole("region", { name: "Supporting detail" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Stored total: 40.00000000"),
  ).not.toBeInTheDocument();
  expect(
    fixture.calls.filter((call) => call.path === "/api/submit"),
  ).toHaveLength(1);
});

it("keeps newer edits dirty and retires their old pins after a later data change", async () => {
  const fixture = savingDetailFixture();
  const transition = vi.fn();
  const view = render(
    <SupportingDetail
      app={app}
      catalog={catalog}
      onRequestTransition={transition}
    />,
  );
  await submitDetailFixture();
  fixture.publish();
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  await screen.findByText("Stored total: 40.00000000");
  fireEvent.change(screen.getByLabelText("Amount"), {
    target: { value: "42.00000000" },
  });
  view.rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 3, commit: 3 },
      }}
      onRequestTransition={transition}
    />,
  );
  expect(screen.getByLabelText("Amount")).toHaveValue("42.00000000");
  expect(screen.getByRole("button", { name: "Preview total" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unsaved supporting-detail replacement",
    ),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back to coordinates" }));
  expect(transition).toHaveBeenCalledTimes(1);
  expect(
    fixture.calls.filter((call) => call.path === "/api/submit"),
  ).toHaveLength(1);
});

it("resumes a saved-value read when the catalogue catches up during that read", async () => {
  const fixture = savingDetailFixture({ holdRefresh: true });
  const view = render(<SupportingDetail app={app} catalog={catalog} />);
  await submitDetailFixture();
  fixture.publish();
  fireEvent.click(screen.getByRole("button", { name: "Refresh save status" }));
  await waitFor(() => expect(fixture.delayed()).not.toBeNull());
  const previous = fixture.delayed();
  view.rerender(
    <SupportingDetail
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 2, commit: 2 },
      }}
    />,
  );
  expect(previous?.signal.aborted).toBe(true);
  await waitFor(() => expect(fixture.delayed()).not.toBe(previous));
  await act(async () =>
    previous?.release(
      new Response(
        JSON.stringify({
          result: {
            snapshotRevision: 1,
            rows: [
              {
                members: { Account: "Travel" },
                kind: "numeric",
                amount: "15.25000000",
                numericChangeId: "original",
              },
            ],
          },
        }),
      ),
    ),
  );
  expect(
    screen.queryByText("Stored total: 15.25000000"),
  ).not.toBeInTheDocument();
  await act(async () => fixture.release());
  expect(await screen.findByText("Stored total: 40.00000000")).toBeVisible();
  expect(screen.getByLabelText("Amount")).toHaveValue("40.00000000");
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.label === "Unsaved supporting-detail replacement",
    ),
  ).toBe(false);
  expect(
    fixture.calls.filter((call) => call.path === "/api/submit"),
  ).toHaveLength(1);
});

it("moves retry focus into the directly opened editor after a failed current read", async () => {
  let fail = true;
  stubDetailFetch(
    "fetch",
    vi.fn(async (_, init) => {
      const { function: fn, arguments: args } = JSON.parse(
        String(init?.body),
      ).program;
      if (fn === "facts.cube.scan") {
        if (fail)
          return Response.json(
            { error: "Point read temporarily unavailable" },
            { status: 503 },
          );
        return Response.json({
          result: {
            rows: [
              {
                members: { Account: "Travel" },
                kind: "numeric",
                amount: "12.50000000",
                numericChangeId: "current",
              },
            ],
            snapshotRevision: 1,
          },
        });
      }
      expect(fn).toBe("facts.export.page");
      expect(args).toEqual({
        members: { Account: "Travel" },
        limit: 2,
        snapshotRevision: 1,
      });
      return Response.json({
        result: {
          rows: [
            {
              members: { Account: "Travel" },
              sourceRef: "travel",
              value: { type: "AmountLiteral", decimal: "12.50000000" },
            },
          ],
          snapshotRevision: 1,
        },
      });
    }),
  );
  render(
    <SupportingDetail
      app={app}
      catalog={catalog}
      coordinate={{ Account: "Travel" }}
      onReturnToCell={vi.fn()}
    />,
  );
  const retry = await screen.findByRole("button", {
    name: "Retry supporting detail",
  });
  fail = false;
  act(() => retry.focus());
  fireEvent.click(retry);
  await waitFor(() =>
    expect(screen.getByLabelText("Description")).toHaveFocus(),
  );
});
