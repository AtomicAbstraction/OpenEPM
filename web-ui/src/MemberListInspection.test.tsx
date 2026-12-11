import { savedCriteriaSummary } from "./MemberListCriteria";
import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemberLists } from "./MemberLists";
import { MemberListResultTable } from "./MemberListInspection";
import { canonicalMemberListExpression } from "./member-selection/selection-types";
import { resetUnsavedWorkForTests } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";
import { ApiError } from "./api";

const app = {
  workspaceId: "ws",
  applicationId: "planning",
  name: "Planning",
  status: "Active",
};
const catalog = {
  applicationAccess: {
    role: "Editor",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "alice",
  },
  functions: Object.fromEntries(
    [
      "metadata.member_list.list",
      "metadata.member_list.read",
      "metadata.member_list.evaluate",
      "metadata.member_list.save",
      "metadata.member.select",
    ].map((fn) => [fn, {}]),
  ),
  revisions: {
    metadata: 7,
    policy: 3,
    security: 1,
    schemaEpoch: 1,
    data: 1,
    commit: 1,
  },
} as unknown as ApplicationCatalog;
const item = {
  listId: "operating",
  name: "Operating accounts",
  dimensionId: "Account",
  status: "Active",
  stateToken: "a".repeat(64),
  canonicalDigest: "b".repeat(64),
  active: true,
  valid: true,
  executable: true,
  currentMetadataRevision: 7,
  policyRevision: 3,
  definition: {
    format: "openepm-member-list-v1",
    listId: "operating",
    name: "Operating accounts",
    dimensionId: "Account",
    parameters: [] as unknown[],
    expression: { kind: "explicit", memberIds: ["Costs", "Revenue"] },
  },
};
function result(ids = ["Costs", "Revenue"]) {
  return {
    listId: item.listId,
    stateToken: item.stateToken,
    canonicalDigest: item.canonicalDigest,
    dimensionId: "Account",
    memberIds: ids,
    memberCount: ids.length,
    metadataRevision: 7,
    status: "Published",
  };
}
function names(ids: string[]) {
  return {
    dimensionId: "Account",
    metadataRevision: 7,
    selectionContextToken: "c".repeat(64),
    rows: [...ids].reverse().map((id) => ({
      memberId: id,
      name: `${id} business name`,
      status: "Active",
    })),
    hasMore: false,
    nextCursor: null,
  };
}
const originalScrollIntoView = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollIntoView",
);
afterEach(() => {
  if (originalScrollIntoView)
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollIntoView",
      originalScrollIntoView,
    );
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
  resetUnsavedWorkForTests();
});

function fixture(
  selected = item,
  evaluate: () => unknown = () => result(),
  resolve?: (args: any) => unknown,
) {
  const calls: { function: string; arguments: any }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(init.body);
      calls.push(program);
      const value =
        program.function === "metadata.member_list.list"
          ? {
              memberLists: [selected],
              collectionToken: "d".repeat(64),
              nextAfterListId: null,
            }
          : program.function === "metadata.member_list.read"
            ? selected
            : program.function === "metadata.member_list.evaluate"
              ? await evaluate()
              : program.function === "metadata.member.select"
                ? names(program.arguments.expression.memberIds)
                : program.function === "metadata.member.resolve" && resolve
                  ? await resolve(program.arguments)
                  : (() => {
                      throw new Error(`Unexpected ${program.function}`);
                    })();
      return Response.json({ result: value });
    }),
  );
  return calls;
}

const inspectCatalog = {
  ...catalog,
  functions: { ...catalog.functions, "metadata.member.resolve": {} },
};
const details = (id: string, numeric: "amount" | "ratio" | null = null) => ({
  dimension_id: "Account",
  member_id: id,
  name: `${id} business name`,
  status: "Active",
  short_description: `${id} description`,
  detailed_description: "A detailed business explanation.\nA second paragraph.",
  numeric_value_kind: numeric,
});

