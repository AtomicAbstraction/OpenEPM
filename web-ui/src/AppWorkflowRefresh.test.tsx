import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { browserIdentityFixture } from "./test-setup";
import { resetBrowserLifecycleForTests } from "./browser-lifecycle";
import { resetUnsavedWorkForTests } from "./unsaved-work";

function workflowFixture({
  changedActivity = false,
  changedAuthority = false,
  failRead = false,
} = {}) {
  const identity = browserIdentityFixture("reviewer");
  const occurrenceId = "1".repeat(32),
    occurrenceStateToken = "1".repeat(64),
    flowStateToken = "3".repeat(64),
    definitionDigest = "a".repeat(64);
  let revision = 7,
    catalogReads = 0;
  let finishCatalog: (() => void) | undefined,
    finishDefinition: (() => void) | undefined;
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
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const activities = [
    {
      activityId: "prepare",
      name: "Prepare forecast",
      kind: "Action",
      dependsOn: [],
      returnTo: null,
      evidenceContract: {
        kind: "ManualAttestation",
        statement: "Forecast inputs are ready for review.",
      },
    },
    {
      activityId: "review",
      name: "Review forecast",
      kind: "Review",
      dependsOn: ["prepare"],
      returnTo: "prepare",
      evidenceContract: {
        kind: "ManualAttestation",
        statement: "The forecast is accepted for management reporting.",
      },
    },
  ];
  const token = () => (changedActivity && revision > 7 ? "b" : "2").repeat(64);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/applications"))
        return Response.json({
          applications: [
            {
              workspaceId: "ws",
              applicationId: "model",
              name: "Model",
              status: "Active",
            },
          ],
          nextAfter: null,
        });
      if (url === "/api/session-identity") return Response.json(identity);
      if (url === "/api/runtime")
        return Response.json({
          build: { sourceCommit: "a".repeat(40), packagedSchema: 414 },
        });
      if (url === "/api/platform/browser/catalog")
        return Response.json({}, { status: 403 });
      if (url === "/api/catalog") {
        const response = () =>
          Response.json({
            applicationAccess: {
              issuer: identity.issuer,
              subjectId: identity.subject,
              role: "Reader",
              workspaceAdministrator: false,
            },
            accessContext: (changedAuthority && revision > 7
              ? "b"
              : "a"
            ).repeat(64),
            metadataReadContext: "c".repeat(64),
            enabledCapabilities: [],
            functions: Object.fromEntries(
              [
                "application.workflow.worklist",
                "application.workflow.read",
                "application.workflow.occurrence.read",
                "application.workflow.activity.return",
                "application.workflow.activity.complete",
              ].map((name) => [name, {}]),
            ),
            revisions: {
              metadata: 1,
              data: 2,
              policy: 3,
              security: changedAuthority && revision > 7 ? 5 : 4,
              capability: 0,
              schemaEpoch: 1,
              commit: revision,
            },
          });
        if (++catalogReads === 1) return response();
        return new Promise<Response>((resolve) => {
          finishCatalog = () => resolve(response());
        });
      }
      if (url !== "/api/read") throw new Error(`Unexpected endpoint ${url}`);
      const fn = JSON.parse(init.body).program.function;
      const response = (value: unknown) => Response.json({ result: value });
      if (fn === "application.workflow.worklist")
        return response({
          items: [
            {
              occurrenceId,
              occurrenceStateToken,
              flowId: "forecast",
              flowName: "Forecast review",
              occurrenceStartedAt: "2026-12-01T10:00:00Z",
              flowStateToken,
              definitionDigest,
              activityId: "review",
              name: "Review forecast",
              kind: "Review",
              activityStateToken: token(),
              destination: {
                kind: "Function",
                function: "application.rule.run",
                argumentsDigest: "d".repeat(64),
              },
              assignmentResolution: {
                assignmentId: "forecast-owner",
                kind: "Review",
              },
            },
          ],
          blockedItems: [],
          nextCursor: null,
        });
      if (fn === "application.workflow.occurrence.read")
        return response({
          occurrenceId,
          occurrenceStateToken,
          flowId: "forecast",
          flowStateToken,
          definitionDigest,
          status: "Active",
          startedAt: "2026-12-01T10:00:00Z",
          lastEventOrdinal: 1,
          currentReturns: [],
          activities: activities.map((item) => ({
            activityId: item.activityId,
            kind: item.kind,
            status: item.activityId === "prepare" ? "Completed" : "Ready",
            activityStateToken:
              item.activityId === "review" ? token() : "4".repeat(64),
          })),
          events: [],
          nextEventOrdinal: null,
        });
      if (fn === "application.workflow.read") {
        const current = () =>
          failRead && revision > 7
            ? Response.json(
                { code: "READ_UNAVAILABLE", message: "Read unavailable" },
                { status: 503 },
              )
            : response({
                flowId: "forecast",
                stateToken: flowStateToken,
                definitionDigest,
                definition: {
                  workspaceId: "ws",
                  applicationId: "model",
                  flowId: "forecast",
                  name: "Forecast review",
                  activities,
                },
              });
        if (revision === 7) return current();
        return new Promise<Response>((resolve) => {
          finishDefinition = () => resolve(current());
        });
      }
      throw new Error(`Unexpected read ${fn}`);
    }),
  );
  window.history.replaceState(
    null,
    "",
    `#/flows/0?workspace=ws&application=model&occurrence=${occurrenceId}&activity=review`,
  );
  return {
    async start(session: boolean, original: HTMLTextAreaElement) {
      revision = 8;
      act(() => {
        if (session) {
          channel.dispatchEvent(
            new MessageEvent("message", { data: { state: "authenticated" } }),
          );
          original.blur();
        } else fireEvent(document, new Event("visibilitychange"));
      });
      await waitFor(() => expect(finishCatalog).toBeTypeOf("function"));
      await act(async () => finishCatalog!());
      await waitFor(() => expect(finishDefinition).toBeTypeOf("function"));
      expect(original.isConnected).toBe(false);
    },
    async finish() {
      await act(async () => finishDefinition!());
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetBrowserLifecycleForTests();
  resetUnsavedWorkForTests();
  window.history.replaceState(null, "", "/");
});
async function openReason(value: string) {
  render(<App />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Accept review" })).toBeEnabled(),
  );
  fireEvent.click(
    screen.getByText("Return for correction", { selector: "summary" }),
  );
  const field = screen.getByRole("textbox", {
    name: "Return reason",
  }) as HTMLTextAreaElement;
  expect(field).toBeVisible();
  if (value) fireEvent.change(field, { target: { value } });
  field.focus();
  field.setSelectionRange(value ? 3 : 0, value ? 12 : 0, "backward");
  return field;
}

