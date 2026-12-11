import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readSecurityProgram } from "./api";
import { SavedViewScopePicker } from "./SavedViewScopePicker";
import { DimensionTagScopePicker } from "./DimensionTagScopePicker";

vi.mock("./api", () => ({ readSecurityProgram: vi.fn() }));
const read = vi.mocked(readSecurityProgram);
afterEach(() => vi.resetAllMocks());
const app = {
  workspaceId: "owned",
  applicationId: "planning",
  name: "Planning",
  status: "Active",
};
const snapshot = "a".repeat(64);
const viewKey = { objectType: "saved_view" as const, objectId: "view-150" };
const tagKey = { dimensionId: "Entity", tagId: "T150" };
const view = { ...viewKey, objectName: "North America forecast" };
const tag = {
  ...tagKey,
  dimensionName: "Business unit",
  tagName: "North America",
};
type Kind = "views" | "tags";
function page(kind: Kind, rows: any[], context = snapshot) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    [kind === "views" ? "objects" : "tags"]: rows,
    snapshotToken: context,
    nextAfter: null,
  };
}
function component(
  kind: Kind,
  changed: (...args: any[]) => void,
  currentApp = app,
) {
  return kind === "views" ? (
    <SavedViewScopePicker
      app={currentApp}
      available
      selector={viewKey}
      onSelect={changed}
    />
  ) : (
    <DimensionTagScopePicker
      app={currentApp}
      available
      disabled={false}
      selector={{ Entity: ["T150"] }}
      onChange={changed}
    />
  );
}
const rows = (kind: Kind) => (kind === "views" ? [view] : [tag]);
const label = (kind: Kind) =>
  kind === "views" ? view.objectName : tag.tagName;
const retry = (kind: Kind) =>
  kind === "views" ? "Retry saved views" : "Retry dimension tags";

it.each(["views", "tags"] as const)(
  "resolves a reopened %s selection outside the browse page without changing its identity",
  async (kind) => {
    read.mockImplementation(async (_app, _fn, args) =>
      page(kind, "keys" in args ? rows(kind) : []),
    );
    const changed = vi.fn();
    render(component(kind, changed));
    await screen.findByText(
      kind === "views"
        ? `${view.objectName} · ${view.objectId}`
        : `${tag.tagName} · ${tag.tagId}`,
      { selector: kind === "views" ? "span" : "strong" },
    );
    expect(read.mock.calls.map((call) => call[2])).toEqual([
      { limit: 50 },
      {
        keys: [kind === "views" ? viewKey : tagKey],
        expectedSnapshot: snapshot,
      },
    ]);
    expect(changed).not.toHaveBeenCalled();
  },
);

it.each(["views", "tags"] as const)(
  "retains unavailable %s identities and explains the missing choice",
  async (kind) => {
    read.mockResolvedValue(page(kind, []));
    const changed = vi.fn();
    render(component(kind, changed));
    await screen.findByText(
      kind === "views"
        ? "The selected view is not available in the current choices."
        : "Some selected tags are not available in the current choices.",
    );
    if (kind === "views")
      expect(screen.getByRole("combobox")).toHaveValue(viewKey.objectId);
    else
      expect(
        screen.getByRole("region", { name: "Selected tags" }),
      ).toHaveTextContent("T150");
    expect(changed).not.toHaveBeenCalled();
  },
);

it.each(["views", "tags"] as const)(
  "rejects mismatched %s selection labels and recovers through a fresh read",
  async (kind) => {
    let stale = true;
    read.mockImplementation(async (_app, _fn, args) =>
      page(
        kind,
        "keys" in args ? rows(kind) : [],
        "keys" in args && stale ? "b".repeat(64) : snapshot,
      ),
    );
    const changed = vi.fn();
    render(component(kind, changed));
    await screen.findByRole("button", { name: retry(kind) });
    expect(screen.queryByText(new RegExp(label(kind)))).toBeNull();
    stale = false;
    fireEvent.click(screen.getByRole("button", { name: retry(kind) }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: retry(kind) })).toBeNull(),
    );
    expect(changed).not.toHaveBeenCalled();
  },
);

