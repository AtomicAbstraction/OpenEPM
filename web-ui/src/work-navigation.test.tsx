import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { continuingWorkFocus, useWorkOrigin } from "./work-navigation";
import { WorkflowReturnBar } from "./WorkflowReturnBar";
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog, Scope } from "./types";

const scope = { workspaceId: "ws", applicationId: "plan" };
const origin = { occurrenceId: "occurrence", activityId: "review" };
const pending = { ...origin, pendingTaskId: "submitted-operation" };
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {},
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};

it("carries only work and unresolved operation references across supporting workspaces", () => {
  let focus = { ...scope, ...pending };
  for (const [from, to] of [
    ["rules", "grid"],
    ["grid", "data"],
    ["data", "monitor"],
    ["monitor", "grid"],
  ]) {
    const next = continuingWorkFocus(from!, to!, scope, focus, {});
    expect(next).toEqual(pending);
    focus = { ...scope, ...next } as typeof focus;
  }
});

it("leaves old work on a deliberate exit, new origin or application switch", () => {
  for (const to of [
    "home",
    "applications",
    "overview",
    "flows",
    "metadata",
    "security",
  ])
    expect(continuingWorkFocus("grid", to, scope, pending, {})).toEqual({});
  for (const destination of [
    { ...scope, applicationId: "other" },
    { ...scope, workspaceId: "other" },
    { occurrenceId: "new-work" },
    { returnTaskId: "new-task" },
    { referenceHandoff: undefined },
  ])
    expect(
      continuingWorkFocus("rules", "grid", scope, pending, destination),
    ).toEqual({});
  expect(continuingWorkFocus("flows", "grid", scope, pending, {})).toEqual({});
});

it.each([
  "data",
  "identity",
  "authority",
  "application",
  "occurrence",
  "activity",
])("keeps names only in matching presentation context: %s", (change) => {
  const onReturn = vi.fn();
  function Remember() {
    const [, set] = useWorkOrigin(scope, catalog);
    return (
      <button
        onClick={() =>
          set({
            ...origin,
            activityName: "Review personnel forecast",
            workflowName: "Regional forecast",
            startedAt: "2026-11-30T09:00:00Z",
          })
        }
      >
        Remember origin
      </button>
    );
  }
  function Fixture({ remembered = false }: { remembered?: boolean }) {
    const nextScope: Scope =
      change === "application" && remembered
        ? { ...scope, applicationId: "other" }
        : scope;
    const nextCatalog =
      remembered && ["data", "authority"].includes(change)
        ? {
            ...catalog,
            revisions: {
              ...catalog.revisions,
              [change === "data" ? "data" : "security"]: 2,
            },
          }
        : catalog;
    return (
      <ViewMemoryProvider
        identity={change === "identity" && remembered ? "other" : "planner"}
      >
        {remembered ? (
          <WorkflowReturnBar
            scope={nextScope}
            catalog={nextCatalog}
            target={{
              kind: "workflowActivity",
              ...origin,
              ...(change === "occurrence" ? { occurrenceId: "another" } : {}),
              ...(change === "activity" ? { activityId: "another" } : {}),
            }}
            disabled={false}
            onReturn={onReturn}
          />
        ) : (
          <Remember />
        )}
      </ViewMemoryProvider>
    );
  }
  const view = render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Remember origin" }));
  view.rerender(<Fixture remembered />);
  if (change === "data")
    expect(screen.getByText("Review personnel forecast")).toBeVisible();
  else {
    expect(screen.queryByText("Review personnel forecast")).toBeNull();
    expect(screen.getByText("Opened from a workflow activity")).toBeVisible();
  }
  fireEvent.click(screen.getByRole("button", { name: "Return to activity" }));
  expect(onReturn).toHaveBeenCalledOnce();
});
