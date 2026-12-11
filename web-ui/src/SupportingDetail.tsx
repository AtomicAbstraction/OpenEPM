import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { canonicalJson, readProgram } from "./api";
import type { ApplicationCatalog, ApplicationSummary, Scope } from "./types";
import { useUnsavedWork } from "./unsaved-work";
import {
  ExactMutationOutcome,
  useExactCellMutation,
} from "./exact-cell-mutation";
import { transferAction } from "./data-transfer-action";
import { editTextareaText, textareaText } from "./metadata-text";
import { useWorkspaceInteractionBlocked } from "./workspace-interaction";
import {
  activeFactDimensions,
  collectCapabilityDimensions,
  type MetadataDimension,
} from "./metadata-data";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import "./data-workspaces.css";

type DetailItem = { description: string; decimal: string };

type ExportRow = {
  members: Record<string, string>;
  value:
    | { type: "AmountLiteral"; decimal: string }
    | { type: "TextLiteral"; text: string }
    | { type: "LineDetailLiteral"; items: DetailItem[] };
  sourceRef: string;
};

type ExportPage = {
  rows: ExportRow[];
  nextCursor?: string | null;
  snapshotRevision: number;
};

type DetailCoordinateRow = {
  seriesKey: string;
  members: Record<string, string>;
  amount: string;
  detailCount: number | null;
};

type DetailCoordinatePage = {
  rows: DetailCoordinateRow[];
  nextCursor: string | null;
  snapshotRevision: number;
};

type CubeRow = {
  members: Record<string, string>;
  kind: "numeric" | "text";
  numericChangeId?: string;
  amount?: string;
};

type CubePage = { rows: CubeRow[]; snapshotRevision: number };

export function supportingDetailProgram(
  coordinate: Record<string, string>,
  items: DetailItem[],
  changeId: string,
  detailChangeId = changeId,
) {
  return {
    languageVersion: 2,
    function: "facts.line-detail.replace",
    arguments: {
      coordinate,
      items: items.map((item) => ({
        description: item.description,
        amount: item.decimal,
      })),
      expectedCellChangeId: changeId,
      expectedDetailChangeId: detailChangeId,
    },
  };
}

function descriptionError(description: string) {
  // Match fixed-core Unicode code points, not HTML maxlength's UTF-16 units.
  const length = Array.from(description).length;
  if (length > 80)
    return `Description has ${length} characters; use 80 or fewer.`;
  if (/[\u0000\uD800-\uDFFF]/u.test(description))
    return "Remove the invalid character from this description.";
  return null;
}

export function validDetailItems(items: DetailItem[]) {
  const decimal = /^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
  return (
    items.length <= 500 &&
    items.every(
      (item) =>
        item.description.length >= 1 &&
        !descriptionError(item.description) &&
        decimal.test(item.decimal),
    )
  );
}

function sameCoordinate(
  left: Record<string, string>,
  right: Record<string, string>,
) {
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([axis, member]) => right[axis] === member)
  );
}

function DetailCoordinate({ members }: { members: Record<string, string> }) {
  return (
    <dl className="detail-coordinate">
      {Object.entries(members)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([axis, member]) => (
          <div key={axis}>
            <dt>{axis}:</dt>
            <dd>{member}</dd>
          </div>
        ))}
    </dl>
  );
}

