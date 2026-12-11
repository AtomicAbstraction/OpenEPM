import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BootstrapGroupPicker } from "./BootstrapGroupPicker";
import { bootstrapGroups } from "./workspace-access";
import type { BootstrapGroup } from "./workspace-access";

const group: BootstrapGroup = {
  groupId: "finance",
  groupName: "Finance",
  displayName: "Financial planning administrators",
  actorMember: true,
};
function reply(
  groups = [group],
  nextCursor: string | null = null,
  workspaceId = "one",
) {
  return new Response(
    JSON.stringify({
      languageVersion: 2,
      function: bootstrapGroups,
      result: {
        workspaceId,
        coverage: "complete_in_workspace",
        coverageReasons: [],
        asOf: "2026-11-30T12:00:00Z",
        nextCursor,
        groups,
      },
    }),
  );
}
function Harness({ workspaceId = "one" }: { workspaceId?: string }) {
  const [selected, choose] = useState<BootstrapGroup | null>(null);
  return (
    <>
      <input aria-label="Application name" autoFocus />
      <BootstrapGroupPicker
        workspaceId={workspaceId}
        selected={selected}
        choose={choose}
        disabled={false}
      />
    </>
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("loads a bounded page without choosing a group or moving form focus, then exposes an explicit change action", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => reply());
  vi.stubGlobal("fetch", fetch);
  render(<Harness />);
  const choice = await screen.findByRole("button", {
    name: /^Choose Financial planning administrators/,
  });
  expect(screen.getByLabelText("Application name")).toHaveFocus();
  expect(fetch).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
    workspaceId: "one",
    program: {
      languageVersion: 2,
      function: bootstrapGroups,
      arguments: { limit: 25 },
    },
  });
  expect(
    screen.queryByRole("button", { name: "Change group" }),
  ).not.toBeInTheDocument();
  fireEvent.click(choice);
  expect(
    screen
      .getByText(/You are a member\. You can open/)
      .closest(".bootstrap-selected"),
  ).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: /^Choose / }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Change group" }));
  await screen.findByRole("button", { name: /^Choose / });
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "1 group · page 1" }),
    ).toHaveFocus(),
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("preserves the searched query and native cursors going forward and back, then clears the filter", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      bodies.push(args);
      return reply([group], args.cursor ? null : "opaque-next");
    }),
  );
  render(<Harness />);
  await screen.findByRole("button", { name: /^Choose / });
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "  Finance  " },
  });
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
  await waitFor(() => expect(bodies).toHaveLength(2));
  await screen.findByRole("button", { name: /^Choose / });
  fireEvent.click(screen.getByRole("button", { name: "Next groups" }));
  await screen.findByRole("heading", { name: "1 group · page 2" });
  fireEvent.click(screen.getByRole("button", { name: "Previous groups" }));
  await screen.findByRole("heading", { name: "1 group · page 1" });
  expect(bodies).toEqual([
    { limit: 25 },
    { limit: 25, query: "Finance" },
    { limit: 25, query: "Finance", cursor: "opaque-next" },
    { limit: 25, query: "Finance" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await waitFor(() => expect(bodies.at(-1)).toEqual({ limit: 25 }));
});

it("removes stale choices on a failed continuation and reloads from the first page", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      bodies.push(args);
      return args.cursor
        ? new Response(JSON.stringify({ code: "STALE_CURSOR" }), {
            status: 409,
          })
        : reply([group], "old-cursor");
    }),
  );
  render(<Harness />);
  await screen.findByRole("button", { name: /^Choose / });
  fireEvent.click(screen.getByRole("button", { name: "Next groups" }));
  await screen.findByRole("heading", { name: "Groups unavailable" });
  expect(
    screen.queryByRole("button", { name: /^Choose / }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reload groups" }));
  await screen.findByRole("button", { name: /^Choose / });
  expect(bodies).toEqual([
    { limit: 25 },
    { limit: 25, cursor: "old-cursor" },
    { limit: 25 },
  ]);
});

it("aborts the previous workspace read and ignores its late response", async () => {
  let finish!: (value: Response) => void;
  let oldSignal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.workspaceId === "one") {
        oldSignal = init.signal as AbortSignal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return reply(
        [{ ...group, groupId: "other", displayName: "Other workspace" }],
        null,
        "two",
      );
    }),
  );
  const { rerender } = render(<Harness key="one" />);
  rerender(<Harness key="two" workspaceId="two" />);
  await screen.findByRole("button", { name: /^Choose Other workspace/ });
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => finish(reply()));
  expect(
    screen.queryByRole("button", {
      name: /^Choose Financial planning administrators/,
    }),
  ).not.toBeInTheDocument();
});
