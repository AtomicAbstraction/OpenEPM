import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GridMemberListRecovery } from "./GridMemberListRecovery";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Planning",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Reader",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "reader",
  },
  enabledCapabilities: [],
  functions: { "metadata.member_list.read": {} },
  revisions: { metadata: 7, policy: 3, security: 1, data: 1, commit: 4 },
};
const reference = { listId: "scenarios", dimensionId: "Scenario" };
const detail = (listId = "scenarios", overrides = {}) => ({
  listId,
  dimensionId: "Scenario",
  name: "Planning scenarios",
  stateToken: "a".repeat(64),
  canonicalDigest: "b".repeat(64),
  status: "Inactive",
  active: false,
  definition: {},
  currentMetadataRevision: 7,
  policyRevision: 3,
  ...overrides,
});
const response = (value: unknown) => Response.json({ result: value });
afterEach(() => vi.unstubAllGlobals());

it("uses one current authorized read per list and keeps the selected dimension", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => response(detail()));
  vi.stubGlobal("fetch", fetcher);
  const open = vi.fn();
  render(
    <GridMemberListRecovery
      app={app}
      catalog={catalog}
      references={[reference, { ...reference, dimensionId: "Product" }]}
      disabled={false}
      onOpen={open}
    />,
  );
  const buttons = await screen.findAllByRole("button", {
    name: "Open Planning scenarios",
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Inactive")).toBeVisible();
  expect(screen.getByText("Different dimension")).toBeVisible();
  fireEvent.click(buttons[1]);
  expect(open).toHaveBeenCalledWith({
    listId: "scenarios",
    dimensionId: "Product",
  });
  const request = JSON.parse(fetcher.mock.calls[0][1]!.body as string);
  expect(request).toMatchObject({
    workspaceId: "ws",
    applicationId: "app",
    program: {
      function: "metadata.member_list.read",
      arguments: { listId: "scenarios" },
    },
  });
});

it("bounds concurrent reads and cancels live and queued work when access is withdrawn", async () => {
  const pending: { finish: (value: Response) => void; signal: AbortSignal }[] =
    [];
  const fetcher = vi.fn(
    (_url, init) =>
      new Promise<Response>((finish) =>
        pending.push({ finish, signal: init.signal }),
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  const references = Array.from({ length: 12 }, (_, i) => ({
    ...reference,
    listId: `list-${i}`,
  }));
  const props = { app, catalog, references, disabled: false, onOpen: vi.fn() };
  const view = render(<GridMemberListRecovery {...props} />);
  await waitFor(() => expect(pending).toHaveLength(4));
  await act(async () => pending[0].finish(response(detail("list-0"))));
  await waitFor(() => expect(pending).toHaveLength(5));
  await screen.findByRole("button", { name: "Open Planning scenarios" });
  view.rerender(
    <GridMemberListRecovery
      {...props}
      catalog={{
        ...catalog,
        functions: {},
        revisions: { ...catalog.revisions, security: 2 },
      }}
    />,
  );
  expect(screen.queryByText("Planning scenarios")).not.toBeInTheDocument();
  expect(pending.every((item) => item.signal.aborted)).toBe(true);
  await act(async () => {
    pending
      .slice(1)
      .forEach((item, i) => item.finish(response(detail(`list-${i + 1}`))));
  });
  expect(fetcher).toHaveBeenCalledTimes(5);
  expect(screen.queryByText("Planning scenarios")).not.toBeInTheDocument();
});

it.each([
  ["wrong identity", () => response(detail("another-list"))],
  [
    "stale context",
    () => response(detail("scenarios", { currentMetadataRevision: 6 })),
  ],
  [
    "temporary failure",
    () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }),
  ],
])(
  "does not publish %s details and permits an explicit retry",
  async (_name, failed) => {
    const fetcher = vi
      .fn()
      .mockImplementationOnce(failed)
      .mockImplementationOnce(() => response(detail()));
    vi.stubGlobal("fetch", fetcher);
    render(
      <GridMemberListRecovery
        app={app}
        catalog={catalog}
        references={[reference]}
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    const retry = await screen.findByRole("button", {
      name: "Retry list details",
    });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(screen.queryByText("Planning scenarios")).not.toBeInTheDocument();
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Open Planning scenarios" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

it.each([401, 403, 404])(
  "keeps unavailable details opaque after HTTP %s",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            code:
              status === 404
                ? "MEMBER_LIST_NOT_FOUND"
                : "APPLICATION_ACTION_REQUIRED",
          },
          { status },
        ),
      ),
    );
    render(
      <GridMemberListRecovery
        app={app}
        catalog={catalog}
        references={[reference]}
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    await screen.findByText("Unavailable");
    expect(screen.queryByText("Planning scenarios")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Retry list details" }),
    ).not.toBeInTheDocument();
  },
);

it.each(["constructor", "toString"])(
  "treats the valid list ID %s as pending until its own detail arrives",
  async (listId) => {
    let finish!: (value: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      ),
    );
    render(
      <GridMemberListRecovery
        app={app}
        catalog={catalog}
        references={[{ ...reference, listId }]}
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("Checking…")).toBeVisible();
    expect(screen.queryByText("Different dimension")).not.toBeInTheDocument();
    await act(async () => finish(response(detail(listId))));
    await screen.findByRole("button", { name: "Open Planning scenarios" });
    expect(screen.getByText("Inactive")).toBeVisible();
  },
);