it("inspects a member without losing supplied list parameters, order or the evaluated result", async () => {
  const selected = {
    ...item,
    definition: {
      ...item.definition,
      parameters: [{ name: "region", type: "String", required: true }],
    },
  };
  const calls = fixture(
    selected,
    () => result(),
    (args) => details(args.reference),
  );
  render(<MemberLists app={app} catalog={inspectCatalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  const parameter = await screen.findByRole("textbox", { name: /region/i });
  fireEvent.change(parameter, { target: { value: "EMEA" } });
  fireEvent.click(screen.getByRole("button", { name: "Show members" }));
  const trigger = await screen.findByRole("button", {
    name: "Show details for Costs business name",
  });
  trigger.scrollIntoView = vi.fn();
  fireEvent.click(trigger);
  const panel = await screen.findByRole("region", {
    name: "Details for member Costs",
  });
  expect(await within(panel).findByText("Costs description")).toBeVisible();
  expect(within(panel).queryByText("Numeric type")).toBeNull();
  expect(parameter).toHaveValue("EMEA");
  expect(
    calls.filter((c) => c.function === "metadata.member_list.evaluate"),
  ).toHaveLength(1);
  expect(
    calls.find((c) => c.function === "metadata.member_list.evaluate")?.arguments
      .parameters,
  ).toEqual({ region: "EMEA" });
  expect(
    calls
      .filter((c) => c.function === "metadata.member.resolve")
      .map((c) => c.arguments),
  ).toEqual([{ dimension: "Account", reference: "Costs" }]);
  fireEvent.click(
    within(panel).getByRole("button", { name: "Close member details" }),
  );
  expect(trigger).toHaveFocus();
  expect(
    screen.queryByRole("region", { name: "Details for member Costs" }),
  ).toBeNull();
  expect(parameter).toHaveValue("EMEA");
  expect(screen.getByText("2 selected members")).toBeVisible();
});

it("rejects a substituted member response and retries only when asked", async () => {
  let reads = 0;
  const calls = fixture(
    item,
    () => result(),
    () =>
      ++reads === 1 ? details("DifferentMember") : details("Costs", "ratio"),
  );
  render(<MemberLists app={app} catalog={inspectCatalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Show details for Costs business name",
    }),
  );
  await screen.findByText("Member details could not be read.");
  expect(screen.queryByText("DifferentMember description")).toBeNull();
  expect(reads).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry member details" }));
  expect(await screen.findByText("Ratio")).toBeVisible();
  expect(
    calls.filter((c) => c.function === "metadata.member_list.evaluate"),
  ).toHaveLength(1);
  expect(reads).toBe(2);
});

it("aborts old member details and hides them immediately when the page or inspection grant changes", async () => {
  const reads: {
    args: any;
    signal: AbortSignal;
    reply: (value: unknown) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, init) =>
        new Promise((resolve) => {
          const body = JSON.parse(init.body);
          reads.push({
            args: body.program.arguments,
            signal: init.signal,
            reply: (value) => resolve(Response.json({ result: value })),
          });
        }),
    ),
  );
  const props = {
    app,
    catalog: { ...catalog, functions: { "metadata.member.resolve": {} } },
    dimensionId: "Account",
    memberIds: [
      "Costs",
      "Revenue",
      ...Array.from({ length: 99 }, (_, i) => `Member-${i}`),
    ],
    page: 0,
    onPage: vi.fn(),
    onInvalidated: vi.fn(),
  };
  const view = render(<MemberListResultTable {...props} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Show details for Costs" }),
  );
  await waitFor(() => expect(reads).toHaveLength(1));
  fireEvent.click(
    screen.getByRole("button", { name: "Show details for Revenue" }),
  );
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads[0].signal.aborted).toBe(true);
  await act(async () => reads[0].reply(details("Costs")));
  expect(screen.queryByText("Costs description")).toBeNull();
  view.rerender(<MemberListResultTable {...props} page={1} />);
  expect(reads[1].signal.aborted).toBe(true);
  await act(async () => reads[1].reply(details("Revenue")));
  expect(screen.queryByText("Revenue description")).toBeNull();
  view.rerender(<MemberListResultTable {...props} />);
  expect(screen.queryByText("Loading member details…")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Show details for Costs" }),
  );
  await waitFor(() => expect(reads).toHaveLength(3));
  view.rerender(
    <MemberListResultTable
      {...props}
      catalog={{ ...props.catalog, functions: {} }}
    />,
  );
  expect(reads[2].signal.aborted).toBe(true);
  await act(async () => reads[2].reply(details("Costs")));
  expect(screen.queryByText("Costs description")).toBeNull();
  expect(screen.queryByRole("button", { name: /details for/ })).toBeNull();
  expect(props.onInvalidated).not.toHaveBeenCalled();
});

