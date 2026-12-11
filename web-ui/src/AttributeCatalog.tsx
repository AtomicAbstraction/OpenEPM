import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ApiError, readProgram } from "./api";
import {
  AttributeSaveRecovery,
  useAttributeRecovery,
  type AttributeAttempt,
} from "./attribute-recovery";
import { AttributeValueEditor } from "./AttributeValueEditor";
import { AttributeConstraintsEditor } from "./AttributeConstraintsEditor";
import { EditorActions, revealEditorFocus } from "./EditorActions";
import { editTextareaText, textareaText } from "./metadata-text";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { collectCapabilityAttributeDefinitions } from "./metadata-data";
import { metadataViewOwner } from "./metadata-view-memory";
import { useViewMemory } from "./view-memory";
import "./metadata-catalogues.css";

type AttributeScope = "Dimension" | "Member" | "Relationship";
type AttributeStatus = "Active" | "Inactive";
type AttributeValueType = "Text" | "Decimal" | "Boolean" | "MemberReference";

export type AttributeDefinition = {
  attribute_id: string;
  default_name: string;
  display_name: string;
  short_description: string;
  semantic_description: string;
  value_type: AttributeValueType;
  validation_constraints: Record<string, unknown>;
  status: AttributeStatus;
  state_token: string;
};

type AttributeDraft = {
  displayName: string;
  shortDescription: string;
  semanticDescription: string;
  valueType: AttributeValueType;
  constraintsText: string;
};

type Usage = {
  attributeId: string;
  valueCount: number;
  sampleObjectIds: string[];
  sampleTruncated: boolean;
};

type AttributeAction =
  | { kind: "create" }
  | { kind: "update"; attributeId: string }
  | { kind: "status"; attributeId: string; status: AttributeStatus };

type AttributeEdit = {
  baseline: AttributeDefinition;
  metadataRevision: number;
  changes: Partial<AttributeDraft>;
};
type DefinitionProposal = {
  attributeId: string;
  defaultName: string;
  createDraft: AttributeDraft;
  createRevision: number | null;
  drafts: Record<string, AttributeEdit>;
  selectedAttributeId: string;
};
type DefinitionAttempt = AttributeAttempt & {
  action: AttributeAction;
  proposal: DefinitionProposal;
};
const draftFields = [
  "displayName",
  "shortDescription",
  "semanticDescription",
  "valueType",
  "constraintsText",
] as const;
const fieldLabels: Record<keyof AttributeDraft, string> = {
  displayName: "Display name",
  shortDescription: "Short description",
  semanticDescription: "Semantic description",
  valueType: "Type",
  constraintsText: "Constraints",
};
function changedFields(draft: AttributeDraft, baseline: AttributeDefinition) {
  const before = draftFrom(baseline);
  return Object.fromEntries(
    draftFields
      .filter((field) => draft[field] !== before[field])
      .map((field) => [field, draft[field]]),
  ) as Partial<AttributeDraft>;
}

const VALUE_TYPES: AttributeValueType[] = [
  "Text",
  "Decimal",
  "Boolean",
  "MemberReference",
];

const valueTypeLabels: Record<AttributeValueType, string> = {
  Text: "Text",
  Decimal: "Decimal",
  Boolean: "Boolean",
  MemberReference: "Member reference",
};

const emptyDraft = (): AttributeDraft => ({
  displayName: "",
  shortDescription: "",
  semanticDescription: "",
  valueType: "Text",
  constraintsText: "{}",
});

export function validAttributeId(value: string) {
  return /^[A-Za-z][A-Za-z0-9._-]{0,199}$/.test(value);
}

export function parseAttributeConstraints(value: string) {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object")
    throw new Error("Validation constraints must be a JSON object.");
  return parsed as Record<string, unknown>;
}

export function attributeListArguments(
  scope: AttributeScope,
  dimensionId: string,
  query: string,
  status: "All" | AttributeStatus,
) {
  return {
    scope,
    ...(scope === "Dimension" ? {} : { dimensionId }),
    ...(query.trim() ? { query: query.trim() } : {}),
    ...(status === "All" ? {} : { status }),
    limit: 100,
  };
}

export function attributeMutationBody(
  app: ApplicationSummary,
  functionName: string,
  args: Record<string, unknown>,
  idempotencyKey: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    idempotencyKey,
    program: { languageVersion: 2, function: functionName, arguments: args },
  };
}

function draftFrom(row: AttributeDefinition): AttributeDraft {
  return {
    displayName: row.display_name,
    shortDescription: row.short_description,
    semanticDescription: row.semantic_description,
    valueType: row.value_type,
    constraintsText: JSON.stringify(row.validation_constraints),
  };
}

function validDraft(draft: AttributeDraft) {
  try {
    parseAttributeConstraints(draft.constraintsText);
  } catch {
    return false;
  }
  return (
    draft.displayName.length >= 1 &&
    draft.displayName.length <= 200 &&
    draft.displayName === draft.displayName.trim() &&
    draft.shortDescription.length <= 500 &&
    draft.semanticDescription.length <= 10000
  );
}

