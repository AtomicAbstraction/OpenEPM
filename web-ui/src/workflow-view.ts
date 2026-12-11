import { useEffect, useMemo, useState } from "react";
import { readProgram } from "./api";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { resolveWorkflowDestination } from "./workflow-destination";
import type { GridDataSource } from "./grid-read-contract";

export type WorkflowViewPresentation = {
  gridId: string;
  canonicalDigest: string;
  name: string;
  source: GridDataSource | null;
};

/** Recognize an exact read; the destination still performs its current read. */
export function workflowViewPresentation(
  value: unknown,
  viewId: string,
  digest: string,
): WorkflowViewPresentation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const grid = value as Record<string, unknown>;
  if (
    grid.gridId !== viewId ||
    grid.canonicalDigest !== digest ||
    typeof grid.name !== "string" ||
    !grid.name.trim()
  )
    return null;
  const definition = grid.definition as { dataSource?: unknown } | undefined;
  const dataSource = definition?.dataSource as
    | Partial<GridDataSource>
    | undefined;
  const source: GridDataSource | null =
    dataSource &&
    ((dataSource.kind === "raw" && dataSource.resultKey === null) ||
      ((dataSource.kind === "calculated" || dataSource.kind === "combined") &&
        typeof dataSource.resultKey === "string" &&
        Boolean(dataSource.resultKey.trim())))
      ? { kind: dataSource.kind!, resultKey: dataSource.resultKey! }
      : null;
  return { gridId: viewId, canonicalDigest: digest, name: grid.name, source };
}

/** Optional presentation read for one selected exact destination. */
export function useWorkflowView(
  app: ApplicationSummary | undefined,
  catalog: ApplicationCatalog | null,
  destination: unknown,
): WorkflowViewPresentation | null {
  const resolved = resolveWorkflowDestination(destination, catalog);
  const view =
    resolved.supported && resolved.page === "grid" ? resolved.focus : null;
  const workspaceId = app?.workspaceId;
  const applicationId = app?.applicationId;
  const viewId = view?.viewId;
  const digest = view?.viewDigest;
  const authority = app && catalog ? outcomeAuthorityKey(app, catalog) : "";
  const metadata = catalog?.revisions.metadata;
  const policy = catalog?.revisions.policy;
  const request = useMemo(
    () =>
      workspaceId && applicationId && viewId && digest && authority
        ? {
            scope: { workspaceId, applicationId },
            viewId,
            digest,
            authority,
            metadata,
            policy,
          }
        : null,
    [workspaceId, applicationId, viewId, digest, authority, metadata, policy],
  );
  const [read, setRead] = useState<{
    request: NonNullable<typeof request>;
    view: WorkflowViewPresentation;
  } | null>(null);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void readProgram<unknown>(
      request.scope,
      "grid.definition.read",
      { gridId: request.viewId },
      controller.signal,
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        const view = workflowViewPresentation(
          value,
          request.viewId,
          request.digest,
        );
        if (view) setRead({ request, view });
      })
      // The existing exact-reference link remains usable if its optional label
      // cannot be read. Opening it performs its own current authorization/read.
      .catch(() => {});
    return () => controller.abort();
  }, [request]);
  return request && read?.request === request ? read.view : null;
}
