import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, readProgram } from "./api";
import {
  WorkflowStarter,
  WORKFLOW_LIST,
  WORKFLOW_READ,
} from "./WorkflowStarter";

vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  readProgram: vi.fn(),
}));
afterEach(() => vi.resetAllMocks());
const scope = { workspaceId: "ws", applicationId: "app" };
const token = "c".repeat(64);
const workflow = (id: string) => ({
  flowId: id,
  name: `Regional close ${id}`,
  status: "Active" as const,
  stateToken: "a".repeat(64),
  definitionDigest: "b".repeat(64),
});
const page = (id: string, next: string | null = null) => ({
  workflows: [workflow(id)],
  collectionToken: token,
  nextAfterFlowId: next,
});
const reviewed = (id: string) => ({
  ...workflow(id),
  metadataRevision: 2,
  policyRevision: 3,
  schemaEpoch: 413,
  definition: { ...scope, flowId: id },
});
function setup() {
  const onStart = vi.fn(async () => undefined);
  const props = {
    scope,
    active: true,
    blocked: false,
    activityDraft: false,
    onStart,
  };
  return { ...render(<WorkflowStarter {...props} />), props, onStart };
}
function search(value: string) {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
}
const row = (id: string) =>
  screen.findByRole("button", {
    name: `Select workflow Regional close ${id} ${id}`,
  });
const args = () =>
  vi
    .mocked(readProgram)
    .mock.calls.filter((call) => call[1] === WORKFLOW_LIST)
    .map((call) => call[2]);

it("searches the whole native collection only on submit and preserves exact search pins on previous pages", async () => {
  vi.mocked(readProgram).mockImplementation(async (_scope, fn, parameters) => {
    expect(fn).toBe(WORKFLOW_LIST);
    if (!parameters.query) return page("001", "001") as never;
    return page(
      parameters.afterFlowId ? "120" : "078",
      parameters.afterFlowId ? null : "078",
    ) as never;
  });
  const { onStart } = setup();
  await row("001");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Regional" },
  });
  expect(args()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await row("078");
  fireEvent.click(screen.getByRole("button", { name: "Next workflow page" }));
  await row("120");
  expect(screen.getByText("1 on this page for “Regional”")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Next workflow page" }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Previous workflow page" }),
  );
  await row("078");
  expect(
    screen.getByRole("heading", { name: "Published workflows" }),
  ).toHaveFocus();
  expect(args()).toEqual([
    { limit: 50, status: "Active" },
    { limit: 50, status: "Active", query: "Regional" },
    {
      limit: 50,
      status: "Active",
      query: "Regional",
      afterFlowId: "078",
      collectionToken: token,
    },
    { limit: 50, status: "Active", query: "Regional", collectionToken: token },
  ]);
  expect(onStart).not.toHaveBeenCalled();
});

it("keeps the search when a collection changes, then clears it without losing keyboard focus", async () => {
  vi.mocked(readProgram).mockImplementation(async (_scope, _fn, parameters) => {
    if (parameters.afterFlowId)
      throw new ApiError(409, "APPLICATION_WORKFLOW_COLLECTION_CHANGED");
    return page(
      parameters.query ? "078" : "001",
      parameters.query ? "078" : "001",
    ) as never;
  });
  setup();
  await row("001");
  search("Regional");
  await row("078");
  fireEvent.click(screen.getByRole("button", { name: "Next workflow page" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The workflow list changed",
  );
  fireEvent.click(screen.getByRole("button", { name: "First workflow page" }));
  await row("078");
  expect(args().at(-1)).toEqual({
    limit: 50,
    status: "Active",
    query: "Regional",
  });
  const clear = screen.getByRole("button", { name: "Clear search" });
  clear.focus();
  fireEvent.click(clear);
  await row("001");
  expect(screen.getByRole("searchbox")).toHaveFocus();
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(args().at(-1)).toEqual({ limit: 50, status: "Active" });
});

it("discards a late search response and a late selected definition after a newer search", async () => {
  let resolveSearch!: (value: unknown) => void;
  let resolveDetail!: (value: unknown) => void;
  let oldSearchSignal: AbortSignal | undefined;
  let detailSignal: AbortSignal | undefined;
  vi.mocked(readProgram).mockImplementation(
    (_scope, fn, parameters, signal) => {
      if (fn === WORKFLOW_READ) {
        detailSignal = signal;
        return new Promise((resolve) => {
          resolveDetail = resolve;
        });
      }
      if (parameters.query === "old") {
        oldSearchSignal = signal;
        return new Promise((resolve) => {
          resolveSearch = resolve;
        });
      }
      return Promise.resolve(page(parameters.query ? "120" : "001")) as never;
    },
  );
  const { onStart } = setup();
  fireEvent.click(await row("001"));
  await waitFor(() => expect(resolveDetail).toBeTypeOf("function"));
  search("old");
  await waitFor(() => expect(resolveSearch).toBeTypeOf("function"));
  expect(detailSignal?.aborted).toBe(true);
  search("new");
  await row("120");
  expect(oldSearchSignal?.aborted).toBe(true);
  await act(async () => {
    resolveSearch(page("078"));
    resolveDetail(reviewed("001"));
  });
  expect(await row("120")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Start workflow" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Regional close 078")).not.toBeInTheDocument();
  expect(onStart).not.toHaveBeenCalled();
});

it("preserves a searched selection through switching views and starts only after an explicit click", async () => {
  vi.mocked(readProgram).mockImplementation(
    async (_scope, fn, parameters) =>
      (fn === WORKFLOW_READ
        ? reviewed(String(parameters.flowId))
        : page(parameters.query ? "120" : "001")) as never,
  );
  const { rerender, props, onStart } = setup();
  await row("001");
  search("Regional");
  fireEvent.click(await row("120"));
  await screen.findByRole("button", { name: "Start workflow" });
  expect(onStart).not.toHaveBeenCalled();
  rerender(<WorkflowStarter {...props} active={false} />);
  rerender(<WorkflowStarter {...props} />);
  expect(screen.getByRole("searchbox")).toHaveValue("Regional");
  expect(args()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Start workflow" }));
  expect(onStart).toHaveBeenCalledWith(
    reviewed("120"),
    expect.any(HTMLButtonElement),
  );
});
