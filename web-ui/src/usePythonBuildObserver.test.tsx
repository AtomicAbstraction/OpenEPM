import { useState } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePythonBuildObserver } from "./usePythonBuildObserver";
import type { PythonBuildObservation } from "./usePythonBuildObserver";

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const initial: PythonBuildObservation = {
  contextKey: "current",
  build: { buildId: "e".repeat(32), purpose: "Validation", status: "accepted" },
};
function useObserver(
  contextKey = "current",
  visible = true,
  sourceProgramId?: string | null,
) {
  const [observation, setObservation] = useState<PythonBuildObservation | null>(
    initial,
  );
  const observer = usePythonBuildObserver(
    { workspaceId: "ws", applicationId: "app" },
    contextKey,
    observation,
    "Validation",
    setObservation,
    sourceProgramId,
    visible,
  );
  return { observation, ...observer };
}

it("rejects mismatched build identity and can retry without replacing the saved source build", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            ...initial.build,
            buildId: "f".repeat(32),
            status: "sealed",
          },
        }),
      ),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ result: { ...initial.build, status: "sealed" } }),
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useObserver());
  await waitFor(() =>
    expect(result.current.error).toMatch(/different build identity/),
  );
  expect(result.current.observation?.build.status).toBe("accepted");
  act(() => result.current.refresh());
  await waitFor(() =>
    expect(result.current.observation?.build.status).toBe("sealed"),
  );
  expect(result.current.observation?.build.buildId).toBe(initial.build.buildId);
});

it("aborts the old scope request and ignores its late result after context drift", async () => {
  let finish: (response: Response) => void = () => undefined;
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_input, init) => {
      signal = init.signal;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }),
  );
  const { result, rerender } = renderHook(
    ({ contextKey }) => useObserver(contextKey),
    { initialProps: { contextKey: "current" } },
  );
  rerender({ contextKey: "changed" });
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    finish(
      new Response(
        JSON.stringify({ result: { ...initial.build, status: "sealed" } }),
      ),
    ),
  );
  expect(result.current.current).toBe(false);
  expect(result.current.observation?.build.status).toBe("accepted");
});

it("continues a visible pending build beyond two minutes and releases timers when it settles", async () => {
  vi.useFakeTimers();
  let sealed = false;
  const fetch = vi.fn(async () =>
    Response.json({
      result: { ...initial.build, status: sealed ? "sealed" : "running" },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const { result, unmount } = renderHook(() => useObserver());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150_000);
  });
  expect(fetch).toHaveBeenCalledTimes(76);
  expect(result.current.error).toBe("");
  sealed = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(result.current.observation?.build.status).toBe("sealed");
  const reads = fetch.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(fetch).toHaveBeenCalledTimes(reads);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("pauses hidden documents and inactive workspaces without changing build currentness", async () => {
  vi.useFakeTimers();
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const fetch = vi.fn(async () =>
    Response.json({ result: { ...initial.build, status: "running" } }),
  );
  vi.stubGlobal("fetch", fetch);
  const { result, rerender } = renderHook(
    ({ visible }) => useObserver("current", visible),
    { initialProps: { visible: true } },
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(fetch).not.toHaveBeenCalled();
  hidden = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(fetch).toHaveBeenCalledOnce();
  rerender({ visible: false });
  expect(result.current.current).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(fetch).toHaveBeenCalledOnce();
  rerender({ visible: true });
  await act(async () => {});
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("stops after a read failure and retries only the same read on explicit refresh", async () => {
  vi.useFakeTimers();
  let failed = true;
  const fetch = vi.fn(async (_url, init) => {
    expect(JSON.parse(init.body)).toEqual({
      workspaceId: "ws",
      applicationId: "app",
      action: "read",
      buildId: initial.build.buildId,
    });
    if (failed) throw new TypeError("Connection unavailable");
    return Response.json({ result: { ...initial.build, status: "sealed" } });
  });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useObserver());
  await act(async () => {});
  expect(result.current.error).toBe("Connection unavailable");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(fetch).toHaveBeenCalledOnce();
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(fetch).toHaveBeenCalledOnce();
  failed = false;
  await act(async () => {
    result.current.refresh();
  });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(result.current.observation?.build.status).toBe("sealed");
  expect(result.current.error).toBe("");
});

it("uses the saved-source projection for group design and stops when it becomes stale", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (url, init) => {
    expect(url).toBe("/api/python-program");
    expect(JSON.parse(init.body).program).toEqual({
      languageVersion: 2,
      function: "python.program.read",
      arguments: { programId: "forecast" },
    });
    return Response.json({
      result: {
        validation: { ...initial.build, status: "running", current: false },
      },
    });
  });
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(() => useObserver("current", true, "forecast"));
  await act(async () => {});
  expect(result.current.current).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(fetch).toHaveBeenCalledOnce();
});

it("does not bypass a source-read prohibition through the generic build reader", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  renderHook(() => useObserver("current", true, null));
  await act(async () => {});
  expect(fetch).not.toHaveBeenCalled();
});

it("does not accept Plan output as a Validation result", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: { ...initial.build, purpose: "Plan", status: "sealed" },
      }),
    ),
  );
  const { result } = renderHook(() => useObserver());
  await waitFor(() =>
    expect(result.current.error).toMatch(/different build identity or purpose/),
  );
  expect(result.current.observation?.build.status).toBe("accepted");
});

it.each([
  { previous: true, returned: undefined, expected: true },
  { previous: true, returned: false, expected: false },
  { previous: undefined, returned: undefined, expected: undefined },
])(
  "preserves known same-build ownership without inventing or overriding it: %j",
  async ({ previous, returned, expected }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          result: {
            ...initial.build,
            status: "sealed",
            ownedByCaller: returned,
          },
        }),
      ),
    );
    const { result } = renderHook(() => {
      const [observation, setObservation] =
        useState<PythonBuildObservation | null>({
          ...initial,
          build: { ...initial.build, ownedByCaller: previous },
        });
      usePythonBuildObserver(
        { workspaceId: "ws", applicationId: "app" },
        "current",
        observation,
        "Validation",
        setObservation,
      );
      return observation;
    });
    await waitFor(() => expect(result.current?.build.status).toBe("sealed"));
    expect(result.current?.build.ownedByCaller).toBe(expected);
  },
);
