import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTransferStatusObserver } from "./useTransferStatusObserver";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps one status read in flight and stops when work finishes", async () => {
  vi.useFakeTimers();
  let finish!: (pending: boolean) => void;
  const read = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(false);
  const { result, unmount } = renderHook(() =>
    useTransferStatusObserver({
      contextKey: "app/request",
      enabled: true,
      paused: false,
      read,
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish(true);
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.phase).toBe("stopped");
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(read).toHaveBeenCalledTimes(2);
  unmount();
});

it("does not poll hidden or busy workspaces and aborts the old context", async () => {
  vi.useFakeTimers();
  let hidden = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  let previousSignal!: AbortSignal;
  let finish!: (pending: boolean) => void;
  const read = vi.fn((signal: AbortSignal) => {
    previousSignal = signal;
    return new Promise<boolean>((resolve) => {
      finish = resolve;
    });
  });
  const { rerender, unmount } = renderHook(
    ({ key, paused }) =>
      useTransferStatusObserver({
        contextKey: key,
        enabled: true,
        paused,
        read,
      }),
    { initialProps: { key: "first", paused: false } },
  );
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(read).not.toHaveBeenCalled();
  hidden = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  rerender({ key: "first", paused: true });
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(read).not.toHaveBeenCalled();
  rerender({ key: "first", paused: false });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(1);
  rerender({ key: "second", paused: false });
  expect(previousSignal.aborted).toBe(true);
  await act(async () => {
    finish(false);
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(2);
  unmount();
  expect(previousSignal.aborted).toBe(true);
});

it("keeps following pending work, honors explicit pause and stops on read failure", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue(true);
  const { result, unmount } = renderHook(() =>
    useTransferStatusObserver({
      contextKey: "request",
      enabled: true,
      paused: false,
      read,
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(200_000));
  expect(read).toHaveBeenCalledTimes(100);
  expect(result.current.phase).toBe("watching");
  act(() => result.current.stop());
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(read).toHaveBeenCalledTimes(100);
  expect(result.current.phase).toBe("stopped");
  act(() => result.current.resume());
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(101);
  read.mockRejectedValueOnce(new Error("Status read failed"));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(102);
  expect(result.current.phase).toBe("stopped");
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(read).toHaveBeenCalledTimes(102);
  act(() => result.current.resume());
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(103);
  unmount();
});

it("follows a visible view beyond sixty reads at its lower requested rate", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const read = vi.fn().mockResolvedValue(true);
  const { result, unmount } = renderHook(() =>
    useTransferStatusObserver({
      contextKey: "current-schedule",
      enabled: true,
      paused: false,
      read,
      intervalMs: 15000,
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(14999));
  expect(read).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(15 * 60 * 1000));
  expect(read).toHaveBeenCalledTimes(61);
  expect(result.current.phase).toBe("watching");
  hidden.mockReturnValue(true);
  fireVisibility();
  await act(() => vi.advanceTimersByTimeAsync(300000));
  expect(read).toHaveBeenCalledTimes(61);
  hidden.mockReturnValue(false);
  fireVisibility();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(read).toHaveBeenCalledTimes(62);
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(read).toHaveBeenCalledTimes(62);
});

function fireVisibility() {
  act(() => document.dispatchEvent(new Event("visibilitychange")));
}
