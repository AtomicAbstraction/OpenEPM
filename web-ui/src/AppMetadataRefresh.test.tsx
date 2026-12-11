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
import { resetUnsavedWorkForTests, unsavedWorkSnapshot } from "./unsaved-work";

function metadataRefreshFixture({
  authorityChange = false,
  failMembers = false,
  initialMembers = ["Revenue"],
  currentMembers = initialMembers,
}: {
  authorityChange?: boolean;
  failMembers?: boolean;
  initialMembers?: string[];
  currentMembers?: string[];
} = {}) {
  const identity = browserIdentityFixture("designer");
  let revision = 7;
  let savedMembers = initialMembers;
  let catalogReads = 0;
  let finishCatalog: (() => void) | undefined;
  let finishMembers: (() => void) | undefined;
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
  const result = (value: unknown) => Response.json({ result: value });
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
        return new Response("{}", { status: 403 });
      if (url === "/api/catalog") {
        catalogReads++;
        const response = () =>
          Response.json({
            applicationAccess: {
              issuer: identity.issuer,
              subjectId: identity.subject,
              role: "Administrator",
              workspaceAdministrator: false,
            },
            accessContext: "a".repeat(64),
            metadataReadContext: revision.toString(16).padStart(64, "0"),
            metadataViewContext: "c".repeat(64),
            enabledCapabilities: [],
            functions: Object.fromEntries(
              [
                "metadata.dimension.list",
                "metadata.member.list",
                "metadata.relationship.list",
                "metadata.hierarchy.list",
                "metadata.hierarchy.members.list",
                "metadata.hierarchy.rename",
                "metadata.hierarchy.members.set",
                "metadata.hierarchy.build",
              ].map((name) => [name, {}]),
            ),
            revisions: {
              metadata: revision,
              policy: 0,
              data: 1,
              security: authorityChange && revision > 7 ? 2 : 1,
              capability: 0,
              schemaEpoch: 1,
              commit: revision,
            },
          });
        if (catalogReads === 1) return response();
        return new Promise<Response>((resolve) => {
          finishCatalog = () => resolve(response());
        });
      }
      if (url !== "/api/read") throw new Error(`Unexpected endpoint ${url}`);
      const { function: fn } = JSON.parse(init.body).program;
      if (fn === "metadata.dimension.list")
        return result({
          rows: [
            {
              dimension_id: "Account",
              name: "Account",
              status: "Active",
              model_role: "Account",
            },
          ],
          nextAfterDimensionId: null,
          metadataRevision: revision,
          readContext: revision.toString(16).padStart(64, "0"),
        });
      if (fn === "metadata.member.list")
        return result({
          view: "basic",
          rows: ["Revenue", "Expense"].map((member_id) => ({
            member_id,
            name: member_id,
            status: "Active",
          })),
          nextAfterMemberId: null,
          metadataRevision: revision,
          readContext: revision.toString(16).padStart(64, "0"),
        });
      if (fn === "metadata.hierarchy.list")
        return result({
          dimensionId: "Account",
          metadataRevision: revision,
          rows: [
            {
              hierarchyId: "H",
              name: revision === 7 ? "Reporting" : "Current reporting",
              status: "Active",
              membershipMode: "explicit",
              isDefault: true,
              current: true,
              stateToken: "a".repeat(64),
              builtMetadataRevision: revision,
            },
          ],
          hasMore: false,
          nextAfterId: null,
        });
      if (fn === "metadata.hierarchy.members.list") {
        const response = () =>
          result({
            dimensionId: "Account",
            hierarchyId: "H",
            metadataRevision: revision,
            rows: savedMembers.map((memberId) => ({
              memberId,
              status: "Active",
            })),
            hasMore: false,
            nextAfterId: null,
          });
        if (revision === 7) return response();
        return new Promise<Response>((resolve) => {
          finishMembers = () =>
            resolve(
              failMembers
                ? Response.json(
                    {
                      error: "READ_UNAVAILABLE",
                      code: "READ_UNAVAILABLE",
                      message: "Read unavailable",
                    },
                    { status: 503 },
                  )
                : response(),
            );
        });
      }
      if (fn === "metadata.relationship.list")
        return result({
          hierarchyId: "H",
          metadataRevision: revision,
          rows: [],
          nextCursor: null,
        });
      throw new Error(`Unexpected read ${fn}`);
    }),
  );
  window.history.replaceState(
    null,
    "",
    "#/metadata/0?workspace=ws&application=model&metadataSection=tree&dimension=Account&hierarchy=H",
  );
  return {
    async start(
      session: boolean,
      original: HTMLInputElement,
      nextMembers = currentMembers,
    ) {
      revision += 1;
      savedMembers = nextMembers;
      finishCatalog = undefined;
      finishMembers = undefined;
      act(() => {
        if (session) {
          channel.dispatchEvent(
            new MessageEvent("message", { data: { state: "authenticated" } }),
          );
          // jsdom does not emulate inert blur. Chromium does this before identity resolves.
          original.blur();
        } else fireEvent(document, new Event("visibilitychange"));
      });
      await waitFor(() => expect(finishCatalog).toBeTypeOf("function"));
      await act(async () => finishCatalog!());
      await waitFor(() => expect(finishMembers).toBeTypeOf("function"));
      expect(original.isConnected).toBe(false);
    },
    async finish() {
      await act(async () => finishMembers!());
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

async function openHierarchyEditor(editName = true) {
  render(<App />);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Build hierarchy" }),
    ).toBeEnabled(),
  );
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  const name = screen.getByLabelText("Hierarchy name") as HTMLInputElement;
  await waitFor(() => expect(name).toBeVisible());
  if (editName)
    fireEvent.change(name, { target: { value: "My reporting name" } });
  name.focus();
  name.setSelectionRange(3, 12, "backward");
  return name;
}

