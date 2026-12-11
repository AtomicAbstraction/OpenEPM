import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { browserIdentityFixture } from "./test-setup";
import {
  browserLifecycleSnapshot,
  resetBrowserLifecycleForTests,
  setBrowserLifecycle,
} from "./browser-lifecycle";
import { setUnsavedWork } from "./unsaved-work";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetBrowserLifecycleForTests();
  window.history.replaceState(null, "", "#/");
});

function fixture(
  options: {
    uncertain?: boolean;
    followupStatus?: number;
    receipt?: "Committed" | "Pending";
  } = {},
) {
  const state = {
    readFailure: 0,
    subject: "operator",
    writes: 0,
    operationId: "",
  };
  const functions = Object.fromEntries(
    [
      "identity.native-user.list",
      "identity.group.list",
      "identity.group.membership.list",
      "identity.group.membership.set",
      "platform.operation.receipt.read",
    ].map((name) => [name, {}]),
  );
  const denied = (status: number) =>
    Response.json(
      {
        code:
          status === 401 ? "IDENTITY_SESSION_REVOKED" : "SERVICE_UNAVAILABLE",
      },
      { status },
    );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/session-identity")
        return state.readFailure === 401
          ? denied(401)
          : Response.json(browserIdentityFixture(state.subject));
      if (url.startsWith("/api/applications"))
        return Response.json({ applications: [], nextAfter: null });
      if (url === "/api/runtime")
        return Response.json({
          build: { sourceCommit: "a".repeat(40), packagedSchema: 414 },
        });
      if (url === "/api/platform/browser/catalog")
        return Response.json({ languageVersion: 2, functions });
      const body = JSON.parse(String(init?.body || "{}"));
      const name = body.program?.function;
      if (url === "/api/platform/browser/write") {
        expect(name).toBe("identity.group.membership.set");
        state.writes++;
        state.operationId = body.idempotencyKey;
        if (options.uncertain) return denied(502);
        state.readFailure = options.followupStatus ?? 401;
        return Response.json({
          ...body.program.arguments,
          membership: true,
          sessionsRevoked: true,
        });
      }
      if (name === "platform.operation.receipt.read") {
        expect(body.program.arguments.operationId).toBe(state.operationId);
        const status = options.receipt ?? "Committed";
        if (status === "Committed") state.readFailure = 401;
        return Response.json({
          operationId: state.operationId,
          status,
          function: "identity.group.membership.set",
          committedAt: status === "Committed" ? "2026-12-04T13:00:00Z" : null,
        });
      }
      if (url === "/api/platform/browser/read") {
        if (state.readFailure) return denied(state.readFailure);
        if (name === "identity.native-user.list")
          return Response.json({
            items: [
              {
                subjectId: "operator",
                username: "operator",
                displayName: "Private operator name",
                shortDescription: "",
                semanticDescription: "",
                status: "Active",
              },
            ],
            nextOffset: null,
          });
        if (name === "identity.group.list")
          return Response.json({
            items: [
              {
                groupId: "group",
                groupName: "private-group",
                displayName: "Private group name",
                shortDescription: "",
                semanticDescription: "",
                status: "Active",
              },
            ],
            nextOffset: null,
          });
        if (name === "identity.group.membership.list")
          return Response.json({ items: [], nextAfter: null });
      }
      return Response.json({}, { status: 404 });
    }),
  );
  window.history.replaceState(null, "", "#/server/0?section=membership");
  render(<App />);
  return state;
}

async function addMembership() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Add membership" }),
  );
}

