import type { ApplicationCatalog, Scope } from "./types";
import type { SavedViewContext } from "./reference-handoff";
import { useViewMemory } from "./view-memory";

// The same authority boundary owns both restoration and the visible return link.
// Data revision is deliberately excluded: returning must read fresh values.
export function dataViewNavigationOwner(
  app: Scope | undefined,
  catalog: ApplicationCatalog | null,
  subject: string,
) {
  return JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    subject,
    catalog?.accessContext,
    catalog?.applicationAccess,
    catalog?.revisions.metadata,
    catalog?.revisions.policy,
    catalog?.revisions.security,
    catalog?.revisions.schemaEpoch,
    Object.keys(catalog?.functions || {}).sort(),
  ]);
}

export function useDataViewNavigation(owner: string) {
  return useViewMemory(owner, "data-view-navigation", {
    selectedId: "",
    viewId: "",
    viewDigest: "",
    viewName: "",
    semantics: "",
    libraryOpen: true as boolean,
  });
}

export type ReturnDataView = SavedViewContext & { name: string };

export function returnDataView(
  memory: ReturnType<typeof useDataViewNavigation>[0],
  catalog: ApplicationCatalog | null,
): ReturnDataView | null {
  if (
    !catalog?.functions["grid.definition.read"] ||
    !memory.viewId ||
    !/^[0-9a-f]{64}$/.test(memory.viewDigest) ||
    (memory.semantics !== "own" && memory.semantics !== "stored")
  )
    return null;
  return {
    viewId: memory.viewId,
    viewDigest: memory.viewDigest,
    analyticalRead: { semantics: memory.semantics },
    name: memory.viewName || memory.viewId,
  };
}