it.each([false, true])(
  "restores typing to the current hierarchy input after a full metadata workspace remount (session=%s)",
  async (session) => {
    const current = metadataRefreshFixture();
    const original = await openHierarchyEditor();
    await current.start(session, original);
    await current.finish();
    const name = screen.getByLabelText("Hierarchy name") as HTMLInputElement;
    expect(name).not.toBe(original);
    expect(name).toHaveValue("My reporting name");
    expect(name).toHaveFocus();
    expect([
      name.selectionStart,
      name.selectionEnd,
      name.selectionDirection,
    ]).toEqual([3, 12, "backward"]);
  },
);

it("does not describe unread hierarchy membership as empty while a current snapshot is loading", async () => {
  const current = metadataRefreshFixture();
  const original = await openHierarchyEditor();
  await current.start(false, original);
  expect(screen.queryByText(/0 declared members/)).toBeNull();
  expect(
    screen.queryByLabelText("Include Revenue in Current reporting"),
  ).toBeNull();
  expect(
    screen.queryByText("All members are placed in this hierarchy."),
  ).toBeNull();
  await current.finish();
  expect(
    screen.getByLabelText("Include Revenue in Current reporting"),
  ).toBeChecked();
});

it.each(["focus", "pointer", "keyboard"])(
  "does not restore earlier typing focus after a later %s action",
  async (kind) => {
    const current = metadataRefreshFixture();
    const original = await openHierarchyEditor();
    await current.start(false, original);
    const outside = document.createElement("button");
    outside.textContent = "Other task";
    document.body.append(outside);
    try {
      if (kind === "focus") outside.focus();
      if (kind === "pointer") fireEvent.pointerDown(document.body);
      if (kind === "keyboard") fireEvent.keyDown(document.body, { key: "Tab" });
      await current.finish();
      expect(screen.getByLabelText("Hierarchy name")).not.toHaveFocus();
      if (kind === "focus") expect(outside).toHaveFocus();
    } finally {
      outside.remove();
    }
  },
);

it("does not carry focus across a changed metadata authority", async () => {
  const current = metadataRefreshFixture({ authorityChange: true });
  const original = await openHierarchyEditor();
  await current.start(false, original);
  fireEvent.click(
    screen.getByText("Hierarchy properties and membership", {
      selector: "summary",
    }),
  );
  await current.finish();
  expect(screen.getByLabelText("Hierarchy name")).toBeVisible();
  expect(screen.getByLabelText("Hierarchy name")).not.toHaveFocus();
});