it("withdraws the list after an authorization refusal instead of offering an inspection retry", async () => {
  fixture(
    item,
    () => result(),
    () => {
      throw new ApiError(403, "MEMBER_ACCESS_DENIED");
    },
  );
  render(<MemberLists app={app} catalog={inspectCatalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Show details for Costs business name",
    }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Member-list evaluation" }),
    ).toBeNull(),
  );
  expect(
    screen.queryByRole("button", { name: "Retry member details" }),
  ).toBeNull();
});

it.each([false, true])(
  "opens directly into a criteria summary and ordered named results without a refresh or authoring form (optional input: %s)",
  async (optional) => {
    const calls = fixture({
      ...item,
      definition: {
        ...item.definition,
        parameters: optional
          ? [{ name: "region", type: "String", required: false }]
          : [],
      },
    } as typeof item);
    render(<MemberLists app={app} catalog={catalog} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Operating accounts" }),
    );
    await screen.findByText("Costs business name");
    expect(screen.queryByLabelText("Member list name")).not.toBeInTheDocument();
    const criteria = screen.getByRole("list", { name: "Selection criteria" });
    const disclosure = criteria.closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    expect(disclosure.querySelector("summary")).toHaveTextContent(
      "Saved criteria Selected members · 2",
    );
    disclosure.open = true;
    fireEvent(disclosure, new Event("toggle"));
    expect(within(criteria).getByText("Costs")).toBeVisible();
    expect(within(criteria).getByText("Revenue")).toBeVisible();
    const rows = within(
      screen.getByRole("region", { name: "Selected members" }),
    ).getAllByRole("row");
    expect(
      within(rows[1]).getByRole("rowheader", { name: "Costs" }),
    ).toBeInTheDocument();
    expect(
      within(rows[1]).getByText("Costs business name"),
    ).toBeInTheDocument();
    expect(
      within(rows[2]).getByRole("rowheader", { name: "Revenue" }),
    ).toBeInTheDocument();
    expect(
      calls.filter((call) => call.function === "metadata.member_list.evaluate"),
    ).toEqual([
      {
        languageVersion: 2,
        function: "metadata.member_list.evaluate",
        arguments: {
          listId: "operating",
          parameters: {},
          expectedMetadataRevision: 7,
        },
      },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
    fireEvent.change(screen.getByLabelText("Member list name"), {
      target: { value: "Changed" },
    });
    expect(
      screen.queryByRole("region", { name: "Member-list evaluation" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
    ).toBeDisabled();
  },
);

it.each(["required parameter", "unknown declaration", "inactive"])(
  "does not silently evaluate a list with %s",
  async (kind) => {
    const selected = {
      ...item,
      executable: kind !== "inactive",
      definition: {
        ...item.definition,
        parameters:
          kind === "unknown declaration"
            ? undefined
            : kind === "inactive"
              ? []
              : [
                  {
                    name: "region",
                    type: "String",
                    required: kind === "required parameter",
                  },
                ],
      },
    };
    const calls = fixture(selected as typeof item);
    render(<MemberLists app={app} catalog={catalog} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Operating accounts" }),
    );
    await screen.findByRole("region", { name: "Saved selection criteria" });
    expect(
      calls.some((call) => call.function === "metadata.member_list.evaluate"),
    ).toBe(false);
  },
);

it("does not display partial or substituted member results as an empty or successful selection", async () => {
  fixture(item, () => ({ ...result(), memberIds: ["Costs", "Costs"] }));
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "could not be read completely",
  );
  expect(
    screen.queryByRole("region", { name: "Member-list evaluation" }),
  ).not.toBeInTheDocument();
});

it("cancels a late automatic result when the selected definition is closed", async () => {
  let finish!: (value: unknown) => void;
  fixture(
    item,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  await screen.findByText("Reading members from the saved criteria…");
  fireEvent.click(screen.getByRole("button", { name: "Close member list" }));
  await act(async () => {
    finish(result());
  });
  expect(
    screen.queryByRole("region", { name: "Member-list evaluation" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("2 selected members")).not.toBeInTheDocument();
});

it("reads names for only the visible 100 IDs and rejects a late prior-page response", async () => {
  const ids = Array.from({ length: 101 }, (_, i) => `Account${i}`);
  const invalidated = vi.fn();
  let finish!: (value: Response) => void;
  const requests: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(init.body);
      requests.push(program.arguments);
      if (requests.length === 1)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return Response.json({
        result: names(program.arguments.expression.memberIds),
      });
    }),
  );
  const props = {
    app,
    catalog,
    dimensionId: "Account",
    memberIds: ids,
    onPage: vi.fn(),
    onInvalidated: invalidated,
  };
  const view = render(<MemberListResultTable {...props} page={0} />);
  await waitFor(() => expect(requests).toHaveLength(1));
  view.rerender(<MemberListResultTable {...props} page={1} />);
  await screen.findByText("Account100 business name");
  await act(async () => {
    finish(Response.json({ result: names(ids.slice(0, 100)) }));
  });
  expect(
    requests.map((request) => request.expression.memberIds.length),
  ).toEqual([100, 1]);
  expect(requests[0]).toMatchObject({
    expectedMetadataRevision: 7,
    expectedPolicyRevision: 3,
    expectedSecurityRevision: 1,
  });
  expect(screen.queryByText("Account0 business name")).not.toBeInTheDocument();
  expect(screen.getByText("Account100 business name")).toBeInTheDocument();
  expect(invalidated).not.toHaveBeenCalled();
});

it("withdraws the selected list when its authorized name read reports lost access", async () => {
  const original = fixture();
  const fetchFixture = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.member.select")
        return Response.json(
          {
            code: "MEMBER_SELECTION_FORBIDDEN",
            message: "Member access changed.",
          },
          { status: 403 },
        );
      return fetchFixture(url, init);
    }),
  );
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Member access changed",
  );
  expect(
    screen.queryByRole("article", { name: "Member list detail" }),
  ).not.toBeInTheDocument();
  expect(
    original.filter(
      (call) => call.function === "metadata.member_list.evaluate",
    ),
  ).toHaveLength(1);
});

