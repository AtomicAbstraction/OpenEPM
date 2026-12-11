import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePythonScheduleOccurrences } from "./usePythonScheduleOccurrences";
const scope = { workspaceId: "ws", applicationId: "app" };
const row = {
  occurrence_id: "a".repeat(32),
  schedule_id: "nightly-forecast",
  due_at: "2026-12-06T01:00:00+00:00",
  status: "ready",
};
const old = {
  ...row,
  occurrence_id: "b".repeat(32),
  due_at: "2026-12-05T01:00:00+00:00",
  status: "published",
};
const full = (item = row) => ({
  ...item,
  workspace_id: "ws",
  application_id: "app",
  schedule_state_token: "c".repeat(64),
  build_id: null,
  workflow_id: null,
  error_code: null,
});
const props = {
  scope,
  contextKey: "app-policy-1",
  enabled: true,
  visible: true,
  canList: true,
  canRead: true,
  selection: { id: row.occurrence_id },
};
const page = (rows = [row], cursor: string | null = null) => ({
  occurrences: rows,
  nextAfterOccurrenceId: cursor,
});
const flush = async () => {
  await act(async () => {});
};
const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("quietly follows a selected run to completion and keeps observing new list entries", async () => {
  let status = "ready";
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      calls.push(fn);
      return Response.json({
        result: fn.endsWith(".list")
          ? page([{ ...row, status }])
          : { defined: true, occurrence: full({ ...row, status }) },
      });
    }),
  );
  const { result } = renderHook(() => usePythonScheduleOccurrences(props));
  await flush();
  expect(result.current.detail?.occurrence?.status).toBe("ready");
  status = "published";
  await tick(2000);
  expect(result.current.detail?.occurrence?.status).toBe("published");
  expect(result.current.page.busy).toBe(false);
  const detailReads = calls.filter((fn) => fn.endsWith(".read")).length;
  await tick(13_000);
  expect(result.current.page.occurrences[0].status).toBe("published");
  await tick(150_000);
  expect(calls.filter((fn) => fn.endsWith(".read"))).toHaveLength(detailReads);
  expect(calls.filter((fn) => fn.endsWith(".list")).length).toBeGreaterThan(10);
  expect(
    calls.every((fn) => fn.endsWith(".read") || fn.endsWith(".list")),
  ).toBe(true);
});

it("keeps older pages stable and resumes live reading only after showing latest", async () => {
  const fetch = vi.fn(async (_url, init) => {
    const { arguments: args } = JSON.parse(init.body).program;
    return Response.json({
      result: args.afterOccurrenceId
        ? page([old])
        : page([row], row.occurrence_id),
    });
  });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() =>
    usePythonScheduleOccurrences({ ...props, selection: null }),
  );
  await flush();
  await act(async () => {
    await result.current.readList(true);
  });
  expect(result.current.page.occurrences).toEqual([row, old]);
  expect(result.current.page.history).toBe(true);
  const reads = fetch.mock.calls.length;
  await tick(45_000);
  expect(fetch).toHaveBeenCalledTimes(reads);
  await act(async () => {
    await result.current.readList(false);
  });
  expect(result.current.page.history).toBe(false);
  expect(result.current.page.occurrences).toEqual([row]);
  await tick(15_000);
  expect(fetch).toHaveBeenCalledTimes(reads + 2);
});

it.each(["unavailable", "wrong cursor"])(
  "withdraws a failed list, stops, and retries explicitly: %s",
  async (failure) => {
    let failed = false;
    const fetch = vi.fn(async () =>
      failed
        ? failure === "unavailable"
          ? Response.json({ error: "Read unavailable" }, { status: 503 })
          : Response.json({ result: page([row], old.occurrence_id) })
        : Response.json({ result: page() }),
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() =>
      usePythonScheduleOccurrences({ ...props, selection: null }),
    );
    await flush();
    failed = true;
    await tick(15_000);
    expect(result.current.page.occurrences).toEqual([]);
    expect(result.current.page.error).not.toBe("");
    const reads = fetch.mock.calls.length;
    await tick(45_000);
    expect(fetch).toHaveBeenCalledTimes(reads);
    failed = false;
    await act(async () => {
      await result.current.readList(false);
    });
    expect(result.current.page.error).toBe("");
    expect(result.current.page.occurrences).toEqual([row]);
    await tick(15_000);
    expect(fetch).toHaveBeenCalledTimes(reads + 2);
  },
);