it("does not restore focus or invent empty membership when the current member read fails", async () => {
  const current = metadataRefreshFixture({ failMembers: true });
  const original = await openHierarchyEditor();
  await current.start(false, original);
  await current.finish();
  expect(screen.getByLabelText("Hierarchy name")).not.toHaveFocus();
  expect(
    screen.queryByLabelText("Include Revenue in Current reporting"),
  ).toBeNull();
  expect(
    screen.getByText("Current hierarchy membership is unavailable."),
  ).toBeVisible();
  expect(screen.queryByText(/0 declared members/)).toBeNull();
});

it("abandons a pending field handoff when the user leaves the current route", async () => {
  const current = metadataRefreshFixture();
  const original = await openHierarchyEditor();
  await current.start(false, original);
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  await waitFor(() => expect(window.location.hash).toContain("/home/"));
  await current.finish();
  expect(screen.queryByLabelText("Hierarchy name")).toBeNull();
});

it.each([true, false])(
  "settles a matching remote membership change after a full current read (include=%s)",
  async (include) => {
    const current = metadataRefreshFixture({
      initialMembers: include ? [] : ["Revenue"],
      currentMembers: include ? ["Revenue"] : [],
    });
    const original = await openHierarchyEditor(false);
    fireEvent.click(screen.getByLabelText("Include Revenue in Reporting"));
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    await current.start(false, original);
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    await current.finish();
    await waitFor(() => expect(unsavedWorkSnapshot()).toHaveLength(0));
    expect(
      screen.queryByRole("button", { name: "Update hierarchy draft" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Save hierarchy membership" }),
    ).toBeDisabled();
    expect(screen.getByText(/0 pending changes/)).toBeVisible();
    const checkbox = screen.getByLabelText(
      "Include Revenue in Current reporting",
    );
    if (include) expect(checkbox).toBeChecked();
    else expect(checkbox).not.toBeChecked();
    // Once satisfied, this is saved state, not a Boolean override that freezes later reads.
    await current.start(
      false,
      screen.getByLabelText("Hierarchy name") as HTMLInputElement,
      include ? [] : ["Revenue"],
    );
    await current.finish();
    if (include)
      expect(
        screen.getByLabelText("Include Revenue in Current reporting"),
      ).not.toBeChecked();
    else
      expect(
        screen.getByLabelText("Include Revenue in Current reporting"),
      ).toBeChecked();
    expect(unsavedWorkSnapshot()).toHaveLength(0);
  },
);

it("keeps a membership draft when its current read fails", async () => {
  const current = metadataRefreshFixture({
    initialMembers: ["Revenue"],
    currentMembers: [],
    failMembers: true,
  });
  const original = await openHierarchyEditor(false);
  fireEvent.click(screen.getByLabelText("Include Revenue in Reporting"));
  await current.start(false, original);
  await current.finish();
  expect(
    screen.getByText("Current hierarchy membership is unavailable."),
  ).toBeVisible();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});

it("settles only matching membership intent while retaining an independent rename and unmatched inclusion", async () => {
  const current = metadataRefreshFixture({
    initialMembers: ["Revenue"],
    currentMembers: [],
  });
  const original = await openHierarchyEditor();
  fireEvent.click(screen.getByLabelText("Include Revenue in Reporting"));
  fireEvent.click(screen.getByLabelText("Include Expense in Reporting"));
  await current.start(false, original);
  await current.finish();
  expect(screen.getByLabelText("Hierarchy name")).toHaveValue(
    "My reporting name",
  );
  expect(
    screen.getByLabelText("Include Expense in Current reporting"),
  ).toBeChecked();
  expect(
    screen.getByLabelText("Include Revenue in Current reporting"),
  ).not.toBeChecked();
  expect(screen.getByText(/1 pending changes/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Update hierarchy draft" }),
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "Save hierarchy membership" }),
  ).toBeDisabled();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
});
