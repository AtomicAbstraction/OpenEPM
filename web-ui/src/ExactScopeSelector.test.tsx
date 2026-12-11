import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ExactScopeSelector } from "./ExactScopeSelector";
import type { ApplicationCatalog } from "./types";

vi.mock("./member-selection/MemberSelectionDialog", () => ({
  MemberSelectionDialog: ({ request }: { request: { initial: unknown } }) => (
    <div role="dialog" aria-label="Member picker">
      {JSON.stringify(request.initial)}
    </div>
  ),
}));
afterEach(() => vi.unstubAllGlobals());
const app = {
  workspaceId: "w",
  applicationId: "a",
  name: "Plan",
  status: "Active",
};
const dimensions = [
  {
    dimension_id: "Entity",
    name: "Entity",
    model_role: "Entity",
    status: "Active",
  },
];
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "admin",
  },
  enabledCapabilities: [],
  revisions: {
    metadata: 8,
    policy: 2,
    security: 3,
    data: 1,
    commit: 8,
    schemaEpoch: 413,
  },
  functions: { "metadata.member.list": {}, "metadata.member.select": {} },
};
const page = {
  rows: [{ member_id: "North", name: "Northern operations", status: "Active" }],
  metadataRevision: 8,
  nextAfterMemberId: null,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function choose() {
  fireEvent.change(screen.getByRole("combobox", { name: /Add dimension/ }), {
    target: { value: "Entity" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Choose member" }));
}
it("retains a pending dimension choice through an equivalent supplied list and clears it for a new revision", () => {
  const props = {
    app,
    catalog,
    dimensions,
    metadataRevision: 8,
    value: {},
    onChange: vi.fn(),
  };
  const view = render(<ExactScopeSelector {...props} />);
  const select = () => screen.getByRole("combobox", { name: "Add dimension" });
  fireEvent.change(select(), { target: { value: "Entity" } });
  expect(select()).toHaveValue("Entity");
  view.rerender(
    <ExactScopeSelector
      {...props}
      dimensions={dimensions.map((row) => ({ ...row }))}
    />,
  );
  expect(select()).toHaveValue("Entity");
  expect(screen.getByRole("button", { name: "Choose member" })).toBeEnabled();
  view.rerender(
    <ExactScopeSelector
      {...props}
      metadataRevision={9}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, metadata: 9 } }}
    />,
  );
  expect(select()).toHaveValue("");
  expect(screen.getByRole("button", { name: "Choose member" })).toBeDisabled();
});

it("restarts dimension-source ownership and ignores a departed internal read", async () => {
  const pending = deferred<Response>();
  const fetchMock = vi.fn(
    (_url: RequestInfo | URL, _init?: RequestInit) => pending.promise,
  );
  vi.stubGlobal("fetch", fetchMock);
  const props = {
    app,
    catalog: {
      ...catalog,
      functions: { ...catalog.functions, "metadata.dimension.list": {} },
    },
    dimensions,
    metadataRevision: 8,
    value: {},
    onChange: vi.fn(),
  };
  const view = render(<ExactScopeSelector {...props} />);
  choose();
  expect(screen.getByRole("dialog")).toBeVisible();
  view.rerender(<ExactScopeSelector {...props} dimensions={undefined} />);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  view.rerender(<ExactScopeSelector {...props} />);
  fireEvent.change(screen.getByRole("combobox", { name: "Add dimension" }), {
    target: { value: "Entity" },
  });
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () =>
    pending.resolve(
      Response.json({
        result: {
          metadataRevision: 8,
          rows: [],
          nextAfterDimensionId: null,
        },
      }),
    ),
  );
  expect(screen.getByRole("combobox", { name: "Add dimension" })).toHaveValue(
    "Entity",
  );
  expect(screen.getByRole("button", { name: "Choose member" })).toBeEnabled();
});

it("keeps dimension entry unavailable until its supplied revision matches current metadata", () => {
  const props = { app, catalog, dimensions, value: {}, onChange: vi.fn() };
  const view = render(<ExactScopeSelector {...props} metadataRevision={7} />);
  expect(
    screen.getByRole("combobox", { name: "Add dimension" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "Choose member" })).toBeDisabled();
  view.rerender(<ExactScopeSelector {...props} metadataRevision={8} />);
  expect(screen.getByRole("combobox", { name: "Add dimension" })).toBeEnabled();
  fireEvent.change(screen.getByRole("combobox", { name: "Add dimension" }), {
    target: { value: "Entity" },
  });
  expect(screen.getByRole("button", { name: "Choose member" })).toBeEnabled();
});