it("withdraws failed selected details and stops polling until explicitly reselected", async () => {
  let failed = false;
  const fetch = vi.fn(async () =>
    Response.json({
      result: {
        defined: true,
        occurrence: full(
          failed ? { ...row, occurrence_id: old.occurrence_id } : row,
        ),
      },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook(
    (p) => usePythonScheduleOccurrences(p),
    { initialProps: { ...props, canList: false } },
  );
  await flush();
  failed = true;
  await tick(2000);
  expect(result.current.detail?.occurrence).toBeNull();
  expect(result.current.detail?.error).toMatch(/could not be verified/);
  const reads = fetch.mock.calls.length;
  await tick(30_000);
  expect(fetch).toHaveBeenCalledTimes(reads);
  failed = false;
  rerender({ ...props, canList: false, selection: { id: row.occurrence_id } });
  await flush();
  expect(result.current.detail?.occurrence?.status).toBe("ready");
});

it("aborts old detail on selection change and ignores its late result", async () => {
  let finish!: (r: Response) => void;
  let signal!: AbortSignal;
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      if (++reads === 2) {
        signal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      const id = JSON.parse(init.body).program.arguments.occurrenceId;
      return Response.json({
        result: {
          defined: true,
          occurrence: full(id === old.occurrence_id ? old : row),
        },
      });
    }),
  );
  const { result, rerender } = renderHook(
    (p) => usePythonScheduleOccurrences(p),
    { initialProps: { ...props, canList: false } },
  );
  await flush();
  await tick(2000);
  rerender({ ...props, canList: false, selection: { id: old.occurrence_id } });
  await flush();
  expect(signal.aborted).toBe(true);
  await act(async () => {
    finish(
      Response.json({
        result: {
          defined: true,
          occurrence: full({ ...row, status: "published" }),
        },
      }),
    );
  });
  expect(result.current.detail?.occurrence?.occurrence_id).toBe(
    old.occurrence_id,
  );
});

it("aborts superseded live list reads and prevents late replies from replacing manual reads", async () => {
  let finish!: (r: Response) => void;
  let signal!: AbortSignal;
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      if (++reads === 2) {
        signal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json({ result: page(reads === 1 ? [row] : [old]) });
    }),
  );
  const { result } = renderHook(() =>
    usePythonScheduleOccurrences({ ...props, selection: null }),
  );
  await flush();
  await tick(15_000);
  expect(result.current.page.busy).toBe(false);
  expect(result.current.page.occurrences).toEqual([row]);
  await act(async () => {
    await result.current.readList(false);
  });
  expect(signal.aborted).toBe(true);
  await act(async () => {
    finish(Response.json({ result: page() }));
  });
  expect(result.current.page.occurrences).toEqual([old]);
});

it("pauses hidden views and drops all old-context results when authority changes", async () => {
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const fetch = vi.fn(async () => Response.json({ result: page() }));
  vi.stubGlobal("fetch", fetch);
  const initial = { ...props, selection: null };
  const { result, rerender } = renderHook(
    (p) => usePythonScheduleOccurrences(p),
    { initialProps: initial },
  );
  await flush();
  await tick(30_000);
  expect(fetch).toHaveBeenCalledOnce();
  hidden = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await tick(15_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  rerender({ ...initial, visible: false });
  await tick(30_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  rerender({ ...initial, canList: false, contextKey: "revoked" });
  await flush();
  expect(result.current.page.occurrences).toEqual([]);
  await tick(30_000);
  expect(fetch).toHaveBeenCalledTimes(2);
});
