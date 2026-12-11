import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserLifecycleSnapshot,
  classifyBrowserFailure,
  installConnectivityLifecycle,
  resetBrowserLifecycleForTests,
  setBrowserLifecycle,
  subscribeBrowserLifecycle,
} from "./browser-lifecycle";

afterEach(() => {
  resetBrowserLifecycleForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("application-wide browser lifecycle", () => {
  it("publishes one authoritative expiry state to every subscriber", () => {
    const states: string[] = [];
    const unsubscribe = subscribeBrowserLifecycle((value) =>
      states.push(value.state),
    );
    setBrowserLifecycle("authenticated");
    setBrowserLifecycle("expired", "ACCESS_TOKEN_EXPIRED");
    setBrowserLifecycle("revalidating");
    expect(states).toEqual(["bootstrapping", "authenticated", "expired"]);
    expect(browserLifecycleSnapshot().reason).toBe("ACCESS_TOKEN_EXPIRED");
    unsubscribe();
  });

  it("revalidates locally when another tab authenticates", () => {
    const channel = Object.assign(new EventTarget(), {
      close: vi.fn(),
      postMessage: vi.fn(),
    });
    vi.stubGlobal(
      "BroadcastChannel",
      class {
        constructor() {
          return channel;
        }
      },
    );
    const unsubscribe = subscribeBrowserLifecycle(() => undefined);
    const revalidate = vi.fn();
    const uninstall = installConnectivityLifecycle(revalidate);
    setBrowserLifecycle("offline");
    channel.dispatchEvent(
      new MessageEvent("message", {
        data: { state: "authenticated" },
      }),
    );
    expect(browserLifecycleSnapshot()).toMatchObject({
      state: "revalidating",
      reason: "another-tab",
    });
    expect(revalidate).toHaveBeenCalledExactlyOnceWith({ broadcast: false });
    setBrowserLifecycle("authenticated", undefined, false);
    expect(channel.postMessage).not.toHaveBeenCalled();
    uninstall();
    unsubscribe();
  });

  it("checks a healthy visible tab in the background without blocking it", () => {
    vi.useFakeTimers();
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("visible");
    vi.stubGlobal("navigator", { onLine: true });
    const revalidate = vi.fn();
    const uninstall = installConnectivityLifecycle(revalidate);
    setBrowserLifecycle("authenticated");

    vi.advanceTimersByTime(60_000);
    expect(revalidate).toHaveBeenCalledExactlyOnceWith({ background: true });
    expect(browserLifecycleSnapshot()).toMatchObject({
      state: "authenticated",
    });
    vi.advanceTimersByTime(60_000);
    expect(revalidate).toHaveBeenCalledTimes(2);

    setBrowserLifecycle("authenticated");
    visibility.mockReturnValue("hidden");
    vi.advanceTimersByTime(60_000);
    expect(revalidate).toHaveBeenCalledTimes(2);
    uninstall();
    vi.advanceTimersByTime(60_000);
    expect(revalidate).toHaveBeenCalledTimes(2);
  });

  it("does not mistake an intentional aborted request for an outage", () => {
    classifyBrowserFailure(new DOMException("cancelled", "AbortError"));
    expect(browserLifecycleSnapshot().state).toBe("bootstrapping");
  });

  it("distinguishes offline state from an available-network failure", () => {
    vi.stubGlobal("navigator", { onLine: false });
    classifyBrowserFailure(new TypeError("fetch failed"));
    expect(browserLifecycleSnapshot().state).toBe("offline");
  });

  it("leaves an online request failure to its operation or context owner", () => {
    setBrowserLifecycle("authenticated");
    vi.stubGlobal("navigator", { onLine: true });
    classifyBrowserFailure(new TypeError("fetch failed"));
    expect(browserLifecycleSnapshot().state).toBe("authenticated");
  });
});
