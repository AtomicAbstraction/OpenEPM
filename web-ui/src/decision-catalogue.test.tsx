import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, readProgram } from "./api";
import { useDecisionCatalogue } from "./decision-catalogue";
import type { ApplicationCatalog } from "./types";
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  readProgram: vi.fn(),
}));
const scope = { workspaceId: "workspace", applicationId: "application" };
const token = "b".repeat(64);
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {
    "application.decision.list": {},
    "application.decision.read": {},
  },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const response = (id: string, next: string | null) => ({
  items: [{ decisionId: id, title: id }],
  collectionToken: token,
  nextAfterDecisionId: next,
});
afterEach(() => vi.resetAllMocks());
it("reads forward, previous and first pages with one collection pin; only explicit reload drops it", async () => {
  vi.mocked(readProgram).mockImplementation(async (_scope, _name, args) =>
    args.afterDecisionId === "b"
      ? response("c", null)
      : args.afterDecisionId === "a"
        ? response("b", "b")
        : response("a", "a"),
  );
  const { result } = renderHook(() => useDecisionCatalogue(scope, catalog));
  await waitFor(() =>
    expect(result.current.page?.items[0].decisionId).toBe("a"),
  );
  await act(async () => {
    await result.current.next();
  });
  expect(result.current.pageNumber).toBe(2);
  await act(async () => {
    await result.current.next();
  });
  expect(result.current.pageNumber).toBe(3);
  expect(result.current.canNext).toBe(false);
  await act(async () => {
    await result.current.previous();
  });
  expect(result.current.page?.items[0].decisionId).toBe("b");
  await act(async () => {
    await result.current.previous();
  });
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.canPrevious).toBe(false);
  await act(async () => {
    await result.current.next();
  });
  await act(async () => {
    await result.current.next();
  });
  await act(async () => {
    await result.current.first();
  });
  await act(async () => {
    await result.current.refresh();
  });
  const arguments_ = vi.mocked(readProgram).mock.calls.map((call) => call[2]);
  expect(arguments_).toEqual([
    { limit: 25 },
    { limit: 25, afterDecisionId: "a", expectedCollectionToken: token },
    { limit: 25, afterDecisionId: "b", expectedCollectionToken: token },
    { limit: 25, afterDecisionId: "a", expectedCollectionToken: token },
    { limit: 25, expectedCollectionToken: token },
    { limit: 25, afterDecisionId: "a", expectedCollectionToken: token },
    { limit: 25, afterDecisionId: "b", expectedCollectionToken: token },
    { limit: 25, expectedCollectionToken: token },
    { limit: 25 },
  ]);
});
it("keeps a changed collection out of view until an explicit fresh read", async () => {
  vi.mocked(readProgram)
    .mockResolvedValueOnce(response("a", "a"))
    .mockRejectedValueOnce(new ApiError(409, "APPLICATION_DECISION_LIST_STALE"))
    .mockResolvedValueOnce({
      ...response("new", null),
      collectionToken: "c".repeat(64),
    });
  const { result } = renderHook(() => useDecisionCatalogue(scope, catalog));
  await waitFor(() => expect(result.current.canNext).toBe(true));
  await act(async () => {
    await result.current.next();
  });
  expect(result.current.stale).toBe(true);
  expect(result.current.page).toBeNull();
  expect(result.current.canNext).toBe(false);
  expect(result.current.canPrevious).toBe(false);
  expect(readProgram).toHaveBeenCalledTimes(2);
  await act(async () => {
    await result.current.refresh();
  });
  expect(result.current.pageNumber).toBe(1);
  expect(result.current.page?.items[0].decisionId).toBe("new");
});
it.each(["token", "cursor", "boundary", "duplicate"])(
  "rejects a contradictory %s response without publishing its rows",
  async (fault) => {
    vi.mocked(readProgram).mockResolvedValueOnce(response("a", "a"));
    const { result } = renderHook(() => useDecisionCatalogue(scope, catalog));
    await waitFor(() => expect(result.current.canNext).toBe(true));
    const bad = response("b", null);
    if (fault === "token") bad.collectionToken = "c".repeat(64);
    if (fault === "cursor") bad.nextAfterDecisionId = "wrong";
    if (fault === "boundary") bad.items[0].decisionId = "a";
    if (fault === "duplicate") bad.items.push(bad.items[0]);
    vi.mocked(readProgram).mockResolvedValueOnce(bad);
    await act(async () => {
      await result.current.next();
    });
    expect(result.current.page).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toContain("could not be loaded");
  },
);
it("drops previous authority rows and ignores a late reply after grants change", async () => {
  let release!: (value: unknown) => void;
  vi.mocked(readProgram)
    .mockResolvedValueOnce(response("a", "a"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce(response("other", null));
  const { result, rerender, unmount } = renderHook(
    ({ source }) => useDecisionCatalogue(scope, source),
    { initialProps: { source: catalog } },
  );
  await waitFor(() => expect(result.current.canNext).toBe(true));
  act(() => {
    void result.current.next();
  });
  const oldSignal = vi.mocked(readProgram).mock.calls[1][3]!;
  rerender({ source: { ...catalog, accessContext: "new-authority" } });
  expect(result.current.page).toBeNull();
  expect(oldSignal.aborted).toBe(true);
  await waitFor(() =>
    expect(result.current.page?.items[0].decisionId).toBe("other"),
  );
  await act(async () => release(response("late", null)));
  expect(result.current.page?.items[0].decisionId).toBe("other");
  expect(result.current.pageNumber).toBe(1);
  const currentSignal = vi.mocked(readProgram).mock.calls.at(-1)![3]!;
  unmount();
  expect(currentSignal.aborted).toBe(true);
});
it("shows a failed initial read as retryable rather than perpetual loading", async () => {
  vi.mocked(readProgram).mockRejectedValue(
    new ApiError(403, "APPLICATION_GRANT_REQUIRED"),
  );
  const { result } = renderHook(() => useDecisionCatalogue(scope, catalog));
  await waitFor(() => expect(result.current.error).not.toBe(""));
  expect(result.current.loading).toBe(false);
  expect(result.current.page).toBeNull();
});