function AttributeDefinitionComparison({
  row,
  draft,
  edit,
  stale,
}: {
  row: AttributeDefinition;
  draft: AttributeDraft;
  edit: AttributeEdit;
  stale: boolean;
}) {
  const [open, setOpen] = useState(stale);
  useEffect(() => {
    if (stale) setOpen(true);
  }, [stale]);
  const count = Object.keys(edit.changes).length;
  return (
    <section
      className="attribute-definition-review"
      aria-label={`Proposed changes to ${row.attribute_id}`}
    >
      <details
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          Compare {count} changed field{count === 1 ? "" : "s"}
        </summary>
        <div className="react-grid-scroll">
          <table className="react-cube-grid attribute-definition-comparison">
            <thead>
              <tr>
                <th>Field</th>
                <th>Current</th>
                <th>Proposed</th>
              </tr>
            </thead>
            <tbody>
              {draftFields
                .filter((field) => field in edit.changes)
                .map((field) => (
                  <tr key={field}>
                    <th scope="row">{fieldLabels[field]}</th>
                    <td>
                      <div
                        className="attribute-definition-value"
                        aria-label={`Current ${fieldLabels[field]}`}
                        tabIndex={
                          draftFrom(row)[field].length > 160 ? 0 : undefined
                        }
                      >
                        {draftFrom(row)[field] || "Empty text"}
                      </div>
                    </td>
                    <td>
                      <div
                        className="attribute-definition-value"
                        aria-label={`Proposed ${fieldLabels[field]}`}
                        tabIndex={draft[field].length > 160 ? 0 : undefined}
                      >
                        {draft[field] || "Empty text"}
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

type AttributeCatalogProps = {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  dimensions: { dimension_id: string; name: string; status: string }[];
  dimensionId: string;
  metadataRevision: number | null;
  onChanged: () => Promise<void>;
  contextLocked?: boolean;
  initialScope?: AttributeScope;
  onRequestTransition?: (action: () => void, preserveDrafts?: boolean) => void;
};

export function AttributeCatalog(props: AttributeCatalogProps) {
  const { app, catalog } = props;
  const access = catalog?.applicationAccess;
  const revisions = catalog?.revisions;
  const key = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.accessContext,
    access?.issuer,
    access?.subjectId,
    access?.role,
    access?.workspaceAdministrator,
    revisions?.security,
    revisions?.policy,
    revisions?.schemaEpoch,
    revisions?.capability,
    Boolean(catalog?.functions["metadata.attribute-definition.list"]),
  ]);
  return <AttributeCatalogWorkspace key={key} {...props} />;
}

function invalidatesAttributeDefinitionRead(reason: unknown) {
  return (
    reason instanceof ApiError &&
    (reason.kind === "authorization" ||
      reason.kind === "authentication" ||
      [
        "APPLICATION_UNAVAILABLE",
        "WORKSPACE_UNAVAILABLE",
        "ATTRIBUTE_DEFINITION_UNAVAILABLE",
        "METADATA_ATTRIBUTE_READ_AUTHORIZATION_STALE",
        "METADATA_CHANGED_DURING_READ",
        "METADATA_DIRECTORY_CURSOR_REQUIRED",
        "METADATA_DIRECTORY_CURSOR_STALE",
        "STALE_METADATA_REVISION",
      ].includes(reason.code))
  );
}

function AttributeCatalogWorkspace({
  app,
  catalog,
  dimensions,
  dimensionId,
  metadataRevision,
  onChanged,
  contextLocked = false,
  initialScope = "Dimension",
  onRequestTransition = (action) => action(),
}: AttributeCatalogProps) {
  const [scope, setScope] = useState<AttributeScope>(initialScope);
  const [contextDimension, setContextDimension] = useState(dimensionId);
  const effectiveDimension =
    scope === "Dimension" ? "" : contextLocked ? dimensionId : contextDimension;
  const [view, setView] = useViewMemory<{
    queryDraft: string;
    query: string;
    status: "All" | AttributeStatus;
    selectedAttributeId: string;
    detailOpen: boolean;
    createOpen: boolean;
  }>(
    metadataViewOwner(app, catalog, effectiveDimension),
    `attribute-catalogue:${scope}`,
    {
      queryDraft: "",
      query: "",
      status: "All",
      selectedAttributeId: "",
      detailOpen: false,
      createOpen: false,
    },
  );
  const {
    queryDraft,
    query,
    status,
    selectedAttributeId,
    detailOpen,
    createOpen = false,
  } = view;
  const setQueryDraft = (queryDraft: string) =>
    setView((current) => ({ ...current, queryDraft }));
  const setQuery = (query: string) =>
    setView((current) => ({ ...current, query }));
  const setStatus = (status: "All" | AttributeStatus) =>
    setView((current) => ({ ...current, status }));
  const setSelectedAttributeId = (selectedAttributeId: string) =>
    setView((current) => ({ ...current, selectedAttributeId }));
  const setDetailOpen = (detailOpen: boolean) =>
    setView((current) => ({ ...current, detailOpen }));
  const setCreateOpen = (createOpen: boolean) =>
    setView((current) => ({ ...current, createOpen }));
  const [workView, setWorkView] = useState<"definitions" | "values">(
    "definitions",
  );
  const showValues = scope === "Dimension" && workView === "values";
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const createHeading = useRef<HTMLHeadingElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const catalogueRegion = useRef<HTMLDivElement>(null);
  const catalogueOrigin = useRef<HTMLButtonElement | null>(null);
  const focusDestination = useRef<
    "detail" | "list" | "create" | "create-trigger" | null
  >(null);
  useLayoutEffect(() => {
    const destination = focusDestination.current;
    focusDestination.current = null;
    if (destination === "create") {
      createHeading.current?.focus({ preventScroll: true });
      createHeading.current?.scrollIntoView?.({ block: "nearest" });
    } else if (destination === "create-trigger") {
      createTrigger.current?.focus({ preventScroll: true });
      createTrigger.current?.scrollIntoView?.({ block: "nearest" });
    } else if (destination === "detail") {
      detailHeading.current?.focus({ preventScroll: true });
      detailHeading.current?.scrollIntoView?.({ block: "start" });
    } else if (destination === "list") {
      const target =
        catalogueOrigin.current?.isConnected &&
        !catalogueOrigin.current.disabled
          ? catalogueOrigin.current
          : catalogueRegion.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [selectedAttributeId, detailOpen, createOpen]);
  const [rows, setRows] = useState<AttributeDefinition[]>([]);
  const [drafts, setDrafts] = useState<Record<string, AttributeEdit>>({});
  // Keep the confirmed input visible during the current-state read. This is
  // presentation only: it neither replaces catalogue rows nor remains dirty.
  const [confirmedEdit, setConfirmedEdit] = useState<{
    attributeId: string;
    draft: AttributeDraft;
    metadataRevision: number;
  } | null>(null);
  const [readRevision, setReadRevision] = useState<number | null>(null);
  const [attributeId, setAttributeId] = useState("");
  const [defaultName, setDefaultName] = useState("");
  const [createDraft, setCreateDraft] = useState(emptyDraft);
  const [createRevision, setCreateRevision] = useState<number | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [reading, setReading] = useState(false);
  const [recheckRequired, setRecheckRequired] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const currentRead = useRef<AbortController | null>(null);

  const canRead = Boolean(
    catalog?.functions["metadata.attribute-definition.list"],
  );
  const canCreate = Boolean(
    catalog?.functions["metadata.attribute-definition.create"],
  );
  const canUpdate = Boolean(
    catalog?.functions["metadata.attribute-definition.update"],
  );
  const canSetStatus = Boolean(
    catalog?.functions["metadata.attribute-definition.status.set"],
  );
  const canReadUsage = Boolean(
    catalog?.functions["metadata.attribute-definition.usage.read"],
  );
  const visit = useMemo(
    () => ({ active: false }),
    [scope, effectiveDimension, query, status, canRead],
  );
  const definitionReadOwner = useMemo(
    () => ({ visit, metadataRevision }),
    [visit, metadataRevision],
  );
  const currentDefinitionReadOwner = useRef(definitionReadOwner);
  currentDefinitionReadOwner.current = definitionReadOwner;
  const startedDefinitionReadOwner = useRef<typeof definitionReadOwner | null>(
    null,
  );
  const rowById = useMemo(
    () => new Map(rows.map((row) => [row.attribute_id, row])),
    [rows],
  );
  const createChanged =
    Boolean(attributeId || defaultName) ||
    JSON.stringify(createDraft) !== JSON.stringify(emptyDraft());
  const session = useMemo(
    () => ({ active: false }),
    [scope, effectiveDimension],
  );
  const [refreshAfterCommit, setRefreshAfterCommit] = useState<{
    session: typeof session;
    minimumRevision: number;
  } | null>(null);
  const refreshCurrent = useRef(readDefinitions);
  refreshCurrent.current = readDefinitions;
  const proposal: DefinitionProposal = {
    attributeId,
    defaultName,
    createDraft,
    createRevision,
    drafts,
    selectedAttributeId,
  };
  function restoreProposal(saved: DefinitionProposal) {
    setAttributeId(saved.attributeId);
    setDefaultName(saved.defaultName);
    setCreateDraft(saved.createDraft);
    setCreateRevision(saved.createRevision);
    setDrafts(saved.drafts);
    setSelectedAttributeId(saved.selectedAttributeId);
  }
  const recovery = useAttributeRecovery<DefinitionAttempt>(
    app,
    catalog,
    JSON.stringify([scope, effectiveDimension]),
    `attribute-definition-save:${scope}:${effectiveDimension}`,
    ({ action, proposal, metadataRevision }) => {
      if (!session.active) return;
      currentRead.current?.abort();
      if (action.kind === "create") {
        setAttributeId("");
        setDefaultName("");
        setCreateDraft(emptyDraft());
        setCreateRevision(null);
      } else if (action.kind === "update") {
        const edit = proposal.drafts[action.attributeId];
        setConfirmedEdit({
          attributeId: action.attributeId,
          draft: { ...draftFrom(edit.baseline), ...edit.changes },
          metadataRevision: metadataRevision + 1,
        });
        setDrafts((current) => {
          const next = { ...current };
          delete next[action.attributeId];
          return next;
        });
      }
      setResult("The attribute change was applied.");
      setRefreshAfterCommit({ session, minimumRevision: metadataRevision + 1 });
    },
  );
  const mutating = recovery.busy || recovery.pending;
  const busy =
    reading ||
    mutating ||
    confirmedEdit !== null ||
    refreshAfterCommit?.session === session;
  const existingChanged = Object.keys(drafts).length > 0;
  const draftMemory = usePreservedDraft(
    app?.workspaceId || "",
    app?.applicationId || "",
    `attribute-definition-drafts:${scope}:${effectiveDimension}`,
    "Unsaved attribute definitions",
    createChanged || existingChanged,
    proposal,
    restoreProposal,
  );
  useEffect(() => {
    if (recovery.review) restoreProposal(recovery.review.proposal);
  }, [recovery.review]);

  // The draft owner publishes cleared/remaining proposals in its layout
  // effect. Start parent publication only after that committed editor state.
  useEffect(() => {
    const pending = refreshAfterCommit;
    if (!pending) return;
    if (pending.session !== session || !session.active) {
      setRefreshAfterCommit((current) =>
        current === pending ? null : current,
      );
      return;
    }
    void (async () => {
      try {
        await onChanged();
      } catch {
        if (session.active)
          setError(
            "The save was confirmed. Read current definitions to refresh the catalogue.",
          );
      }
      if (session.active)
        await refreshCurrent.current(undefined, pending.minimumRevision);
      if (session.active)
        setRefreshAfterCommit((current) =>
          current === pending ? null : current,
        );
    })();
  }, [refreshAfterCommit, session]);

  function updateDraft(row: AttributeDefinition, next: AttributeDraft) {
    if (mutating || readRevision === null) return;
    setDrafts((current) => {
      const edit = current[row.attribute_id];
      const baseline = edit?.baseline || row;
      const changes = changedFields(next, baseline);
      const result = { ...current };
      if (Object.keys(changes).length)
        result[row.attribute_id] = {
          baseline,
          metadataRevision: edit?.metadataRevision ?? readRevision,
          changes,
        };
      else delete result[row.attribute_id];
      return result;
    });
    invalidate();
  }

  useEffect(() => {
    setContextDimension((current) =>
      dimensions.some((item) => item.dimension_id === current)
        ? current
        : dimensionId || dimensions[0]?.dimension_id || "",
    );
  }, [dimensionId, dimensions]);

  function beginRead() {
    currentRead.current?.abort();
    const read = new AbortController();
    currentRead.current = read;
    setReading(true);
    setError("");
    setUsage(null);
    return read;
  }

  function finishRead(read: AbortController) {
    if (currentRead.current !== read) return;
    currentRead.current = null;
    setReading(false);
  }

  function clearDefinitionProjection() {
    focusDestination.current = null;
    catalogueOrigin.current = null;
    setRows([]);
    setReadRevision(null);
    setUsage(null);
  }

  async function readDefinitions(
    review?: string | true,
    minimumRevision = confirmedEdit?.metadataRevision ?? 0,
  ) {
    if (
      !visit.active ||
      currentDefinitionReadOwner.current !== definitionReadOwner ||
      !app ||
      !canRead ||
      (scope !== "Dimension" && !effectiveDimension)
    )
      return;
    const read = beginRead();
    startedDefinitionReadOwner.current = definitionReadOwner;
    try {
      const collected =
        await collectCapabilityAttributeDefinitions<AttributeDefinition>(
          (continuation) =>
            readProgram(
              {
                workspaceId: app.workspaceId,
                applicationId: app.applicationId,
              },
              "metadata.attribute-definition.list",
              {
                ...attributeListArguments(
                  scope,
                  effectiveDimension,
                  query,
                  status,
                ),
                ...continuation,
              },
              read.signal,
            ),
        );
      if (
        read.signal.aborted ||
        currentDefinitionReadOwner.current !== definitionReadOwner
      )
        return;
      const found = collected.rows;
      const revision = collected.finalPage.metadataRevision;
      if (revision < Math.max(minimumRevision, metadataRevision ?? 0))
        throw new Error(
          "The definitions are behind the current model. Read definitions again.",
        );
      setRows(found);
      setConfirmedEdit((current) =>
        current && revision < current.metadataRevision ? current : null,
      );
      // Keep navigation through a post-save remount, but render definitions
      // only from this verified read. A vanished/filtered selection returns
      // to the list; view memory never carries records or unsaved values.
      setView((current) =>
        current.selectedAttributeId &&
        !found.some((row) => row.attribute_id === current.selectedAttributeId)
          ? { ...current, selectedAttributeId: "", detailOpen: false }
          : current,
      );
      if (review === true) setCreateRevision(revision);
      else if (typeof review === "string") {
        const current = found.find((row) => row.attribute_id === review);
        if (!current)
          setError(
            "This definition is not in the current results. Your proposed changes are retained.",
          );
        else
          setDrafts((previous) => {
            const edit = previous[review];
            if (!edit) return previous;
            const changes = changedFields(
              { ...draftFrom(current), ...edit.changes },
              current,
            );
            const next = { ...previous };
            if (Object.keys(changes).length)
              next[review] = {
                baseline: current,
                metadataRevision: revision,
                changes,
              };
            else delete next[review];
            return next;
          });
      }
      if (review)
        setResult(
          "Current definitions are loaded. Review your proposed fields before saving.",
        );
      setReadRevision(revision);
      setRecheckRequired(false);
    } catch (reason) {
      if (
        read.signal.aborted ||
        currentDefinitionReadOwner.current !== definitionReadOwner
      )
        return;
      clearDefinitionProjection();
      setRecheckRequired(true);
      setError(
        reason instanceof Error ? reason.message : "Unable to read attributes",
      );
    } finally {
      finishRead(read);
    }
  }

  useLayoutEffect(() => {
    session.active = true;
    setDrafts({});
    setConfirmedEdit(null);
    setAttributeId("");
    setDefaultName("");
    setCreateDraft(emptyDraft());
    setCreateRevision(null);
    setError("");
    setResult("");
    return () => {
      session.active = false;
    };
  }, [session]);

  useLayoutEffect(() => {
    visit.active = true;
    clearDefinitionProjection();
    setReading(false);
    setRecheckRequired(false);
    setError("");
    void readDefinitions();
    return () => {
      visit.active = false;
      currentRead.current?.abort();
      currentRead.current = null;
    };
  }, [visit]);

  useLayoutEffect(() => {
    if (
      visit.active &&
      startedDefinitionReadOwner.current !== definitionReadOwner
    )
      void readDefinitions();
  }, [definitionReadOwner]);

  function invalidate() {
    setResult("");
    setError("");
  }
  function invalidateCreate() {
    setCreateRevision((current) => current ?? readRevision);
    invalidate();
  }

  function contextArguments() {
    return scope === "Dimension"
      ? { scope }
      : { scope, dimensionId: effectiveDimension };
  }

  async function mutate(
    action: AttributeAction,
    functionName: string,
    args: Record<string, unknown>,
  ) {
    if (
      !visit.active ||
      !app ||
      readRevision === null ||
      busy ||
      (action.kind === "create" && !canCreate) ||
      (action.kind === "update" && !canUpdate) ||
      (action.kind === "status" && !canSetStatus)
    )
      return;
    if (!draftMemory.ready || recovery.pending) return;
    const edit = action.kind === "update" ? drafts[action.attributeId] : null;
    const current =
      action.kind !== "create" ? rowById.get(action.attributeId) : null;
    if (
      action.kind === "update" &&
      (!edit ||
        !current ||
        edit.metadataRevision !== readRevision ||
        edit.baseline.state_token !== current.state_token)
    )
      return;
    if (action.kind === "create" && createRevision !== readRevision) return;
    setError("");
    setResult("");
    await recovery.submit(
      attributeMutationBody(
        app,
        functionName,
        args,
        `attribute-definition-${crypto.randomUUID()}`,
      ),
      {
        action,
        proposal,
        metadataRevision: readRevision,
        commitRevision: catalog?.revisions.commit ?? readRevision,
      },
    );
  }

  async function readUsage(row: AttributeDefinition) {
    if (!visit.active || !app || !canReadUsage) return;
    const read = beginRead();
    try {
      const value = await readProgram<{
        valueCount: number;
        sampleObjectIds: string[];
        sampleTruncated: boolean;
      }>(
        { workspaceId: app.workspaceId, applicationId: app.applicationId },
        "metadata.attribute-definition.usage.read",
        { ...contextArguments(), attributeId: row.attribute_id },
        read.signal,
      );
      if (
        read.signal.aborted ||
        currentDefinitionReadOwner.current !== definitionReadOwner
      )
        return;
      setUsage({ attributeId: row.attribute_id, ...value });
    } catch (reason) {
      if (
        read.signal.aborted ||
        currentDefinitionReadOwner.current !== definitionReadOwner
      )
        return;
      if (invalidatesAttributeDefinitionRead(reason)) {
        clearDefinitionProjection();
        setRecheckRequired(true);
      }
      setError(
        reason instanceof Error ? reason.message : "Unable to read usage",
      );
    } finally {
      finishRead(read);
    }
  }

  if (!canRead) return null;

  const createValid =
    canCreate &&
    readRevision !== null &&
    validAttributeId(attributeId) &&
    !rowById.has(attributeId) &&
    defaultName.length > 0 &&
    defaultName.length <= 200 &&
    defaultName === defaultName.trim() &&
    validDraft(createDraft) &&
    createRevision === readRevision;

  return (
    <section
      className="metadata-subsection metadata-catalogue attribute-catalogue"
      aria-labelledby="attribute-catalog-heading"
      data-create-open={createOpen}
    >
      <div className="metadata-sheet-heading">
        <div>
          <h2 id="attribute-catalog-heading">
            {showValues ? "Attribute values" : "Attribute definitions"}
          </h2>
        </div>
        <span className="attribute-catalogue-count">
          {readRevision !== null && (
            <span className="attribute-result-count">
              {rows.length} {rows.length === 1 ? "attribute" : "attributes"}
            </span>
          )}
          {existingChanged && (
            <span role="status" aria-label="Attribute draft status">
              {Object.keys(drafts).length} unsaved
            </span>
          )}
        </span>
      </div>
      <div className="metadata-workbook-toolbar attribute-catalog-toolbar">
        <label>
          Scope
          <select
            aria-label="Attribute scope"
            value={scope}
            onChange={(event) => {
              const value = event.target.value as AttributeScope;
              onRequestTransition(() => setScope(value), true);
            }}
          >
            <option>Dimension</option>
            <option>Member</option>
            <option>Relationship</option>
          </select>
        </label>
        {scope !== "Dimension" && !contextLocked && (
          <label>
            Dimension
            <select
              aria-label="Attribute dimension"
              value={contextDimension}
              onChange={(event) => {
                const value = event.target.value;
                onRequestTransition(() => setContextDimension(value), true);
              }}
            >
              {dimensions.map((item) => (
                <option key={item.dimension_id} value={item.dimension_id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="attribute-catalog-filter">
          Status
          <select
            aria-label="Attribute status filter"
            value={status}
            onChange={(event) => {
              const value = event.target.value as typeof status;
              onRequestTransition(() => setStatus(value), true);
            }}
          >
            <option>All</option>
            <option>Active</option>
            <option>Inactive</option>
          </select>
        </label>
        <form
          className="attribute-search attribute-catalog-filter"
          onSubmit={(event) => {
            event.preventDefault();
            const value = queryDraft.trim();
            onRequestTransition(() => setQuery(value), true);
          }}
        >
          <label>
            Search
            <input
              aria-label="Search attributes"
              value={queryDraft}
              maxLength={200}
              onChange={(event) => setQueryDraft(event.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>
            Search
          </button>
        </form>
        {canCreate && !showValues && (
          <button
            ref={createTrigger}
            type="button"
            className={
              createOpen
                ? "attribute-create-action"
                : "primary attribute-create-action"
            }
            aria-expanded={createOpen}
            aria-controls="new-attribute-pane"
            disabled={!draftMemory.ready}
            onClick={() => {
              focusDestination.current = createOpen
                ? "create-trigger"
                : "create";
              setCreateOpen(!createOpen);
            }}
          >
            New attribute
          </button>
        )}
      </div>
      {scope === "Dimension" && (
        <div
          className="attribute-work-views"
          role="group"
          aria-label="Attribute work"
        >
          <button
            type="button"
            aria-pressed={!showValues}
            onClick={() => setWorkView("definitions")}
          >
            Definitions
          </button>
          <button
            type="button"
            aria-pressed={showValues}
            onClick={() => setWorkView("values")}
          >
            Dimension values
          </button>
        </div>
      )}
      {error && (
        <div className="inline-error" role="alert">
          {error}
          {recheckRequired && (
            <button
              type="button"
              disabled={reading || mutating}
              onClick={() => void readDefinitions()}
            >
              Recheck attribute definitions
            </button>
          )}
        </div>
      )}
      <AttributeSaveRecovery
        recovery={recovery}
        onClose={() => {
          if (recovery.closeRecovery()) void readDefinitions();
        }}
      />
      {result && (
        <p role="status">
          {confirmedEdit && !recheckRequired
            ? "Saved. Loading the current definition…"
            : result}
        </p>
      )}
      {usage && (
        <aside className="attribute-usage" aria-label="Attribute usage">
          <strong>{usage.attributeId}</strong> is populated on{" "}
          {usage.valueCount} object{usage.valueCount === 1 ? "" : "s"} visible
          under current access.
          {usage.sampleObjectIds.length > 0 && (
            <span>
              {" "}
              Sample: {usage.sampleObjectIds.join(", ")}
              {usage.sampleTruncated ? "…" : ""}
            </span>
          )}
          <button onClick={() => setUsage(null)}>Close</button>
        </aside>
      )}

      <div
        className="catalog-list-detail"
        data-detail-open={detailOpen || createOpen}
        hidden={showValues}
      >
        <div
          ref={catalogueRegion}
          className="react-grid-scroll metadata-sheet"
          role="region"
          tabIndex={0}
          aria-label="Attribute catalogue"
        >
          <table className="react-cube-grid">
            <thead>
              <tr>
                <th>Attribute</th>
                <th>Type</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.attribute_id}
                  className={
                    !createOpen &&
                    (selectedAttributeId || rows[0]?.attribute_id) ===
                      row.attribute_id
                      ? "selected-row"
                      : undefined
                  }
                >
                  <th scope="row">
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={
                        row.display_name === row.attribute_id
                          ? row.display_name
                          : `${row.display_name} (${row.attribute_id})`
                      }
                      aria-current={
                        !createOpen &&
                        (selectedAttributeId || rows[0]?.attribute_id) ===
                          row.attribute_id
                          ? "true"
                          : undefined
                      }
                      onClick={(event) => {
                        catalogueOrigin.current = event.currentTarget;
                        setCreateOpen(false);
                        if (
                          detailOpen &&
                          selectedAttributeId === row.attribute_id
                        ) {
                          detailHeading.current?.focus({ preventScroll: true });
                          detailHeading.current?.scrollIntoView?.({
                            block: "start",
                          });
                        } else {
                          focusDestination.current = "detail";
                        }
                        setDetailOpen(true);
                        setSelectedAttributeId(row.attribute_id);
                      }}
                    >
                      <span>{row.display_name}</span>
                      {row.display_name !== row.attribute_id && (
                        <small> {row.attribute_id}</small>
                      )}
                    </button>
                  </th>
                  <td>{valueTypeLabels[row.value_type]}</td>
                  <td>
                    {row.status}
                    {drafts[row.attribute_id] ? " · Unsaved" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {readRevision !== null && !rows.length && (
            <p role="status">
              No attribute definitions match the current scope and filters.
            </p>
          )}
        </div>
        {canCreate && createOpen && (
          <article
            id="new-attribute-pane"
            className="catalog-record attribute-create-record"
            aria-labelledby="new-attribute-heading"
          >
            <div className="catalog-record-heading">
              <h3 id="new-attribute-heading" ref={createHeading} tabIndex={-1}>
                New attribute
              </h3>
              <button
                type="button"
                aria-label="Close new attribute"
                onClick={() => {
                  focusDestination.current = "create-trigger";
                  setCreateOpen(false);
                }}
              >
                Close
              </button>
            </div>
            {createChanged &&
              createRevision !== readRevision &&
              !recovery.pending && (
                <p role="status">
                  Definitions changed after this draft began. Your new
                  definition is retained.
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void readDefinitions(true)}
                  >
                    Review current definitions
                  </button>
                </p>
              )}
            <div
              className="attribute-definition-form editor-action-scope"
              onFocusCapture={revealEditorFocus}
            >
              <dl className="catalog-fields attribute-definition-fields">
                <div>
                  <dt>Stable ID</dt>
                  <dd>
                    <input
                      disabled={busy || !draftMemory.ready}
                      aria-label="New Attribute stable ID"
                      value={attributeId}
                      maxLength={200}
                      onChange={(event) => {
                        setAttributeId(event.target.value);
                        invalidateCreate();
                      }}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Default name</dt>
                  <dd>
                    <input
                      disabled={busy || !draftMemory.ready}
                      aria-label="New Attribute default name"
                      value={defaultName}
                      maxLength={200}
                      onChange={(event) => {
                        setDefaultName(event.target.value);
                        invalidateCreate();
                      }}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Display name</dt>
                  <dd>
                    <input
                      disabled={busy || !draftMemory.ready}
                      aria-label="New Attribute display name"
                      value={createDraft.displayName}
                      maxLength={200}
                      onChange={(event) => {
                        setCreateDraft((current) => ({
                          ...current,
                          displayName: event.target.value,
                        }));
                        invalidateCreate();
                      }}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Value type</dt>
                  <dd>
                    <select
                      disabled={busy || !draftMemory.ready}
                      aria-label="New Attribute value type"
                      value={createDraft.valueType}
                      onChange={(event) => {
                        setCreateDraft((current) => ({
                          ...current,
                          valueType: event.target.value as AttributeValueType,
                        }));
                        invalidateCreate();
                      }}
                    >
                      {VALUE_TYPES.map((value) => (
                        <option key={value} value={value}>
                          {valueTypeLabels[value]}
                        </option>
                      ))}
                    </select>
                  </dd>
                </div>
                <div className="catalog-field-wide">
                  <dt>Value constraints</dt>
                  <dd>
                    <AttributeConstraintsEditor
                      label="New Attribute"
                      viewOwner={JSON.stringify([
                        metadataViewOwner(app, catalog, effectiveDimension),
                        scope,
                      ])}
                      valueType={createDraft.valueType}
                      dimensions={dimensions}
                      disabled={busy || !draftMemory.ready}
                      value={createDraft.constraintsText}
                      onChange={(constraintsText) => {
                        setCreateDraft((current) => ({
                          ...current,
                          constraintsText,
                        }));
                        invalidateCreate();
                      }}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Short description</dt>
                  <dd>
                    <textarea
                      rows={2}
                      disabled={busy || !draftMemory.ready}
                      aria-label="New Attribute short description"
                      value={textareaText(createDraft.shortDescription)}
                      maxLength={500}
                      onChange={(event) => {
                        setCreateDraft((current) => ({
                          ...current,
                          shortDescription: editTextareaText(
                            current.shortDescription,
                            event.target.value,
                          ),
                        }));
                        invalidateCreate();
                      }}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Semantic description</dt>
                  <dd>
                    <textarea
                      rows={2}
                      disabled={busy || !draftMemory.ready}
                      aria-label="New Attribute semantic description"
                      value={textareaText(createDraft.semanticDescription)}
                      maxLength={10000}
                      onChange={(event) => {
                        setCreateDraft((current) => ({
                          ...current,
                          semanticDescription: editTextareaText(
                            current.semanticDescription,
                            event.target.value,
                          ),
                        }));
                        invalidateCreate();
                      }}
                    />
                  </dd>
                </div>
              </dl>
              <EditorActions>
                <button
                  disabled={busy || !createValid}
                  onClick={() =>
                    void mutate(
                      { kind: "create" },
                      "metadata.attribute-definition.create",
                      {
                        ...contextArguments(),
                        attributeId,
                        defaultName,
                        displayName: createDraft.displayName,
                        shortDescription: createDraft.shortDescription,
                        semanticDescription: createDraft.semanticDescription,
                        valueType: createDraft.valueType,
                        validationConstraints: parseAttributeConstraints(
                          createDraft.constraintsText,
                        ),
                        expectedMetadataRevision: readRevision,
                      },
                    )
                  }
                >
                  Create
                </button>
                <span className="attribute-definition-status">
                  Status <span className="status-chip active">Active</span>
                </span>
              </EditorActions>
            </div>
          </article>
        )}
        {!createOpen &&
          rows
            .filter(
              (row) =>
                row.attribute_id ===
                (selectedAttributeId || rows[0]?.attribute_id),
            )
            .map((row) => {
              const edit = drafts[row.attribute_id];
              const draft =
                confirmedEdit?.attributeId === row.attribute_id
                  ? confirmedEdit.draft
                  : {
                      ...draftFrom(edit?.baseline || row),
                      ...edit?.changes,
                    };
              const changed = Boolean(edit);
              const stale = Boolean(
                edit &&
                  (edit.metadataRevision !== readRevision ||
                    edit.baseline.state_token !== row.state_token),
              );
              const updateAction: AttributeAction = {
                kind: "update",
                attributeId: row.attribute_id,
              };
              const nextStatus: AttributeStatus =
                row.status === "Active" ? "Inactive" : "Active";
              const statusAction: AttributeAction = {
                kind: "status",
                attributeId: row.attribute_id,
                status: nextStatus,
              };
              return (
                <article
                  key={row.attribute_id}
                  aria-label={`Attribute ${row.attribute_id}`}
                  className="catalog-record attribute-definition-form editor-action-scope"
                  onFocusCapture={revealEditorFocus}
                >
                  <div className="catalog-record-heading">
                    <h3 ref={detailHeading} tabIndex={-1}>
                      {row.display_name}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        if (detailOpen) {
                          focusDestination.current = "list";
                          setDetailOpen(false);
                        } else {
                          catalogueRegion.current?.focus();
                        }
                      }}
                    >
                      All attributes
                    </button>
                  </div>
                  {stale && !recovery.pending && (
                    <div className="attribute-definition-stale" role="status">
                      <p>
                        Definitions changed after this edit began. Your proposed
                        fields are retained.
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void readDefinitions(row.attribute_id)}
                      >
                        Review current definition
                      </button>
                    </div>
                  )}
                  <dl className="catalog-fields attribute-definition-fields">
                    <div>
                      <dt>Stable ID</dt>
                      <dd>{row.attribute_id}</dd>
                    </div>
                    <div>
                      <dt>Default name</dt>
                      <dd>{row.default_name}</dd>
                    </div>
                    <div>
                      <dt>Display name</dt>
                      <dd>
                        <input
                          aria-label={`${row.attribute_id} display name`}
                          value={draft.displayName}
                          disabled={!canUpdate || busy || !draftMemory.ready}
                          onChange={(event) => {
                            updateDraft(row, {
                              ...draft,
                              displayName: event.target.value,
                            });
                          }}
                        />
                      </dd>
                    </div>
                    <div>
                      <dt>Value type</dt>
                      <dd>
                        <select
                          aria-label={`${row.attribute_id} value type`}
                          value={draft.valueType}
                          disabled={!canUpdate || busy || !draftMemory.ready}
                          onChange={(event) => {
                            updateDraft(row, {
                              ...draft,
                              valueType: event.target
                                .value as AttributeValueType,
                            });
                          }}
                        >
                          {VALUE_TYPES.map((value) => (
                            <option key={value} value={value}>
                              {valueTypeLabels[value]}
                            </option>
                          ))}
                        </select>
                      </dd>
                    </div>
                    <div className="catalog-field-wide">
                      <dt>Value constraints</dt>
                      <dd>
                        <AttributeConstraintsEditor
                          key={row.attribute_id}
                          label={row.attribute_id}
                          viewOwner={JSON.stringify([
                            metadataViewOwner(app, catalog, effectiveDimension),
                            scope,
                          ])}
                          valueType={draft.valueType}
                          dimensions={dimensions}
                          value={draft.constraintsText}
                          readOnly={!canUpdate}
                          disabled={busy || !draftMemory.ready}
                          onChange={(constraintsText) => {
                            updateDraft(row, {
                              ...draft,
                              constraintsText,
                            });
                          }}
                        />
                      </dd>
                    </div>
                    <div>
                      <dt>Short description</dt>
                      <dd>
                        <textarea
                          rows={2}
                          aria-label={`${row.attribute_id} short description`}
                          value={textareaText(draft.shortDescription)}
                          disabled={!canUpdate || busy || !draftMemory.ready}
                          onChange={(event) => {
                            updateDraft(row, {
                              ...draft,
                              shortDescription: editTextareaText(
                                draft.shortDescription,
                                event.target.value,
                              ),
                            });
                          }}
                        />
                      </dd>
                    </div>
                    <div>
                      <dt>Semantic description</dt>
                      <dd>
                        <textarea
                          rows={2}
                          aria-label={`${row.attribute_id} semantic description`}
                          value={textareaText(draft.semanticDescription)}
                          disabled={!canUpdate || busy || !draftMemory.ready}
                          onChange={(event) => {
                            updateDraft(row, {
                              ...draft,
                              semanticDescription: editTextareaText(
                                draft.semanticDescription,
                                event.target.value,
                              ),
                            });
                          }}
                        />
                      </dd>
                    </div>
                  </dl>
                  {edit && (
                    <AttributeDefinitionComparison
                      row={row}
                      draft={draft}
                      edit={edit}
                      stale={stale}
                    />
                  )}
                  <EditorActions>
                    {canUpdate && changed && validDraft(draft) && (
                      <>
                        <button
                          disabled={busy || stale || !draftMemory.ready}
                          onClick={() =>
                            void mutate(
                              updateAction,
                              "metadata.attribute-definition.update",
                              {
                                ...contextArguments(),
                                attributeId: row.attribute_id,
                                displayName: draft.displayName,
                                shortDescription: draft.shortDescription,
                                semanticDescription: draft.semanticDescription,
                                valueType: draft.valueType,
                                validationConstraints:
                                  parseAttributeConstraints(
                                    draft.constraintsText,
                                  ),
                                expectedStateToken: row.state_token,
                                expectedMetadataRevision: readRevision,
                              },
                            )
                          }
                        >
                          Save
                        </button>
                      </>
                    )}
                    {edit && (
                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() =>
                          setDrafts((current) => {
                            const next = { ...current };
                            delete next[row.attribute_id];
                            return next;
                          })
                        }
                      >
                        Discard edit
                      </button>
                    )}
                    <span className="attribute-definition-status">
                      <span
                        className={`status-chip ${row.status.toLowerCase()}`}
                      >
                        {row.status}
                      </span>
                      {canReadUsage && (
                        <button
                          className="table-link"
                          disabled={busy}
                          onClick={() => void readUsage(row)}
                        >
                          Usage
                        </button>
                      )}
                      {canSetStatus && (
                        <button
                          className="table-link"
                          disabled={busy}
                          onClick={() =>
                            void mutate(
                              statusAction,
                              "metadata.attribute-definition.status.set",
                              {
                                ...contextArguments(),
                                attributeId: row.attribute_id,
                                status: nextStatus,
                                expectedStateToken: row.state_token,
                                expectedMetadataRevision: readRevision,
                              },
                            )
                          }
                        >
                          {nextStatus === "Active"
                            ? "Reactivate"
                            : "Inactivate"}
                        </button>
                      )}
                    </span>
                  </EditorActions>
                </article>
              );
            })}
      </div>
      {scope === "Dimension" ? (
        readRevision !== null && (
          <div hidden={!showValues}>
            <AttributeValueEditor
              showEditor={showValues}
              app={app}
              catalog={catalog}
              scope={scope}
              dimensionId={effectiveDimension}
              definitions={rows}
              dimensions={dimensions}
              definitionRevision={readRevision}
              onChanged={async () => {
                if (!visit.active) return;
                await onChanged();
                await readDefinitions();
              }}
            />
          </div>
        )
      ) : (
        <p className="authority-note" role="status">
          {scope} attribute values are edited in the inline{" "}
          {scope.toLowerCase()} grid, where the target object and current value
          remain visible.
        </p>
      )}
    </section>
  );
}