it.each([false, true])(
  "preserves correction typing after current workflow reads (session=%s)",
  async (session) => {
    const current = workflowFixture();
    const field = await openReason("Reconcile the staffing assumption.");
    await current.start(session, field);
    await current.finish();
    const replacement = screen.getByRole("textbox", {
      name: "Return reason",
    }) as HTMLTextAreaElement;
    expect(replacement).not.toBe(field);
    expect(replacement).toBeVisible();
    expect(replacement).toHaveValue("Reconcile the staffing assumption.");
    expect(replacement).toHaveFocus();
    expect([
      replacement.selectionStart,
      replacement.selectionEnd,
      replacement.selectionDirection,
    ]).toEqual([3, 12, "backward"]);
  },
);
it("keeps an opened empty correction input available after a current workflow refresh", async () => {
  const current = workflowFixture();
  const field = await openReason("");
  await current.start(false, field);
  await current.finish();
  expect(screen.getByRole("textbox", { name: "Return reason" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Return reason" })).toHaveFocus();
});

it.each(["focus", "pointer", "keyboard"])(
  "does not steal correction focus after a later %s action",
  async (kind) => {
    const current = workflowFixture();
    const original = await openReason("Reconcile the staffing assumption.");
    await current.start(false, original);
    const other = document.createElement("button");
    other.textContent = "Other task";
    document.body.append(other);
    try {
      if (kind === "focus") other.focus();
      if (kind === "pointer") fireEvent.pointerDown(document.body);
      if (kind === "keyboard") fireEvent.keyDown(document.body, { key: "Tab" });
      await current.finish();
      expect(
        screen.getByRole("textbox", { name: "Return reason" }),
      ).not.toHaveFocus();
      if (kind === "focus") expect(other).toHaveFocus();
    } finally {
      other.remove();
    }
  },
);
it.each(["activity", "authority", "failure"])(
  "abandons correction focus when current %s changes",
  async (kind) => {
    const current = workflowFixture({
      changedActivity: kind === "activity",
      changedAuthority: kind === "authority",
      failRead: kind === "failure",
    });
    const original = await openReason("Reconcile the staffing assumption.");
    await current.start(false, original);
    await current.finish();
    if (kind === "failure") {
      const reason = screen.getByRole("textbox", { name: "Return reason" });
      expect(reason).toHaveValue("Reconcile the staffing assumption.");
      expect(reason).not.toHaveFocus();
      expect(screen.getByText("Read unavailable")).toBeVisible();
      expect(
        screen.getByRole("button", { name: "Accept review" }),
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: /^Return to / }),
      ).toBeDisabled();
      expect(document.querySelector(".shell")).not.toHaveAttribute("inert");
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([url]) => String(url) === "/api/operation-admission",
          ),
      ).toBe(false);
      return;
    }
    const input = screen.getByRole("textbox", { name: "Return reason" });
    expect(input).not.toHaveFocus();
    if (kind === "activity") {
      expect(input).toHaveValue("");
      expect(input).not.toBeVisible();
    }
  },
);
it("abandons correction focus when the reviewer leaves the route during a current read", async () => {
  const current = workflowFixture();
  const original = await openReason("Reconcile the staffing assumption.");
  await current.start(false, original);
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  await waitFor(() => expect(window.location.hash).toContain("/home/"));
  await current.finish();
  expect(screen.queryByRole("textbox", { name: "Return reason" })).toBeNull();
});