it("keeps the verified IDs when a name response substitutes an unrelated member", async () => {
  fixture();
  const fetchFixture = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.member.select")
        return Response.json({ result: names(["Costs", "Unrelated"]) });
      return fetchFixture(url, init);
    }),
  );
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  await screen.findByText(
    "Member names are unavailable. The saved selection’s member IDs are shown.",
  );
  const region = within(
    screen.getByRole("region", { name: "Selected members" }),
  );
  expect(
    region.getByRole("rowheader", { name: "Revenue" }),
  ).toBeInTheDocument();
  expect(region.queryByText("Unrelated business name")).not.toBeInTheDocument();
});

it("distinguishes a successful empty result from loading and makes no empty name lookup", async () => {
  const calls = fixture(item, () => result([]));
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Operating accounts" }),
  );
  await screen.findByText(
    "No members match the saved criteria and supplied parameters.",
  );
  expect(screen.getByText("0 selected members")).toBeInTheDocument();
  expect(
    screen.queryByText("Reading members from the saved criteria…"),
  ).not.toBeInTheDocument();
  expect(calls.some((call) => call.function === "metadata.member.select")).toBe(
    false,
  );
});

it("describes nested saved parameters without making them valid inline selectors", () => {
  const expression = {
    kind: "difference",
    source: { kind: "parameter", name: "region" },
    subtract: { kind: "explicit", memberIds: ["Closed"] },
  };
  expect(savedCriteriaSummary(expression)).toBe(
    "(Members supplied by parameter “region”) excluding (1 explicitly selected member, in saved order)",
  );
  expect(() => canonicalMemberListExpression(expression)).toThrow();
  expect(savedCriteriaSummary({ kind: "future-selector" })).toBeNull();
});

