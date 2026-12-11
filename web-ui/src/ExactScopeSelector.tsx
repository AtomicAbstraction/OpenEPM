import { useEffect, useMemo, useRef, useState } from "react";
import { readProgram } from "./api";
import {
  activeFactDimensions,
  collectCapabilityDimensions,
  collectCapabilityMembers,
  type MetadataDimension,
  type MetadataMember,
} from "./metadata-data";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import { collectSelectionRows } from "./member-selection/native-selection";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

export function serializedExactScope(scope: Record<string, string>) {
  return Object.entries(scope)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([dimension, member]) => `${dimension}=${member}`)
    .join("; ");
}

type ExactScopeSelectorProps = {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  value: Record<string, string>;
  dimensions?: MetadataDimension[];
  metadataRevision?: number | null;
  disabled?: boolean;
  emptyMessage?: string;
  onChange: (value: Record<string, string>) => void;
};

export function ExactScopeSelector(props: ExactScopeSelectorProps) {
  const { app, catalog } = props;
  const context = JSON.stringify([
    app && catalog ? outcomeAuthorityKey(app, catalog) : null,
    catalog?.revisions.metadata,
    catalog?.revisions.policy,
    catalog?.revisions.schemaEpoch,
    props.metadataRevision,
    Boolean(props.dimensions),
    Object.keys(catalog?.functions ?? {}).sort(),
  ]);
  return <CurrentExactScopeSelector key={context} {...props} />;
}