it("keeps a confirmed outcome visible while leaving the ended session blocked, then clears it after fresh authentication", async () => {
  const state = fixture();
  await addMembership();
  const title = await screen.findByRole("heading", {
    name: "Membership updated",
  });
  expect(title).toBeVisible();
  expect(
    screen.getByText(
      "The change was saved. This session has ended; sign in again to continue.",
    ),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Sign in again" })).toHaveFocus();
  expect(browserLifecycleSnapshot().state).toBe("expired");
  expect(document.querySelector(".shell")).toHaveAttribute("inert");
  const gate = title.closest(".browser-state")!;
  expect(gate).not.toHaveTextContent("Private operator name");
  expect(gate).not.toHaveTextContent("Private group name");
  expect(state.writes).toBe(1);
  state.readFailure = 0;
  fireEvent(window, new Event("online"));
  await waitFor(() =>
    expect(browserLifecycleSnapshot().state).toBe("authenticated"),
  );
  act(() => setBrowserLifecycle("expired", "IDENTITY_SESSION_REVOKED"));
  expect(
    screen.queryByRole("heading", { name: "Membership updated" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Your sign-in is no longer valid" }),
  ).toBeVisible();
});

it("preserves other drafts at the sign-in boundary and never carries a prior account's outcome into another account", async () => {
  const state = fixture();
  await screen.findByRole("button", { name: "Add membership" });
  act(() => setUnsavedWork("other-work", "Unsaved forecast values", true));
  await addMembership();
  expect(
    await screen.findByRole("heading", { name: "Membership updated" }),
  ).toBeVisible();
  expect(
    screen.getByRole("list", { name: "Unpublished browser work" }),
  ).toHaveTextContent("Unsaved forecast values");
  expect(
    screen.getByRole("button", { name: "Discard drafts and sign in" }),
  ).toBeVisible();
  expect(screen.getByText(/Signing in again will discard them/)).toBeVisible();
  act(() => setUnsavedWork("other-work", "Unsaved forecast values", false));
  state.readFailure = 0;
  state.subject = "another-operator";
  fireEvent(window, new Event("online"));
  await waitFor(() =>
    expect(browserLifecycleSnapshot().state).toBe("authenticated"),
  );
  act(() => setBrowserLifecycle("expired", "IDENTITY_SESSION_REVOKED"));
  expect(
    screen.queryByRole("heading", { name: "Membership updated" }),
  ).not.toBeInTheDocument();
});

it("does not turn an unconfirmed write into a success message", async () => {
  const state = fixture({ uncertain: true });
  await addMembership();
  await screen.findByRole("region", { name: "Directory change recovery" });
  expect(document.querySelector(".shell")).not.toHaveAttribute("inert");
  act(() => setBrowserLifecycle("expired", "IDENTITY_SESSION_REVOKED"));
  expect(
    screen.queryByRole("heading", { name: "Membership updated" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Your sign-in is no longer valid" }),
  ).toBeVisible();
  expect(
    screen.getByText(/Unconfirmed requests may already have completed/),
  ).toBeVisible();
  expect(state.writes).toBe(1);
});

it("does not retain a confirmation for a later unrelated session failure after a service error", async () => {
  fixture({ followupStatus: 503 });
  await addMembership();
  await screen.findByRole("button", { name: "Retry directory load" });
  expect(document.querySelector(".shell")).not.toHaveAttribute("inert");
  act(() => setBrowserLifecycle("expired", "IDENTITY_SESSION_REVOKED"));
  expect(
    screen.queryByRole("heading", { name: "Membership updated" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Your sign-in is no longer valid" }),
  ).toBeVisible();
});

it.each(["Committed", "Pending"] as const)(
  "uses a %s original receipt without resubmitting the change",
  async (receipt) => {
    const state = fixture({ uncertain: true, receipt });
    await addMembership();
    const recovery = await screen.findByRole("region", {
      name: "Directory change recovery",
    });
    expect(document.querySelector(".shell")).not.toHaveAttribute("inert");
    fireEvent.click(
      within(recovery).getByRole("button", {
        name: "Check original directory change",
      }),
    );
    if (receipt === "Committed") {
      expect(
        await screen.findByRole("heading", { name: "Membership updated" }),
      ).toBeVisible();
    } else {
      await screen.findByText(
        "The directory receipt is pending. Check again for the original outcome.",
      );
      act(() => setBrowserLifecycle("expired", "IDENTITY_SESSION_REVOKED"));
      expect(
        screen.queryByRole("heading", { name: "Membership updated" }),
      ).not.toBeInTheDocument();
    }
    expect(state.writes).toBe(1);
  },
);