it("opens native selection without reading the whole member catalogue or preselecting a business member", async () => {
  const pending = deferred<Response>();
  const fetch = vi.fn(() => pending.promise);
  vi.stubGlobal("fetch", fetch);
  render(
    <ExactScopeSelector
      app={app}
      catalog={catalog}
      dimensions={dimensions}
      metadataRevision={8}
      value={{}}
      onChange={vi.fn()}
    />,
  );
  choose();
  expect(screen.queryByRole("dialog")).toHaveTextContent("null");
  expect(fetch).not.toHaveBeenCalled();
  await act(async () =>
    pending.resolve(new Response(JSON.stringify({ result: page }))),
  );
});
it("does not reopen an old fallback selection after the application changes", async () => {
  const pending = deferred<Response>();
  const fetch = vi.fn(() => pending.promise);
  vi.stubGlobal("fetch", fetch);
  const fallback = { ...catalog, functions: { "metadata.member.list": {} } };
  const props = {
    app,
    catalog: fallback,
    dimensions,
    metadataRevision: 8,
    value: {},
    onChange: vi.fn(),
  };
  const view = render(<ExactScopeSelector {...props} />);
  choose();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  view.rerender(
    <ExactScopeSelector {...props} app={{ ...app, applicationId: "b" }} />,
  );
  await act(async () =>
    pending.resolve(new Response(JSON.stringify({ result: page }))),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("reads just the exact selected name and discards a late response after authority changes", async () => {
  const pending = deferred<Response>();
  const calls: any[] = [];
  const result = (name: string) => ({
    dimensionId: "Entity",
    metadataRevision: 8,
    selectionContextToken: "a".repeat(64),
    rows: [{ memberId: "North", name, status: "Active", shortDescription: "" }],
    hasMore: false,
    nextCursor: null,
  });
  const fetch = vi.fn((_url: unknown, init: RequestInit) => {
    const args = JSON.parse(String(init.body)).program.arguments;
    calls.push(args);
    return calls.length === 1
      ? pending.promise
      : Promise.resolve(
          Response.json({ result: result("Current regional name") }),
        );
  });
  vi.stubGlobal("fetch", fetch);
  const props = {
    app,
    catalog,
    dimensions,
    metadataRevision: 8,
    value: { Entity: "North" },
    onChange: vi.fn(),
  };
  const view = render(<ExactScopeSelector {...props} />);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0]).toMatchObject({
    dimensionId: "Entity",
    expression: { kind: "explicit", memberIds: ["North"] },
    expectedMetadataRevision: 8,
    expectedPolicyRevision: 2,
    expectedSecurityRevision: 3,
    expectedSchemaEpoch: 413,
  });
  const signal = fetch.mock.calls[0][1].signal;
  view.rerender(
    <ExactScopeSelector
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, policy: 4 } }}
    />,
  );
  await screen.findByText("Current regional name");
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    pending.resolve(
      Response.json({ result: result("Obsolete regional name") }),
    ),
  );
  expect(screen.queryByText("Obsolete regional name")).toBeNull();
  expect(props.onChange).not.toHaveBeenCalled();
});

it("leaves the selected identifier intact when its exact name cannot be read", async () => {
  const onChange = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          dimensionId: "Entity",
          metadataRevision: 8,
          selectionContextToken: "a".repeat(64),
          rows: [
            { memberId: "Different", name: "Wrong name", status: "Active" },
          ],
          hasMore: false,
          nextCursor: null,
        },
      }),
    ),
  );
  render(
    <ExactScopeSelector
      app={app}
      catalog={catalog}
      dimensions={dimensions}
      metadataRevision={8}
      value={{ Entity: "North" }}
      onChange={onChange}
    />,
  );
  await screen.findByText("North · Name unavailable");
  expect(screen.queryByText("Wrong name")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it("cancels a pending fallback picker when its owning operation disables the scope", async () => {
  const pending = deferred<Response>();
  const fetch = vi.fn(() => pending.promise);
  vi.stubGlobal("fetch", fetch);
  const props = {
    app,
    catalog: { ...catalog, functions: { "metadata.member.list": {} } },
    dimensions,
    metadataRevision: 8,
    value: {},
    onChange: vi.fn(),
  };
  const view = render(<ExactScopeSelector {...props} />);
  choose();
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  view.rerender(<ExactScopeSelector {...props} disabled />);
  await act(async () => pending.resolve(Response.json({ result: page })));
  view.rerender(<ExactScopeSelector {...props} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(props.onChange).not.toHaveBeenCalled();
});
