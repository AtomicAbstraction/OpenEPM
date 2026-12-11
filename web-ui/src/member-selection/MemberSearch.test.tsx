import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemberSelectionDialog } from "./MemberSelectionDialog";
import type { ApplicationCatalog } from "../types";

afterEach(() => vi.unstubAllGlobals());
const app = {
  workspaceId: "w",
  applicationId: "a",
  name: "Plan",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Reader",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "planner",
  },
  enabledCapabilities: [],
  functions: { "metadata.member.select": {} },
  revisions: { metadata: 8, policy: 2, security: 3, data: 1, commit: 8 },
};
const request = {
  dimensionId: "Entity",
  dimensionName: "Entity",
  metadataRevision: 8,
  cardinality: { kind: "exactly-one" as const },
  capability: {
    allowExplicitMembers: true,
    allowHierarchySelector: false,
    allowNamedMemberList: false,
    allowAttributeSelector: false,
    allowInlineExpression: false,
    allowExclusion: false,
    orderMatters: false,
  },
  initial: null,
};
const rows = Array.from({ length: 205 }, (_, i) => ({
  memberId: `E${String(i).padStart(3, "0")}`,
  name: i === 204 ? "Swiss operating company" : `Operating company ${i}`,
  status: "Active",
  shortDescription: "Regional reporting entity",
}));
const scope = {
  kind: "scope",
  scope: "dimension",
  dimensionId: "Entity",
  hierarchyId: null,
  name: "Entity",
  shortDescription: "",
  semanticDescription: "",
  businessCoordinate: false,
  supportedOperations: ["top", "all"],
};
const page = (
  items: typeof rows,
  cursor: string | null = null,
  top = false,
) => ({
  dimensionId: "Entity",
  metadataRevision: 8,
  selectionContextToken: "a".repeat(64),
  resultKind: top ? "scope" : "unique_member",
  scope,
  rows: items,
  hasMore: cursor !== null,
  nextCursor: cursor,
});
const response = (result: unknown) => Response.json({ result });
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
async function start() {
  const onApply = vi.fn();
  const view = render(
    <MemberSelectionDialog
      app={app}
      catalog={catalog}
      request={request}
      members={[]}
      onCancel={vi.fn()}
      onApply={onApply}
    />,
  );
  await screen.findByRole("button", { name: "All active members" });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  return { ...view, onApply };
}
it("finds a member beyond the first page and never reports absence while the catalogue is incomplete", async () => {
  const pending = deferred<Response>();
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: unknown, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      calls.push(args);
      if (args.expression?.operation === "top")
        return Promise.resolve(response(page([], null, true)));
      if (args.cursor === "next") return pending.promise;
      if (args.cursor === "last")
        return Promise.resolve(response(page(rows.slice(200))));
      expect(args.expression).toMatchObject({
        kind: "navigation",
        operation: "all",
        scope: "dimension",
      });
      expect(args).toMatchObject({
        expectedMetadataRevision: 8,
        expectedSecurityRevision: 3,
        expectedPolicyRevision: 2,
        selectionContext: { expectedToken: "a".repeat(64) },
      });
      return Promise.resolve(response(page(rows.slice(0, 100), "next")));
    }),
  );
  const { onApply } = await start();
  fireEvent.change(screen.getByRole("textbox", { name: "Find a member" }), {
    target: { value: "swiss" },
  });
  await waitFor(() =>
    expect(calls.some((a) => a.cursor === "next")).toBe(true),
  );
  expect(screen.getByText(/Reading members for search/)).toBeVisible();
  expect(screen.queryByText("No members match this search.")).toBeNull();
  await act(async () =>
    pending.resolve(response(page(rows.slice(100, 200), "last"))),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Swiss operating company/ }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Apply selection" }));
  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({
      dimensionId: "Entity",
      metadataRevision: 8,
      include: { kind: "member", memberId: "E204" },
      exclude: null,
    }),
  );
  expect(calls).toHaveLength(4);
});
it("renders a bounded number of matches and searches the complete set when filtering", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: unknown, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      if (args.expression?.operation === "top")
        return Promise.resolve(response(page([], null, true)));
      const start =
        args.cursor === "next" ? 100 : args.cursor === "last" ? 200 : 0;
      return Promise.resolve(
        response(
          page(
            rows.slice(start, start + 100),
            start === 0 ? "next" : start === 100 ? "last" : null,
          ),
        ),
      );
    }),
  );
  await start();
  const more = await screen.findByRole("button", {
    name: "Show more matches (100 of 205)",
  });
  const available = within(
    screen.getByRole("region", { name: "Available Entity members" }),
  );
  expect(
    available.getAllByRole("button", {
      name: /Operating company|Swiss operating company/,
    }),
  ).toHaveLength(100);
  fireEvent.click(more);
  expect(
    available.getAllByRole("button", {
      name: /Operating company|Swiss operating company/,
    }),
  ).toHaveLength(200);
  fireEvent.change(screen.getByRole("textbox", { name: "Find a member" }), {
    target: { value: "E204" },
  });
  expect(
    available.getByRole("button", { name: /Swiss operating company/ }),
  ).toBeVisible();
});
it("requires an explicit retry after a failed search and rejects results from an old application", async () => {
  const old = deferred<Response>();
  let searches = 0;
  const fetch = vi.fn((_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const args = body.program.arguments;
    if (args.expression.operation === "top")
      return Promise.resolve(response(page([], null, true)));
    searches++;
    if (searches === 1)
      return Promise.resolve(
        Response.json({ code: "READ_FAILED" }, { status: 503 }),
      );
    if (searches === 2) return old.promise;
    return Promise.resolve(response(page([])));
  });
  vi.stubGlobal("fetch", fetch);
  const view = await start();
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry member search" }),
  );
  await waitFor(() => expect(searches).toBe(2));
  const signal = fetch.mock.calls.at(-1)![1].signal;
  view.rerender(
    <MemberSelectionDialog
      app={{ ...app, applicationId: "b" }}
      catalog={catalog}
      request={request}
      members={[]}
      onCancel={vi.fn()}
      onApply={view.onApply}
    />,
  );
  await screen.findByText("No members match this search.");
  expect(signal?.aborted).toBe(true);
  await act(async () => old.resolve(response(page(rows))));
  expect(
    screen.queryByRole("button", { name: /Swiss operating company/ }),
  ).toBeNull();
  expect(searches).toBe(3);
  expect(view.onApply).not.toHaveBeenCalled();
});