it("describes ordered parameterized lists without passing a saved parameter into the inline grammar", () => {
  const expression = {
    kind: "order",
    source: { kind: "parameter", name: "Target" },
    by: "name",
    direction: "descending",
    attributeId: null,
  };
  expect(savedCriteriaSummary(expression)).toBe(
    "Members supplied by parameter “Target” · ordered by name descending",
  );
  expect(() => canonicalMemberListExpression(expression)).toThrow();
});

it("locates a member by name across a large saved result without scanning all names or changing order", async () => {
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scroll,
  });
  const ids = Array.from({ length: 100_000 }, (_, index) => `Account${index}`);
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(init.body);
      calls.push(program);
      return Response.json({
        result:
          program.function === "metadata.member.resolve"
            ? details("Account99999")
            : names(program.arguments.expression.memberIds),
      });
    }),
  );
  function Workspace() {
    const [page, setPage] = useState(0);
    return (
      <MemberListResultTable
        app={app}
        catalog={inspectCatalog}
        dimensionId="Account"
        memberIds={ids}
        page={page}
        onPage={setPage}
        onInvalidated={vi.fn()}
      />
    );
  }
  render(<Workspace />);
  await screen.findByText("Account0 business name");
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Member name or ID" }),
    { target: { value: "Account99999 business name" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Find member" }));
  const target = await screen.findByRole("button", {
    name: "Show details for Account99999 business name",
  });
  await waitFor(() => expect(target).toHaveFocus());
  expect(screen.getByText("100000", { selector: "td" })).toBeVisible();
  expect(
    screen.getByText(
      "Found Account99999 business name at position 100000 of 100000.",
    ),
  ).toBeVisible();
  expect(screen.queryByText("Account0 business name")).toBeNull();
  expect(calls.map((call) => call.function)).toEqual([
    "metadata.member.select",
    "metadata.member.resolve",
    "metadata.member.select",
  ]);
  const reads = calls.filter(
    (call) => call.function === "metadata.member.select",
  );
  expect(
    reads.map((call) => call.arguments.expression.memberIds.length),
  ).toEqual([100, 100]);
  expect(reads[1].arguments.expression.memberIds).toEqual(ids.slice(99_900));
});

it.each(["outside", "unknown", "substituted"])(
  "keeps the current page when lookup is %s",
  async (kind) => {
    const ids = Array.from({ length: 101 }, (_, index) => `Account${index}`);
    const onPage = vi.fn();
    const invalidated = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (kind === "unknown")
          throw new ApiError(400, "UNKNOWN_OR_AMBIGUOUS_MEMBER");
        return Response.json({
          result: details(kind === "outside" ? "Outside" : "WrongMember"),
        });
      }),
    );
    render(
      <MemberListResultTable
        app={app}
        catalog={{ ...catalog, functions: { "metadata.member.resolve": {} } }}
        dimensionId="Account"
        memberIds={ids}
        page={1}
        onPage={onPage}
        onInvalidated={invalidated}
      />,
    );
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Member name or ID" }),
      { target: { value: kind === "outside" ? "Outside" : "Account0" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Find member" }));
    await screen.findByText(
      kind === "outside"
        ? "Outside business name is not in these selected members."
        : kind === "unknown"
          ? "No unique member matches “Account0”. Enter its exact name or ID."
          : "The member could not be found. Try again.",
    );
    expect(
      screen.getByRole("button", { name: "Show details for Account100" }),
    ).toBeVisible();
    expect(onPage).not.toHaveBeenCalled();
    expect(invalidated).not.toHaveBeenCalled();
  },
);

