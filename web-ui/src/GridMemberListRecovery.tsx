import { useEffect, useState } from "react";
import { ApiError, readProgram } from "./api";
import {
  checkedMemberListDetail,
  type MemberListSummary,
} from "./member-list-data";
import type { GridMemberListReference } from "./grid-read-contract";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

type Detail = {
  value?: MemberListSummary;
  unavailable?: boolean;
  failed?: boolean;
};

export function GridMemberListRecovery({
  app,
  catalog,
  references,
  disabled,
  onOpen,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  references: GridMemberListReference[];
  disabled: boolean;
  onOpen: (reference: GridMemberListReference) => void;
}) {
  const canRead = Boolean(catalog.functions["metadata.member_list.read"]);
  const referenceKey = JSON.stringify(references);
  const owner = JSON.stringify([
    app.workspaceId,
    app.applicationId,
    catalog.accessContext,
    catalog.metadataReadContext,
    catalog.applicationAccess,
    catalog.revisions.metadata,
    catalog.revisions.policy,
    catalog.revisions.security,
    catalog.revisions.schemaEpoch,
    catalog.revisions.capability,
    canRead,
    referenceKey,
  ]);
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    owner: string;
    entries: Record<string, Detail>;
    reading: boolean;
  }>();
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    const ids = [
      ...new Set(
        (JSON.parse(referenceKey) as GridMemberListReference[]).map(
          (ref) => ref.listId,
        ),
      ),
    ];
    let next = 0;
    setSnapshot({ owner, entries: {}, reading: true });
    // A complete selection can reference many lists. Bound concurrent detail
    // reads, and stop queued work as well as live requests on context changes.
    const worker = async () => {
      while (!controller.signal.aborted && next < ids.length) {
        const listId = ids[next++];
        let entry: Detail;
        try {
          entry = {
            value: checkedMemberListDetail(
              await readProgram<unknown>(
                app,
                "metadata.member_list.read",
                { listId },
                controller.signal,
              ),
              listId,
              catalog.revisions,
            ),
          };
        } catch (error) {
          const unavailable =
            error instanceof ApiError &&
            (error.kind === "authentication" ||
              error.kind === "authorization" ||
              error.code === "MEMBER_LIST_NOT_FOUND");
          entry = unavailable ? { unavailable: true } : { failed: true };
        }
        if (controller.signal.aborted) return;
        setSnapshot((current) =>
          current?.owner === owner
            ? { ...current, entries: { ...current.entries, [listId]: entry } }
            : current,
        );
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(4, ids.length) }, worker),
    ).then(() => {
      if (!controller.signal.aborted)
        setSnapshot((current) =>
          current?.owner === owner ? { ...current, reading: false } : current,
        );
    });
    return () => controller.abort();
  }, [owner, attempt]);
  const current = snapshot?.owner === owner && canRead ? snapshot : undefined;
  return (
    <section
      className="grid-member-list-recovery"
      aria-label="Member lists used by this view"
    >
      <h3>Member lists used by this view</h3>
      <ul>
        {references.map((reference) => {
          const entry =
            current && Object.hasOwn(current.entries, reference.listId)
              ? current.entries[reference.listId]
              : undefined;
          const value = entry?.value;
          const name = value?.name || reference.listId;
          const status = !canRead
            ? "Details unavailable"
            : !entry
              ? "Checking…"
              : entry.unavailable
                ? "Unavailable"
                : entry.failed
                  ? "Details unavailable"
                  : value?.dimensionId !== reference.dimensionId
                    ? "Different dimension"
                    : value.status === "Inactive"
                      ? "Inactive"
                      : value.status === "Active" &&
                          value.active !== false &&
                          value.valid !== false &&
                          value.executable !== false &&
                          value.sourceCurrent !== false &&
                          value.source?.active !== false
                        ? "Active"
                        : "Unavailable";
          return (
            <li key={JSON.stringify(reference)}>
              <span className="grid-member-list-name">
                <strong>{name}</strong>
                <small>
                  {reference.dimensionId}
                  {name !== reference.listId ? ` · ${reference.listId}` : ""}
                </small>
              </span>
              <span className="grid-member-list-status">{status}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`Open ${name}`}
                onClick={() => onOpen(reference)}
              >
                Open
              </button>
            </li>
          );
        })}
      </ul>
      {current &&
        Object.values(current.entries).some((entry) => entry.failed) && (
          <button
            type="button"
            disabled={disabled || current.reading}
            onClick={() => setAttempt((value) => value + 1)}
          >
            Retry list details
          </button>
        )}
    </section>
  );
}
