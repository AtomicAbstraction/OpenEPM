import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ViewMemoryProvider } from "./view-memory";
import {
  dataViewNavigationOwner,
  useDataViewNavigation,
  returnDataView,
} from "./data-view-navigation";
import { RunNavigation } from "./RunNavigation";
import type { ApplicationCatalog, Scope } from "./types";

const app = { workspaceId: "ws", applicationId: "plan" };
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: { "grid.definition.read": {} },
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const remembered = {
  selectedId: "budget",
  viewId: "budget",
  viewDigest: "b".repeat(64),
  viewName: "Budget inputs",
  semantics: "stored",
  libraryOpen: false,
};

it.each([
  ["same access", app, catalog, "planner", true],
  [
    "new data",
    app,
    { ...catalog, revisions: { ...catalog.revisions, data: 2, commit: 2 } },
    "planner",
    true,
  ],
  [
    "different application",
    { ...app, applicationId: "other" },
    catalog,
    "planner",
    false,
  ],
  [
    "different workspace",
    { ...app, workspaceId: "other" },
    catalog,
    "planner",
    false,
  ],
  ["different subject", app, catalog, "other", false],
  [
    "access context changed",
    app,
    { ...catalog, accessContext: "new" },
    "planner",
    false,
  ],
  [
    "security changed",
    app,
    { ...catalog, revisions: { ...catalog.revisions, security: 2 } },
    "planner",
    false,
  ],
  [
    "metadata changed",
    app,
    { ...catalog, revisions: { ...catalog.revisions, metadata: 2 } },
    "planner",
    false,
  ],
  [
    "read capability removed",
    app,
    { ...catalog, functions: {} },
    "planner",
    false,
  ],
] as const)(
  "returns only the same authorized view: %s",
  (_name, nextApp, nextCatalog, subject, visible) => {
    const open = vi.fn();
    function Screen({
      editing,
      scope,
      authority,
      user,
    }: {
      editing: boolean;
      scope: Scope;
      authority: ApplicationCatalog;
      user: string;
    }) {
      const [memory, setMemory] = useDataViewNavigation(
        dataViewNavigationOwner(scope, authority, user),
      );
      return editing ? (
        <button onClick={() => setMemory(remembered)}>Open saved view</button>
      ) : (
        <RunNavigation
          view={returnDataView(memory, authority)}
          onOpenView={open}
          completed
        />
      );
    }
    const tree = (
      editing: boolean,
      scope = app,
      authority: ApplicationCatalog = catalog,
      user = "planner",
    ) => (
      <ViewMemoryProvider identity="same-session">
        <Screen
          key={editing ? "data" : "rule"}
          editing={editing}
          scope={scope}
          authority={authority}
          user={user}
        />
      </ViewMemoryProvider>
    );
    const view = render(tree(true));
    fireEvent.click(screen.getByRole("button", { name: "Open saved view" }));
    view.rerender(tree(false, nextApp, nextCatalog, subject));
    const button = screen.queryByRole("button", {
      name: "Return to Budget inputs",
    });
    if (visible) {
      expect(button).toBeVisible();
      fireEvent.click(button!);
      expect(open).toHaveBeenCalledExactlyOnceWith({
        viewId: "budget",
        viewDigest: "b".repeat(64),
        analyticalRead: { semantics: "stored" },
      });
    } else {
      expect(button).toBeNull();
      expect(open).not.toHaveBeenCalled();
    }
  },
);