function CurrentExactScopeSelector({
  app,
  catalog,
  value,
  dimensions: providedDimensions,
  metadataRevision: providedMetadataRevision,
  disabled = false,
  emptyMessage = "Add at least one dimension, or choose the whole application.",
  onChange,
}: ExactScopeSelectorProps) {
  const [loadedDimensions, setLoadedDimensions] = useState<MetadataDimension[]>(
    [],
  );
  const [loadedMetadataRevision, setLoadedMetadataRevision] = useState<
    number | null
  >(null);
  const [members, setMembers] = useState<Record<string, MetadataMember[]>>({});
  const [addDimensionId, setAddDimensionId] = useState("");
  const [dialogDimensionId, setDialogDimensionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [memberReadFailed, setMemberReadFailed] = useState(false);
  const pendingOpen = useRef<AbortController | null>(null);
  const dimensions = providedDimensions || loadedDimensions;
  const metadataRevision =
    providedMetadataRevision === undefined
      ? loadedMetadataRevision
      : providedMetadataRevision;
  const canReadDimensions = Boolean(
    providedDimensions || catalog?.functions["metadata.dimension.list"],
  );
  const canReadMembers = Boolean(catalog?.functions["metadata.member.list"]);
  const nativeAvailable = Boolean(catalog?.functions["metadata.member.select"]);
  const revisionCurrent = metadataRevision === catalog?.revisions.metadata;

  useEffect(() => {
    if (disabled) {
      pendingOpen.current?.abort();
      setDialogDimensionId("");
      setBusy(false);
    }
    return () => pendingOpen.current?.abort();
  }, [disabled]);

  useEffect(() => {
    // The keyed wrapper owns context/source resets. Resetting here also
    // clears a user's pending choice when an equivalent supplied list arrives.
    if (!app || !canReadDimensions || providedDimensions) return;
    const controller = new AbortController();
    setBusy(true);
    void collectCapabilityDimensions((arguments_) =>
      readProgram(
        app,
        "metadata.dimension.list",
        arguments_,
        controller.signal,
      ),
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setLoadedDimensions(activeFactDimensions(result.rows));
        setLoadedMetadataRevision(result.finalPage.metadataRevision);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read the current dimensions.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [canReadDimensions, providedDimensions]);

  const dimensionById = useMemo(
    () =>
      new Map(
        dimensions.map((dimension) => [dimension.dimension_id, dimension]),
      ),
    [dimensions],
  );
  const selectedDimensionKey = JSON.stringify(Object.entries(value).sort());

  useEffect(() => {
    if (!app || metadataRevision === null || !canReadMembers || nativeAvailable)
      return;
    const missing = Object.keys(value).filter(
      (dimensionId) => !members[dimensionId],
    );
    if (!missing.length) return;
    const controller = new AbortController();
    setMemberReadFailed(false);
    void Promise.all(
      missing.map(async (dimensionId) => {
        const result = await collectCapabilityMembers(
          dimensionId,
          (arguments_) =>
            readProgram(
              app,
              "metadata.member.list",
              arguments_,
              controller.signal,
            ),
          metadataRevision,
        );
        return [
          dimensionId,
          result.rows.filter((member) => member.status === "Active"),
        ] as const;
      }),
    )
      .then((loaded) => {
        if (!controller.signal.aborted)
          setMembers((current) => ({
            ...current,
            ...Object.fromEntries(loaded),
          }));
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setMemberReadFailed(true);
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to verify the selected scope members.",
          );
        }
      });
    return () => controller.abort();
  }, [metadataRevision, selectedDimensionKey, canReadMembers, nativeAvailable]);

  async function ensureMembers(dimensionId: string, signal: AbortSignal) {
    if (!app || metadataRevision === null) return [];
    if (members[dimensionId]) return members[dimensionId];
    if (!canReadMembers)
      throw new Error(
        "Current member read access is required to choose scope.",
      );
    const result = await collectCapabilityMembers(
      dimensionId,
      (arguments_) =>
        readProgram(app, "metadata.member.list", arguments_, signal),
      metadataRevision,
    );
    signal.throwIfAborted();
    const active = result.rows.filter((member) => member.status === "Active");
    setMembers((current) => ({ ...current, [dimensionId]: active }));
    return active;
  }

  async function open(dimensionId: string) {
    if (!dimensionId || disabled || !revisionCurrent) return;
    pendingOpen.current?.abort();
    setError("");
    if (nativeAvailable) {
      setDialogDimensionId(dimensionId);
      return;
    }
    const controller = new AbortController();
    pendingOpen.current = controller;
    setBusy(true);
    try {
      const available = await ensureMembers(dimensionId, controller.signal);
      if (controller.signal.aborted) return;
      if (!available.length)
        throw new Error("No active authorized members are available.");
      setDialogDimensionId(dimensionId);
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to read the current members.",
        );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const selectedEntries = Object.entries(value).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const dialogMembers = members[dialogDimensionId] || [];
  const dialogInitialMember = value[dialogDimensionId];

  return (
    <section className="exact-scope-selector" aria-label="Exact member scope">
      <div className="exact-scope-grid" aria-busy={busy}>
        <div className="exact-scope-grid-heading" aria-hidden="true">
          <span>Dimension</span>
          <span>Selected member</span>
          <span>Actions</span>
        </div>
        {selectedEntries.map(([dimensionId, memberId]) => {
          const member = members[dimensionId]?.find(
            (item) => item.member_id === memberId,
          );
          return (
            <div className="exact-scope-row" key={dimensionId}>
              <strong>
                {dimensionById.get(dimensionId)?.name || dimensionId}
              </strong>
              {nativeAvailable &&
              app &&
              catalog &&
              metadataRevision !== null ? (
                <ExactScopeMemberName
                  key={JSON.stringify([
                    dimensionId,
                    memberId,
                    metadataRevision,
                  ])}
                  app={app}
                  catalog={catalog}
                  metadataRevision={metadataRevision}
                  dimensionId={dimensionId}
                  memberId={memberId}
                />
              ) : (
                <span>
                  {member?.name ||
                    (memberReadFailed || !canReadMembers
                      ? memberId
                      : "Reading member…")}
                </span>
              )}
              <div>
                <button
                  type="button"
                  disabled={
                    disabled ||
                    busy ||
                    !revisionCurrent ||
                    !dimensionById.has(dimensionId)
                  }
                  onClick={() => void open(dimensionId)}
                  aria-label={`Change ${dimensionById.get(dimensionId)?.name || "selected dimension"} scope member`}
                >
                  Change
                </button>
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => {
                    const next = { ...value };
                    delete next[dimensionId];
                    onChange(next);
                  }}
                  aria-label={`Remove ${dimensionById.get(dimensionId)?.name || "selected dimension"} from scope`}
                >
                  Remove
                </button>
              </div>
            </div>
          );
        })}
        {!selectedEntries.length && (
          <p className="exact-scope-empty">{emptyMessage}</p>
        )}
      </div>
      <div className="exact-scope-add">
        <label>
          Add dimension
          <select
            value={addDimensionId}
            disabled={
              disabled || busy || !canReadDimensions || !revisionCurrent
            }
            onChange={(event) => setAddDimensionId(event.target.value)}
          >
            <option value="">Choose dimension</option>
            {dimensions
              .filter(
                (dimension) => !Object.hasOwn(value, dimension.dimension_id),
              )
              .map((dimension) => (
                <option
                  key={dimension.dimension_id}
                  value={dimension.dimension_id}
                >
                  {dimension.name}
                </option>
              ))}
          </select>
        </label>
        <button
          type="button"
          disabled={disabled || busy || !revisionCurrent || !addDimensionId}
          onClick={() => void open(addDimensionId)}
        >
          Choose member
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      {!canReadDimensions && catalog && (
        <p role="status">
          Current metadata read access is required to choose an exact scope.
        </p>
      )}
      {!disabled &&
        revisionCurrent &&
        dialogDimensionId &&
        app &&
        catalog &&
        metadataRevision !== null && (
          <MemberSelectionDialog
            app={app}
            catalog={catalog}
            request={{
              dimensionId: dialogDimensionId,
              dimensionName:
                dimensionById.get(dialogDimensionId)?.name || dialogDimensionId,
              metadataRevision,
              cardinality: { kind: "exactly-one" },
              capability: {
                allowExplicitMembers: true,
                allowHierarchySelector: false,
                allowNamedMemberList: false,
                allowAttributeSelector: false,
                allowInlineExpression: false,
                allowExclusion: false,
                orderMatters: false,
              },
              initial: dialogInitialMember
                ? { kind: "member", memberId: dialogInitialMember }
                : null,
            }}
            members={nativeAvailable ? [] : dialogMembers}
            onCancel={() => {
              setDialogDimensionId("");
              setAddDimensionId("");
            }}
            onApply={(result) => {
              if (
                disabled ||
                !revisionCurrent ||
                result.dimensionId !== dialogDimensionId ||
                result.metadataRevision !== metadataRevision ||
                result.include.kind !== "member" ||
                result.exclude !== null
              )
                return;
              onChange({
                ...value,
                [dialogDimensionId]: result.include.memberId,
              });
              setDialogDimensionId("");
              setAddDimensionId("");
            }}
          />
        )}
    </section>
  );
}

function ExactScopeMemberName({
  app,
  catalog,
  metadataRevision,
  dimensionId,
  memberId,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  metadataRevision: number;
  dimensionId: string;
  memberId: string;
}) {
  const [name, setName] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void collectSelectionRows(
      app,
      dimensionId,
      { ...catalog.revisions, metadata: metadataRevision },
      { kind: "explicit", memberIds: [memberId] },
      1,
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.rows.length !== 1 || result.rows[0].memberId !== memberId)
          throw new Error("The selected member is unavailable.");
        setName(result.rows[0].name);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [
    app.workspaceId,
    app.applicationId,
    metadataRevision,
    dimensionId,
    memberId,
  ]);
  return (
    <span>
      {name ?? (failed ? `${memberId} · Name unavailable` : "Reading member…")}
    </span>
  );
}