it.each(["views", "tags"] as const)(
  "rejects an unrequested %s label",
  async (kind) => {
    const unexpected =
      kind === "views"
        ? { ...view, objectId: "view-other" }
        : { ...tag, tagId: "Other" };
    read.mockImplementation(async (_app, _fn, args) =>
      page(kind, "keys" in args ? [unexpected] : []),
    );
    const changed = vi.fn();
    render(component(kind, changed));
    await screen.findByRole("button", { name: retry(kind) });
    expect(screen.queryByText(new RegExp(label(kind)))).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  },
);

it("bounds Unicode selection lookup bodies and resolves names used by selected-tag search", async () => {
  const dimension = "😀".repeat(200);
  const ids = Array.from(
    { length: 100 },
    (_, i) => `T${String(i).padStart(3, "0")}`,
  );
  read.mockImplementation(async (_app, _fn, args: any) =>
    page(
      "tags",
      args.keys
        ? args.keys.map((key: any) => ({
            ...key,
            dimensionName: "International unit",
            tagName: `Responsibility ${key.tagId}`,
          }))
        : [],
    ),
  );
  const changed = vi.fn();
  render(
    <DimensionTagScopePicker
      app={app}
      available
      disabled={false}
      selector={{ [dimension]: ids }}
      onChange={changed}
    />,
  );
  await screen.findByRole("button", { name: "Refresh dimension tags" });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Refresh dimension tags" }),
    ).toBeEnabled(),
  );
  const lookups = read.mock.calls.filter((call) => "keys" in call[2]);
  expect(lookups.length).toBeGreaterThan(1);
  expect(
    lookups.flatMap((call) =>
      (call[2] as any).keys.map((key: any) => key.tagId),
    ),
  ).toEqual(ids);
  for (const [scope, fn, args] of lookups) {
    const body = JSON.stringify({
      workspaceId: scope.workspaceId,
      applicationId: scope.applicationId,
      program: { languageVersion: 2, function: fn, arguments: args },
    });
    expect(new TextEncoder().encode(body).length).toBeLessThan(16_384);
    expect((args as any).keys.length).toBeLessThanOrEqual(100);
    expect(args).toHaveProperty("expectedSnapshot", snapshot);
  }
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find selected tags" }),
    { target: { value: "Responsibility T099" } },
  );
  const selected = screen.getByRole("region", { name: "Selected tags" });
  expect(within(selected).getAllByRole("listitem")).toHaveLength(1);
  expect(selected).toHaveTextContent("Responsibility T099");
  expect(changed).not.toHaveBeenCalled();
});

it("cancels a late selected-name read after leaving the application", async () => {
  let finish!: (value: any) => void;
  read.mockImplementation(async (scope, _fn, args) => {
    if (scope.applicationId === "planning" && "keys" in args)
      return new Promise((resolve) => {
        finish = resolve;
      });
    return {
      ...page(
        "views",
        "keys" in args ? [{ ...view, objectName: "Current name" }] : [],
      ),
      applicationId: scope.applicationId,
    };
  });
  const changed = vi.fn(),
    rendered = render(component("views", changed));
  await waitFor(() => expect(finish).toBeDefined());
  const pendingSignal = read.mock.calls[1][3];
  rendered.rerender(
    component("views", changed, { ...app, applicationId: "other" }),
  );
  await screen.findByText(`Current name · ${viewKey.objectId}`, {
    selector: "span",
  });
  expect(pendingSignal?.aborted).toBe(true);
  await act(async () => finish(page("views", [view])));
  expect(screen.queryByText(new RegExp(view.objectName))).toBeNull();
  expect(changed).not.toHaveBeenCalled();
});