function DetailFilters({
  app,
  catalog,
  applied,
  summaryId,
  disabled,
  onApply,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  applied: Record<string, string>;
  summaryId: string;
  disabled: boolean;
  onApply: (members: Record<string, string>, accepted: () => void) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(applied);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [dimensions, setDimensions] = useState<MetadataDimension[] | null>(
    null,
  );
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [choosing, setChoosing] = useState<MetadataDimension | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open || dimensions) return;
    const controller = new AbortController();
    setError("");
    void collectCapabilityDimensions(async (args) => {
      const page = await readProgram<
        Awaited<ReturnType<Parameters<typeof collectCapabilityDimensions>[0]>>
      >(app, "metadata.dimension.list", args, controller.signal);
      if (page.metadataRevision !== catalog.revisions.metadata)
        throw new Error(
          "Dimensions changed. Reopen Supporting detail to read the current model.",
        );
      return page;
    })
      .then((result) => {
        if (!controller.signal.aborted)
          setDimensions(activeFactDimensions(result.rows));
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read dimensions.",
          );
      });
    return () => controller.abort();
  }, [open, attempt]);
  const changed = !sameCoordinate(draft, applied);
  function apply(members: Record<string, string>) {
    if (disabled) return;
    onApply(members, () => {
      setDraft(members);
      setOpen(false);
      toggle.current?.focus();
    });
  }
  return (
    <div className="detail-filters">
      <div className="detail-filter-actions">
        <button
          ref={toggle}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          disabled={disabled}
          onClick={() => {
            setDraft(applied);
            setOpen(!open);
          }}
        >
          Filter coordinates
        </button>
        {Object.keys(applied).length > 0 && (
          <button type="button" disabled={disabled} onClick={() => apply({})}>
            Clear filters
          </button>
        )}
      </div>
      {Object.keys(applied).length > 0 && (
        <div
          className="detail-applied-filters"
          id={summaryId}
          role="region"
          aria-label="Applied coordinate filters"
        >
          {Object.entries(applied).map(([axis, member]) => (
            <span key={axis}>
              <strong>
                {dimensions?.find((d) => d.dimension_id === axis)?.name || axis}
                :
              </strong>{" "}
              {labels[JSON.stringify([axis, member])] || member}
            </span>
          ))}
        </div>
      )}
      {open && (
        <section
          id={panelId}
          className="detail-filter-panel"
          aria-label="Coordinate filters"
        >
          <p>
            Choose members to narrow the source. Leave other dimensions
            unrestricted.
          </p>
          {error ? (
            <div role="alert">
              {error}{" "}
              <button onClick={() => setAttempt((n) => n + 1)}>
                Retry dimensions
              </button>
            </div>
          ) : dimensions === null ? (
            <p role="status">Reading dimensions…</p>
          ) : (
            <div className="detail-filter-dimensions">
              {dimensions.map((d) => (
                <div key={d.dimension_id}>
                  <span>{d.name}</span>
                  <button
                    type="button"
                    aria-label={`Choose ${d.name}`}
                    disabled={disabled}
                    onClick={() => setChoosing(d)}
                  >
                    {draft[d.dimension_id]
                      ? labels[
                          JSON.stringify([
                            d.dimension_id,
                            draft[d.dimension_id],
                          ])
                        ] || draft[d.dimension_id]
                      : "All members"}
                  </button>
                  {draft[d.dimension_id] && (
                    <button
                      type="button"
                      aria-label={`Clear ${d.name} filter`}
                      disabled={disabled}
                      onClick={() =>
                        setDraft((current) => {
                          const next = { ...current };
                          delete next[d.dimension_id];
                          return next;
                        })
                      }
                    >
                      Clear
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="detail-filter-actions">
            <button
              type="button"
              disabled={
                disabled || !changed || dimensions === null || Boolean(error)
              }
              onClick={() => apply(draft)}
            >
              Apply filters
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(applied);
                setOpen(false);
                toggle.current?.focus();
              }}
            >
              Cancel
            </button>
          </div>
        </section>
      )}
      {choosing && (
        <MemberSelectionDialog
          app={app}
          catalog={catalog}
          members={[]}
          request={{
            dimensionId: choosing.dimension_id,
            dimensionName: choosing.name,
            metadataRevision: catalog.revisions.metadata,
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
            initial: draft[choosing.dimension_id]
              ? { kind: "member", memberId: draft[choosing.dimension_id] }
              : null,
            title: `Choose ${choosing.name}`,
          }}
          onCancel={() => setChoosing(null)}
          onApply={(result) => {
            if (
              result.metadataRevision !== catalog.revisions.metadata ||
              result.dimensionId !== choosing.dimension_id ||
              result.include.kind !== "member" ||
              result.exclude
            )
              return;
            const member = result.include.memberId;
            setDraft((current) => ({
              ...current,
              [choosing.dimension_id]: member,
            }));
            setLabels((current) => ({
              ...current,
              [JSON.stringify([choosing.dimension_id, member])]:
                result.displaySummary,
            }));
            setChoosing(null);
          }}
        />
      )}
    </div>
  );
}

export function SupportingDetail({
  app,
  catalog,
  headingActions,
  coordinate,
  onReturnToCell,
  onRequestTransition = (action) => action(),
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  headingActions?: ReactNode;
  coordinate?: Record<string, string>;
  onReturnToCell?: (published: boolean) => void;
  onRequestTransition?: (action: () => void) => void;
}) {
  const scope: Scope | null = app
    ? { workspaceId: app.workspaceId, applicationId: app.applicationId }
    : null;
  const Heading = headingActions || coordinate ? "h1" : "h2";
  const descriptionId = useId();
  const filterSummaryId = useId();
  const discardHeadingId = useId();
  const discardDialog = useRef<HTMLDialogElement>(null);
  const interactionBlocked = useWorkspaceInteractionBlocked();
  const directCoordinateKey = coordinate ? canonicalJson(coordinate) : "";
  const directReadAttempt = useRef("");
  const [rows, setRows] = useState<DetailCoordinateRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<ExportRow | null>(null);
  const [items, setItems] = useState<DetailItem[]>([]);
  const [detailTouched, setDetailTouched] = useState(false);
  const [changeId, setChangeId] = useState("");
  const [detailChangeId, setDetailChangeId] = useState<string | null>(null);
  const [detailAppeared, setDetailAppeared] = useState(false);

  const [listBusy, setListBusy] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const busy = listBusy || detailBusy;
  const [error, setError] = useState("");
  const [hasRead, setHasRead] = useState(false);
  const [sourceDataRevision, setSourceDataRevision] = useState<number | null>(
    null,
  );
  const [currentTotal, setCurrentTotal] = useState<string | null>(null);
  const identity = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  // Source pages belong to one snapshot. Unrelated fact writes must not erase
  // that list or discard its signed continuation. Authority/model changes do.
  const listContext = JSON.stringify([
    identity,
    catalog?.accessContext,
    catalog?.applicationAccess.role,
    catalog?.applicationAccess.workspaceAdministrator,
    catalog?.revisions.metadata,
    catalog?.revisions.policy,
    catalog?.revisions.security,
    catalog?.revisions.capability,
    catalog?.revisions.schemaEpoch,
    Object.keys(catalog?.functions || {}).sort(),
  ]);
  const [filterState, setFilterState] = useState<{
    context: string;
    members: Record<string, string>;
  } | null>(null);
  const filters =
    filterState?.context === listContext ? filterState.members : {};
  const listQuery = JSON.stringify([listContext, filters]);
  const coordinateColumns = useMemo(() => {
    const axes = [
      ...new Set(rows.flatMap((row) => Object.keys(row.members))),
    ].sort();
    // Only explicit query filters are shared context. A value that happens to
    // repeat on the first page must remain visible when more rows arrive.
    const visible = axes.filter(
      (axis) => !rows.every((row) => row.members[axis] === filters[axis]),
    );
    return visible.length ? visible : axes;
  }, [rows, listQuery]);
  // The editor still retires its read pins and preview on every revision change.
  const context = JSON.stringify([listContext, catalog?.revisions]);
  const active = useRef(context);
  active.current = context;
  const activeList = useRef(listQuery);
  activeList.current = listQuery;
  const listController = useRef<AbortController | null>(null);
  const readController = useRef<AbortController | null>(null);
  const readBasis = useRef<{ authority: string; snapshot: number } | null>(
    null,
  );
  const refreshedSave = useRef("");
  const attemptedSavedRead = useRef("");
  const draftKey = canonicalJson({
    coordinate: selected?.members,
    items: items.map((item) => ({
      description: item.description,
      amount: item.decimal,
    })),
  });
  const activeDraftKey = useRef(draftKey);
  activeDraftKey.current = draftKey;
  const readButton = useRef<HTMLButtonElement>(null);
  const workspaceHeading = useRef<HTMLHeadingElement>(null);
  const editor = useRef<HTMLFieldSetElement>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const outcomeTarget = useRef<HTMLDivElement>(null);
  const detailOrigin = useRef<HTMLElement | null>(null);
  const pendingFocus = useRef<{
    context: string;
    from: HTMLElement;
    target: () => HTMLElement | null | undefined;
  } | null>(null);

  function focusAfterUpdate(
    from: HTMLElement,
    target: () => HTMLElement | null | undefined,
  ) {
    pendingFocus.current = { context, from, target };
  }
  useLayoutEffect(() => {
    const request = pendingFocus.current;
    pendingFocus.current = null;
    if (!request || request.context !== context) return;
    const focused = document.activeElement;
    if (
      focused === request.from ||
      (focused === document.body && !request.from.isConnected)
    )
      request.target()?.focus();
  });

  const canRead = Boolean(catalog?.functions["facts.export.page"]);
  const canBrowse = Boolean(catalog?.functions["facts.line-detail.list"]);
  const canWrite = Boolean(catalog?.functions["facts.line-detail.replace"]);
  const program =
    selected && changeId && detailChangeId !== null && validDetailItems(items)
      ? supportingDetailProgram(
          selected.members,
          items,
          changeId,
          detailChangeId,
        )
      : null;
  const mutation = useExactCellMutation(
    scope,
    context,
    "supporting-detail-mutation",
    program,
    JSON.stringify([
      catalog?.applicationAccess.issuer,
      catalog?.applicationAccess.subjectId,
    ]),
  );
  const saved = mutation.pending;
  const committedSave =
    !saved?.uncertain && saved?.outcome?.committedRevision != null
      ? JSON.stringify([
          identity,
          saved.outcome.jobId,
          saved.outcome.committedRevision,
        ])
      : "";
  const savedArguments = saved?.packet.body.program.arguments as
    | {
        coordinate: Record<string, string>;
        items: { description: string; amount: string }[];
      }
    | undefined;
  const savedDraftKey = canonicalJson({
    coordinate: savedArguments?.coordinate,
    items: savedArguments?.items,
  });
  const matchingSavedDraft = Boolean(
    committedSave && draftKey === savedDraftKey,
  );
  // The fixed core may format a literal (for example +25 as 25). A clean read
  // of this coordinate at the exact committed snapshot identifies that result
  // without duplicating decimal normalization or interpreting opaque change IDs.
  const displayingCommittedRead = Boolean(
    committedSave &&
      !detailTouched &&
      selected &&
      savedArguments &&
      sameCoordinate(selected.members, savedArguments.coordinate) &&
      readBasis.current?.authority === listContext &&
      readBasis.current.snapshot === saved?.outcome?.committedRevision,
  );
  const previousSave = Boolean(
    saved &&
      !saved.uncertain &&
      !mutation.frozen &&
      draftKey !== savedDraftKey &&
      !displayingCommittedRead,
  );
  // Identify prior work only from rows available under the current authority.
  // The receipt remains available when that coordinate is outside this page.
  const previousCoordinate =
    previousSave &&
    savedArguments &&
    readBasis.current?.authority === listContext
      ? rows.find((row) =>
          sameCoordinate(row.members, savedArguments.coordinate),
        )?.members
      : undefined;
  const editorLocked = busy || mutation.busy || mutation.frozen;
  useUnsavedWork(
    `supporting-detail:${app?.workspaceId || "none"}:${app?.applicationId || "none"}`,
    "Unsaved supporting-detail replacement",
    Boolean(selected && detailTouched),
  );

  useEffect(() => {
    setRows([]);
    setCursor(null);
    setSelected(null);
    setItems([]);
    setDetailTouched(false);
    setChangeId("");
    setDetailChangeId(null);
    setDetailAppeared(false);

    setError("");
    setHasRead(false);
  }, [identity]);

  useEffect(() => {
    listController.current?.abort();
    setRows([]);
    setCursor(null);
    setHasRead(false);
    setSourceDataRevision(null);
    setListBusy(false);
    setError("");
    if (!coordinate) void readDetails();
    return () => listController.current?.abort();
  }, [listQuery, directCoordinateKey]);

  useEffect(() => {
    readController.current?.abort();
    setDetailBusy(false);
    // A current point read may already include this catalogue revision. Catch-up
    // must not erase that newer read or close the just-saved editor.
    if (
      readBasis.current?.authority === listContext &&
      catalog &&
      catalog.revisions.commit <= readBasis.current.snapshot
    ) {
      return () => readController.current?.abort();
    }
    readBasis.current = null;
    setChangeId("");
    setDetailChangeId(null);
    setDetailAppeared(false);
    setCurrentTotal(null);
    if (
      !detailTouched &&
      !(matchingSavedDraft && refreshedSave.current !== committedSave)
    ) {
      setSelected(null);
      setItems([]);
    }
    return () => readController.current?.abort();
  }, [context]);

  useEffect(() => {
    if (
      !coordinate ||
      selected ||
      detailTouched ||
      !canRead ||
      !catalog?.functions["facts.cube.scan"]
    )
      return;
    const attempt = JSON.stringify([directCoordinateKey, context]);
    if (directReadAttempt.current === attempt) return;
    directReadAttempt.current = attempt;
    // Navigation supplies only a coordinate. Values, detail presence and both
    // concurrency identities come from the existing same-snapshot point read.
    workspaceHeading.current?.focus();
    void openDetail(
      { members: coordinate },
      false,
      workspaceHeading.current ?? undefined,
    );
  }, [directCoordinateKey, context, selected, detailTouched, canRead]);

  useEffect(() => {
    if (
      !committedSave ||
      refreshedSave.current === committedSave ||
      !selected ||
      !canRead ||
      busy ||
      mutation.busy
    )
      return;
    // A later proposal keeps its own concurrency fence. Only the exact saved
    // draft can become clean and adopt a fresh authoritative point read.
    if (!matchingSavedDraft) {
      refreshedSave.current = committedSave;
      return;
    }
    const attempt = JSON.stringify([committedSave, context]);
    if (attemptedSavedRead.current === attempt) return;
    attemptedSavedRead.current = attempt;
    setDetailTouched(false);
    void openDetail(selected, false, undefined, {
      key: committedSave,
      draftKey: savedDraftKey,
    });
  }, [
    committedSave,
    context,
    busy,
    mutation.busy,
    selected,
    canRead,
    matchingSavedDraft,
    savedDraftKey,
  ]);

  async function readDetails(next?: string | null) {
    if (!scope || !canBrowse) return;
    setListBusy(true);
    setError("");
    const at = listQuery;
    const dataRevision = catalog?.revisions.data ?? null;
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    try {
      const page = await readProgram<DetailCoordinatePage>(
        scope,
        "facts.line-detail.list",
        next ? { cursor: next, limit: 50 } : { members: filters, limit: 50 },
        controller.signal,
      );
      if (controller.signal.aborted || activeList.current !== at) return;
      setRows((current) => (next ? [...current, ...page.rows] : page.rows));
      setCursor(page.nextCursor || null);
      setHasRead(true);
      if (!next) setSourceDataRevision(dataRevision);
    } catch (reason) {
      if (controller.signal.aborted || activeList.current !== at) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read supporting detail",
      );
    } finally {
      if (!controller.signal.aborted && activeList.current === at)
        setListBusy(false);
    }
  }

  async function openDetail(
    row: Pick<ExportRow, "members"> & Partial<Pick<ExportRow, "value">>,
    preserveDraft = false,
    origin?: HTMLElement,
    savedRead?: { key: string; draftKey: string },
  ) {
    if (!scope || row.value?.type === "TextLiteral") return;
    setDetailBusy(true);
    setError("");
    readBasis.current = null;

    setChangeId("");
    setDetailChangeId(null);
    setDetailAppeared(false);
    setCurrentTotal(null);
    const at = context;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    try {
      const cube = await readProgram<CubePage>(
        scope,
        "facts.cube.scan",
        {
          members: row.members,
          limit: 2,
          includeMissing: true,
        },
        controller.signal,
      );
      if (controller.signal.aborted || active.current !== at) return;
      const exact = cube.rows.find((candidate) =>
        sameCoordinate(row.members, candidate.members),
      );
      if (
        !exact ||
        exact.kind !== "numeric" ||
        !exact.numericChangeId ||
        typeof exact.amount !== "string"
      )
        throw new Error("SUPPORTING_DETAIL_CURRENT_IDENTITY_UNAVAILABLE");
      const latest = await readProgram<ExportPage>(
        scope,
        "facts.export.page",
        {
          members: row.members,
          limit: 2,
          snapshotRevision: cube.snapshotRevision,
        },
        controller.signal,
      );
      if (controller.signal.aborted || active.current !== at) return;
      const current = latest.rows.find(
        (candidate) =>
          sameCoordinate(row.members, candidate.members) &&
          candidate.value.type !== "TextLiteral",
      );
      if (!current || current.value.type === "TextLiteral")
        throw new Error("SUPPORTING_DETAIL_CURRENT_VALUE_UNAVAILABLE");
      if (latest.snapshotRevision !== cube.snapshotRevision)
        throw new Error("SUPPORTING_DETAIL_SNAPSHOT_MISMATCH");
      if (
        current.value.type === "AmountLiteral" &&
        current.value.decimal !== exact.amount
      )
        throw new Error("SUPPORTING_DETAIL_CURRENT_VALUE_MISMATCH");
      if (savedRead && activeDraftKey.current !== savedRead.draftKey) return;
      if (origin) {
        detailOrigin.current = origin;
        focusAfterUpdate(origin, () =>
          current.value.type === "AmountLiteral"
            ? editor.current?.querySelector<HTMLTextAreaElement>(
                "[data-detail-description='0']",
              )
            : editorHeading.current,
        );
      }
      setSelected(current);
      setDetailAppeared(
        preserveDraft &&
          row.value?.type === "AmountLiteral" &&
          current.value.type === "LineDetailLiteral",
      );
      if (!preserveDraft) {
        setItems(
          current.value.type === "LineDetailLiteral"
            ? current.value.items.map((item) => ({ ...item }))
            : [{ description: "", decimal: current.value.decimal }],
        );
        setDetailTouched(false);
      }
      setChangeId(exact.numericChangeId);
      // The typed export certifies absence at this same snapshot. The fixed
      // owner uses an empty identity when no current detail projection exists.
      setDetailChangeId(
        current.value.type === "LineDetailLiteral" ? exact.numericChangeId : "",
      );
      setCurrentTotal(exact.amount ?? null);
      readBasis.current = {
        authority: listContext,
        snapshot: cube.snapshotRevision,
      };
      // Discovery order and continuation stay pinned. A detail replacement
      // cannot move its coordinate or change the member-equality filters.
      // Reconcile only a visible matching row from this authoritative read.
      setRows((currentRows) =>
        currentRows.map((listed) =>
          sameCoordinate(listed.members, current.members)
            ? {
                ...listed,
                amount: exact.amount!,
                detailCount:
                  current.value.type === "LineDetailLiteral"
                    ? current.value.items.length
                    : null,
              }
            : listed,
        ),
      );
      if (savedRead) refreshedSave.current = savedRead.key;
    } catch (reason) {
      if (controller.signal.aborted || active.current !== at) return;
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to resolve supporting detail",
      );
    } finally {
      if (!controller.signal.aborted && active.current === at)
        setDetailBusy(false);
    }
  }

  function closeDetail(from: HTMLElement) {
    if (editorLocked || interactionBlocked) return;
    if (onReturnToCell) {
      if (detailTouched) discardDialog.current?.showModal();
      else onReturnToCell(Boolean(committedSave));
      return;
    }
    const close = () => {
      const origin = detailOrigin.current;
      focusAfterUpdate(from, () =>
        origin?.isConnected && origin.getAttribute("aria-disabled") !== "true"
          ? origin
          : canRead
            ? readButton.current
            : workspaceHeading.current,
      );
      detailOrigin.current = null;
      setSelected(null);
      setItems([]);
      setChangeId("");
      setDetailChangeId(null);
      setDetailAppeared(false);
      setCurrentTotal(null);
      setDetailTouched(false);
    };
    if (detailTouched) onRequestTransition(close);
    else close();
  }

  function updateItem(index: number, field: keyof DetailItem, value: string) {
    if (!canWrite || editorLocked) return;
    setDetailTouched(true);
    setItems((current) =>
      current.map((item, position) =>
        position === index
          ? {
              ...item,
              [field]:
                field === "description"
                  ? editTextareaText(item.description, value)
                  : value,
            }
          : item,
      ),
    );
  }

  async function replaceDetail(from: HTMLButtonElement) {
    if (
      !scope ||
      !selected ||
      !changeId ||
      detailChangeId === null ||
      !canWrite ||
      !validDetailItems(items) ||
      busy ||
      !mutation.review
    )
      return;
    await mutation.submit();
    if (active.current === context)
      focusAfterUpdate(from, () => outcomeTarget.current);
  }

  if (!canRead && !canWrite) return null;
  return (
    <section className="supporting-detail" aria-labelledby="detail-heading">
      <header className="detail-workspace-heading">
        <div>
          <Heading id="detail-heading" ref={workspaceHeading} tabIndex={-1}>
            Supporting detail
          </Heading>
          <p>
            Add a breakdown to a numeric value, or open its existing detail
            lines.
          </p>
        </div>
        {headingActions}
      </header>
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      {coordinate && !selected && (
        <div className="button-row">
          <button
            type="button"
            disabled={mutation.busy || mutation.frozen}
            onClick={() => onReturnToCell?.(Boolean(committedSave))}
          >
            Back to cell
          </button>
          {detailBusy ? (
            <p role="status">Reading supporting detail…</p>
          ) : (
            <button
              type="button"
              onClick={(event) =>
                void openDetail(
                  { members: coordinate },
                  false,
                  event.currentTarget,
                )
              }
            >
              Retry supporting detail
            </button>
          )}
        </div>
      )}
      {mutation.error && <p role="alert">{mutation.error}</p>}
      {scope && (
        <div
          ref={outcomeTarget}
          tabIndex={-1}
          aria-label="Supporting detail outcome"
          role="region"
          hidden={!mutation.pending}
        >
          <details
            className={`detail-save-outcome${previousSave ? " detail-save-history" : ""}`}
            open={!previousSave}
          >
            <summary hidden={!previousSave}>Previous save</summary>
            {previousCoordinate && (
              <DetailCoordinate members={previousCoordinate} />
            )}
            <ExactMutationOutcome
              mutation={mutation}
              scope={scope}
              catalog={catalog}
              refresh={
                committedSave &&
                (refreshedSave.current === committedSave || !matchingSavedDraft)
                  ? undefined
                  : selected
                    ? () => void openDetail(selected, detailTouched)
                    : () => void readDetails()
              }
            />
          </details>
        </div>
      )}
      <div className={`detail-workspace-body${selected ? " has-editor" : ""}`}>
        {!coordinate && (
          <section
            className="detail-coordinate-browser"
            aria-label="Browse detail coordinates"
          >
            <div className="detail-list-toolbar">
              <h3>Coordinates</h3>
              <button
                ref={readButton}
                {...transferAction(busy || !canBrowse, () => readDetails())}
              >
                Refresh coordinates
              </button>
            </div>
            {app &&
              catalog &&
              Boolean(catalog.functions["metadata.dimension.list"]) &&
              Boolean(catalog.functions["metadata.member.select"]) && (
                <DetailFilters
                  key={listContext}
                  app={app}
                  catalog={catalog}
                  applied={filters}
                  summaryId={filterSummaryId}
                  disabled={editorLocked}
                  onApply={(members, accepted) => {
                    const apply = () => {
                      readController.current?.abort();
                      setSelected(null);
                      setItems([]);
                      setChangeId("");
                      setDetailChangeId(null);
                      setDetailAppeared(false);
                      setCurrentTotal(null);
                      setDetailTouched(false);
                      setFilterState({ context: listContext, members });
                      accepted();
                    };
                    if (detailTouched) onRequestTransition(apply);
                    else apply();
                  }}
                />
              )}
            <div
              className="data-stage-summary"
              aria-label="Supporting detail read status"
              role="status"
            >
              <span>
                {busy
                  ? "Reading supporting detail…"
                  : mutation.phase === "preview"
                    ? "Preparing the exact replacement preview…"
                    : hasRead
                      ? `${rows.length} loaded ${rows.length === 1 ? "coordinate" : "coordinates"}`
                      : "Supporting detail has not loaded"}
              </span>
              {cursor && <span>More source rows available</span>}
              {hasRead &&
                sourceDataRevision !== null &&
                sourceDataRevision !== catalog?.revisions.data && (
                  <span>
                    Newer data is available. Refresh coordinates to update this
                    list.
                  </span>
                )}
            </div>
            <div
              className="react-grid-scroll"
              role="region"
              aria-label="Scrollable supporting detail coordinates"
              tabIndex={0}
            >
              <table
                className="react-cube-grid detail-coordinate-grid"
                style={{
                  minWidth: Math.max(560, coordinateColumns.length * 144 + 320),
                }}
                aria-label="Supporting detail coordinates"
                aria-describedby={
                  Object.keys(filters).length ? filterSummaryId : undefined
                }
                aria-busy={busy}
              >
                <thead>
                  <tr>
                    <th scope="col" className="detail-list-member">
                      {coordinateColumns[0] ?? "Coordinate"}
                    </th>
                    <th scope="col" className="detail-list-amount">
                      Stored amount
                    </th>
                    <th scope="col" className="detail-list-lines">
                      Lines
                    </th>
                    {coordinateColumns.slice(1).map((axis) => (
                      <th key={axis} scope="col" className="detail-list-member">
                        {axis}
                      </th>
                    ))}
                    <th scope="col" className="detail-list-action">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.seriesKey}
                      className={
                        selected &&
                        sameCoordinate(selected.members, row.members)
                          ? "selected-detail-row"
                          : ""
                      }
                    >
                      <th scope="row" className="detail-list-member">
                        {row.members[coordinateColumns[0]] ?? "—"}
                      </th>
                      <td className="detail-list-amount">{row.amount}</td>
                      <td className="detail-list-lines">
                        {row.detailCount ?? "—"}
                      </td>
                      {coordinateColumns.slice(1).map((axis) => (
                        <td key={axis} className="detail-list-member">
                          {row.members[axis] ?? "—"}
                        </td>
                      ))}
                      <td className="detail-list-action">
                        {row.detailCount !== null || canWrite ? (
                          <button
                            aria-pressed={Boolean(
                              selected &&
                                sameCoordinate(selected.members, row.members),
                            )}
                            {...transferAction(
                              editorLocked || !canRead,
                              (origin) =>
                                detailTouched
                                  ? onRequestTransition(() => {
                                      setDetailTouched(false);
                                      setSelected(null);
                                      setItems([]);
                                      setChangeId("");
                                      setDetailChangeId(null);
                                      setDetailAppeared(false);
                                      void openDetail(row, false, origin);
                                    })
                                  : void openDetail(row, false, origin),
                            )}
                          >
                            {row.detailCount !== null ? "Open" : "Add detail"}
                          </button>
                        ) : (
                          <span className="muted-copy">Not added</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && !busy && (
              <p className="muted-copy">
                {hasRead
                  ? cursor
                    ? "No numeric values or supporting detail in these source rows. Read the next source rows to continue."
                    : "No numeric values or supporting detail were found in the selected source."
                  : "No coordinates loaded yet."}
              </p>
            )}
            {cursor && (
              <button {...transferAction(busy, () => readDetails(cursor))}>
                Next source rows
              </button>
            )}
          </section>
        )}
        {selected && (
          <fieldset
            ref={editor}
            className="detail-editor"
            aria-label="Supporting detail editor"
            aria-busy={busy || mutation.busy}
            onKeyDown={(event) => {
              if (
                event.key !== "Escape" ||
                editorLocked ||
                event.defaultPrevented ||
                event.nativeEvent.isComposing
              )
                return;
              if (!(event.target instanceof HTMLElement)) return;
              event.preventDefault();
              event.stopPropagation();
              closeDetail(event.target);
            }}
          >
            <div className="detail-editor-heading">
              <div>
                <h3 ref={editorHeading} tabIndex={-1}>
                  {selected.value.type === "AmountLiteral"
                    ? "Create detail"
                    : "Detail lines"}
                </h3>
                <p>
                  {items.length}{" "}
                  {items.length === 1 ? "detail line" : "detail lines"}
                </p>
              </div>
              <button {...transferAction(editorLocked, closeDetail)}>
                {onReturnToCell ? "Back to cell" : "Back to coordinates"}
              </button>
            </div>
            <DetailCoordinate members={selected.members} />
            <div className="detail-totals">
              <p>
                {currentTotal === null
                  ? "Reload the current value before previewing this edit."
                  : `Stored total: ${currentTotal}`}
              </p>
              {mutation.review?.detail && (
                <p role="status">
                  Proposed total: {mutation.review.detail.total.decimal} ·{" "}
                  {mutation.review.detail.itemCount} items · complete set
                  replacement
                </p>
              )}
            </div>
            {changeId && selected.value.type === "LineDetailLiteral" && (
              <details className="detail-comparison" open={detailAppeared}>
                <summary>Compare stored lines</summary>
                {detailAppeared && (
                  <p role="status">
                    A breakdown was added while you were editing. Your draft is
                    kept below. Compare the stored lines before saving.
                  </p>
                )}
                <ul>
                  {selected.value.items.map((item, index) => (
                    <li key={index}>
                      <span>{item.description}</span>
                      <strong>{item.decimal}</strong>
                    </li>
                  ))}
                </ul>
                <p>
                  Rereading keeps your edits. Update the proposed lines below to
                  include any changes you want to keep.
                </p>
              </details>
            )}
            {!validDetailItems(items) && (
              <p role="status">
                Add a description (up to 80 characters) and a decimal amount for
                each line.
              </p>
            )}
            <div className="detail-lines">
              {items.map((item, index) => {
                const problem = descriptionError(item.description);
                const problemId = `${descriptionId}-${index}-error`;
                return (
                  <div className="detail-item" key={index}>
                    <div className="detail-description-field">
                      <label htmlFor={`${descriptionId}-${index}`}>
                        Description
                      </label>
                      <textarea
                        id={`${descriptionId}-${index}`}
                        aria-invalid={problem ? true : undefined}
                        aria-describedby={problem ? problemId : undefined}
                        rows={Math.min(
                          4,
                          Math.max(
                            2,
                            textareaText(item.description).split("\n").length,
                          ),
                        )}
                        data-detail-description={index}
                        readOnly={!canWrite || editorLocked}
                        value={textareaText(item.description)}
                        onChange={(event) =>
                          updateItem(index, "description", event.target.value)
                        }
                      />
                      {problem && (
                        <p
                          id={problemId}
                          className="inline-error"
                          role="status"
                        >
                          {problem}
                        </p>
                      )}
                    </div>
                    <label>
                      Amount
                      <input
                        inputMode="decimal"
                        readOnly={!canWrite || editorLocked}
                        value={item.decimal}
                        onChange={(event) =>
                          updateItem(index, "decimal", event.target.value)
                        }
                      />
                    </label>
                    <button
                      aria-label={`Remove line ${index + 1}`}
                      data-detail-remove={index}
                      {...transferAction(
                        editorLocked || !canWrite,
                        (origin) => {
                          const next = Math.min(index, items.length - 2);
                          focusAfterUpdate(
                            origin,
                            () =>
                              editor.current?.querySelector<HTMLButtonElement>(
                                `[data-detail-remove="${next}"]`,
                              ) || addButton.current,
                          );
                          setDetailTouched(true);
                          setItems((current) =>
                            current.filter((_, position) => position !== index),
                          );
                        },
                      )}
                    >
                      Remove
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="detail-line-actions">
              <button
                ref={addButton}
                {...transferAction(
                  editorLocked || !canWrite || items.length >= 500,
                  (origin) => {
                    focusAfterUpdate(origin, () =>
                      editor.current?.querySelector<HTMLTextAreaElement>(
                        `[data-detail-description="${items.length}"]`,
                      ),
                    );
                    setDetailTouched(true);
                    setItems((current) => [
                      ...current,
                      { description: "", decimal: "0" },
                    ]);
                  },
                )}
              >
                Add line
              </button>
              <button
                {...transferAction(editorLocked, () =>
                  openDetail(selected, true),
                )}
              >
                {selected.value.type === "AmountLiteral"
                  ? "Reload current value"
                  : "Reload stored lines"}
              </button>
            </div>
            <p className="detail-save-help">
              Saving replaces all lines and their total together. An empty set
              keeps a present zero.
            </p>
            <div className="detail-save-actions">
              <button
                {...transferAction(
                  editorLocked || !canWrite || !program,
                  () => {
                    void mutation.preview();
                  },
                )}
              >
                Preview total
              </button>
              <button
                className="detail-save-primary"
                {...transferAction(
                  editorLocked ||
                    !canWrite ||
                    !validDetailItems(items) ||
                    !mutation.review,
                  replaceDetail,
                )}
              >
                Save detail
              </button>
            </div>
          </fieldset>
        )}
      </div>
      {onReturnToCell && (
        <dialog
          ref={discardDialog}
          inert={interactionBlocked || undefined}
          className="unsaved-work-dialog detail-discard-dialog"
          aria-labelledby={discardHeadingId}
        >
          <h2 id={discardHeadingId}>Discard supporting-detail edits?</h2>
          <p>
            Your unsaved detail lines will be discarded. Your grid edits will
            remain.
          </p>
          <div className="button-row">
            <button
              type="button"
              autoFocus
              onClick={() => discardDialog.current?.close()}
            >
              Keep editing
            </button>
            <button
              type="button"
              onClick={() => {
                discardDialog.current?.close();
                onReturnToCell(Boolean(committedSave));
              }}
            >
              Discard detail edits
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