it.each(["input", "page", "results", "identity", "permission", "unmount"])(
  "ignores a late member lookup after %s changes",
  async (change) => {
    const ids = Array.from({ length: 101 }, (_, index) => `Account${index}`);
    let finish!: (value: Response) => void;
    let signal!: AbortSignal;
    const onPage = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url, init) =>
          new Promise<Response>((resolve) => {
            finish = resolve;
            signal = init.signal;
          }),
      ),
    );
    const props = {
      app,
      catalog: { ...catalog, functions: { "metadata.member.resolve": {} } },
      dimensionId: "Account",
      memberIds: ids,
      page: 0,
      onPage,
      onInvalidated: vi.fn(),
    };
    const view = render(<MemberListResultTable {...props} />);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Member name or ID" }),
      { target: { value: "Account100" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Find member" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    if (change === "input")
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Member name or ID" }),
        { target: { value: "Account0" } },
      );
    else if (change === "page")
      view.rerender(<MemberListResultTable {...props} page={1} />);
    else if (change === "results")
      view.rerender(
        <MemberListResultTable {...props} memberIds={[...ids].reverse()} />,
      );
    else if (change === "identity")
      view.rerender(
        <MemberListResultTable
          {...props}
          catalog={{
            ...props.catalog,
            applicationAccess: {
              ...catalog.applicationAccess,
              subjectId: "bob",
            },
          }}
        />,
      );
    else if (change === "permission")
      view.rerender(
        <MemberListResultTable
          {...props}
          catalog={{ ...props.catalog, functions: {} }}
        />,
      );
    else view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () =>
      finish(Response.json({ result: details("Account100") })),
    );
    expect(onPage).not.toHaveBeenCalled();
    expect(screen.queryByText(/Found Account100/)).toBeNull();
  },
);

it("withdraws results when the member locator loses authorization", async () => {
  const invalidated = vi.fn();
  const denied = new ApiError(403, "AUTHORIZATION_DENIED");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw denied;
    }),
  );
  render(
    <MemberListResultTable
      app={app}
      catalog={{ ...catalog, functions: { "metadata.member.resolve": {} } }}
      dimensionId="Account"
      memberIds={Array.from({ length: 101 }, (_, i) => `Account${i}`)}
      page={0}
      onPage={vi.fn()}
      onInvalidated={invalidated}
    />,
  );
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Member name or ID" }),
    { target: { value: "Account100" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Find member" }));
  await waitFor(() => expect(invalidated).toHaveBeenCalledWith(denied));
  expect(
    screen.queryByText("The member could not be found. Try again."),
  ).toBeNull();
});

it.each(["one page", "no resolver"])(
  "does not add a locator for %s",
  (reason) => {
    render(
      <MemberListResultTable
        app={app}
        catalog={{
          ...catalog,
          functions:
            reason === "one page" ? { "metadata.member.resolve": {} } : {},
        }}
        dimensionId="Account"
        memberIds={Array.from(
          { length: reason === "one page" ? 100 : 101 },
          (_, i) => `Account${i}`,
        )}
        page={0}
        onPage={vi.fn()}
        onInvalidated={vi.fn()}
      />,
    );
    expect(screen.queryByRole("searchbox")).toBeNull();
  },
);

it.each(["opening", "closing"])(
  "cancels pending location when %s a member inspection",
  async (action) => {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    let finish!: (value: Response) => void;
    let lookupSignal!: AbortSignal;
    const onPage = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init) => {
        const { program } = JSON.parse(init.body);
        if (program.arguments.reference === "Account100") {
          lookupSignal = init.signal;
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        }
        return Promise.resolve(Response.json({ result: details("Account0") }));
      }),
    );
    render(
      <MemberListResultTable
        app={app}
        catalog={{ ...catalog, functions: { "metadata.member.resolve": {} } }}
        dimensionId="Account"
        memberIds={Array.from({ length: 101 }, (_, i) => `Account${i}`)}
        page={0}
        onPage={onPage}
        onInvalidated={vi.fn()}
      />,
    );
    if (action === "closing") {
      fireEvent.click(
        screen.getByRole("button", { name: "Show details for Account0" }),
      );
      await screen.findByText("Account0 description");
    }
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Member name or ID" }),
      { target: { value: "Account100" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Find member" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    fireEvent.click(
      screen.getByRole("button", {
        name:
          action === "opening"
            ? "Show details for Account0"
            : "Close member details",
      }),
    );
    expect(lookupSignal.aborted).toBe(true);
    await act(async () =>
      finish(Response.json({ result: details("Account100") })),
    );
    expect(onPage).not.toHaveBeenCalled();
    expect(screen.queryByText(/Found Account100/)).toBeNull();
    if (action === "opening")
      expect(await screen.findByText("Account0 description")).toBeVisible();
    else
      expect(
        screen.queryByRole("region", { name: "Details for member Account0" }),
      ).toBeNull();
  },
);
