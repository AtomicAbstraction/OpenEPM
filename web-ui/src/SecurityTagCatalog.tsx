import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./metadata-catalogues.css";
import { readProgram } from "./api";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import { collectAllContinuations } from "./continuation";
import { useMetadataMutationRecovery } from "./metadata-mutation-recovery";
import { EditorActions, revealEditorFocus } from "./EditorActions";
import {
  focusWhenInteractive,
  MetadataReceiptRecovery,
} from "./MetadataReceiptRecovery";

export type SecurityTagRow = {
  dimension_id: string;
  tag_id: string;
  display_name: string;
  short_description: string;
  semantic_description: string;
  status: "Active" | "Inactive";
};

type SecurityTagPage = {
  rows: SecurityTagRow[];
  nextAfterTagId: string | null;
  metadataRevision: number;
};

type SecurityTagDraft = Pick<
  SecurityTagRow,
  "display_name" | "short_description" | "semantic_description"
>;

const emptyDraft: SecurityTagDraft = {
  display_name: "",
  short_description: "",
  semantic_description: "",
};

const tagWrites = [
  "metadata.security-tag.create",
  "metadata.security-tag.update",
  "metadata.security-tag.status.set",
] as const;

const tagRefusals = new Set([
  "SECURITY_TAG_ID_INVALID",
  "SECURITY_TAG_STATUS_INVALID",
  "SECURITY_TAG_ALREADY_EXISTS",
  "SECURITY_TAG_UNAVAILABLE",
  "SECURITY_TAG_UNCHANGED",
  "SECURITY_TAG_STATUS_UNCHANGED",
  "SECURITY_TAG_IN_USE",
  "ACTIVE_DIMENSION_REQUIRED",
]);

type TagAction =
  | { kind: "create"; tagId?: string }
  | { kind: "update"; tagId: string }
  | { kind: "status"; tagId: string; status: "Active" | "Inactive" };

export function securityTagListArguments(
  dimension: string,
  afterTagId?: string | null,
  expectedMetadataRevision?: number,
) {
  return afterTagId
    ? { dimension, limit: 100, afterTagId, expectedMetadataRevision }
    : { dimension, limit: 100 };
}

export async function collectSecurityTags(
  dimension: string,
  readPage: (
    arguments_: ReturnType<typeof securityTagListArguments>,
  ) => Promise<SecurityTagPage>,
) {
  let revision: number | undefined;
  return collectAllContinuations<SecurityTagPage, SecurityTagRow>({
    label: "Security Tag catalogue",
    readPage: async (afterTagId) => {
      const page = await readPage(
        securityTagListArguments(dimension, afterTagId, revision),
      );
      revision = page.metadataRevision;
      return page;
    },
    rows: (page) => page.rows,
    nextCursor: (page) => page.nextAfterTagId,
    rowIdentity: (row) => row.tag_id,
    consistencyIdentity: (page) => page.metadataRevision,
  });
}

export function securityTagMutationBody(
  app: ApplicationSummary,
  functionName: (typeof tagWrites)[number],
  args: Record<string, unknown>,
  idempotencyKey: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    idempotencyKey,
    program: {
      languageVersion: 2,
      function: functionName,
      arguments: args,
    },
  };
}

export function validSecurityTagId(value: string) {
  return (
    value.length >= 1 &&
    value.length <= 20 &&
    value === value.trim() &&
    !value.includes(";") &&
    ![...value].some((character) => character.charCodeAt(0) < 32)
  );
}

const validDraft = (draft: SecurityTagDraft) =>
  draft.display_name.length >= 1 &&
  draft.display_name.length <= 200 &&
  draft.display_name === draft.display_name.trim() &&
  draft.short_description.length <= 500 &&
  draft.semantic_description.length <= 10000;

type SecurityTagCatalogProps = {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  dimensionId: string;
  metadataRevision: number | null;
  /** Security revision of the enclosing, current-authorized classification read. */
  securityRevision?: number;
  onChanged: () => Promise<void>;
};

export function SecurityTagCatalog(props: SecurityTagCatalogProps) {
  const { app, catalog, dimensionId } = props;
  const owner = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    dimensionId,
  ]);
  return <SecurityTagEditor key={owner} {...props} />;
}

function SecurityTagEditor({
  app,
  catalog,
  dimensionId,
  metadataRevision,
  securityRevision,
  onChanged,
}: SecurityTagCatalogProps) {
  const mutationIntentKey = useStableMutationIntentKey("security-tag-ui");
  const [selectedTagId, setSelectedTagId] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const catalogueRegion = useRef<HTMLDivElement>(null);
  const catalogueOrigin = useRef<HTMLButtonElement | null>(null);
  const focusDestination = useRef<"detail" | "list" | null>(null);
  useLayoutEffect(() => {
    const destination = focusDestination.current;
    focusDestination.current = null;
    if (destination === "detail") {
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
  }, [selectedTagId, detailOpen]);
  const [rows, setRows] = useState<SecurityTagRow[]>([]);
  const [catalogueQuery, setCatalogueQuery] = useState("");
  const visibleRows = useMemo(() => {
    const terms = catalogueQuery
      .trim()
      .toLocaleLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return rows.filter((row) => {
      const text =
        `${row.display_name} ${row.tag_id} ${row.short_description}`.toLocaleLowerCase();
      return terms.every((term) => text.includes(term));
    });
  }, [rows, catalogueQuery]);
  const [drafts, setDrafts] = useState<
    Record<string, Partial<SecurityTagDraft>>
  >({});
  const [tagId, setTagId] = useState("");
  const [createDraft, setCreateDraft] = useState(emptyDraft);
  const createDisclosure = useRef<HTMLDetailsElement>(null);
  const [readRevision, setReadRevision] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const [reload, setReload] = useState(0);
  const [recordedAt, setRecordedAt] = useState(0);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [refreshError, setRefreshError] = useState(false);
  const resultStatus = useRef<HTMLParagraphElement>(null);
  const focusReceipt = useRef(false);

  const canRead = Boolean(catalog?.functions["metadata.security-tag.list"]);
  const canCreate = Boolean(catalog?.functions["metadata.security-tag.create"]);
  const canUpdate = Boolean(catalog?.functions["metadata.security-tag.update"]);
  const canSetStatus = Boolean(
    catalog?.functions["metadata.security-tag.status.set"],
  );
  const actorId = catalog?.applicationAccess.subjectId;
  const workspaceId = app?.workspaceId;
  const applicationId = app?.applicationId;
  const owner = JSON.stringify([
    catalog?.applicationAccess.issuer,
    actorId,
    dimensionId,
  ]);
  const requiredRevision = Math.max(
    metadataRevision ?? 0,
    catalog?.revisions.metadata ?? 0,
    recordedAt,
  );
  const context = JSON.stringify([
    owner,
    canRead,
    catalog?.applicationAccess.role,
    // The enclosing classifier may already have read a newer revision than
    // the periodic catalogue. Catch-up must not cancel that same edit.
    Math.max(catalog?.revisions.security ?? 0, securityRevision ?? 0),
    catalog?.revisions.capability,
  ]);
  const recovery = useMetadataMutationRecovery<{
    actorId: string;
    metadataRevision: number;
    action: TagAction;
  }>(
    app,
    catalog,
    context,
    {
      editor: `security-tag-catalog-change:${owner}`,
      pendingLabel: "Security Tag change with an unconfirmed outcome",
      functions: tagWrites,
      subject: "security tag change",
      closePrompt:
        "Close this unconfirmed Security Tag change? Read the current catalogue before reviewing a new change.",
      refuses: (code) => tagRefusals.has(code),
    },
    ({ action, metadataRevision: previous }, source) => {
      if (action.kind === "create") {
        setTagId("");
        setCreateDraft(emptyDraft);
        setCatalogueQuery("");
        setSelectedTagId(action.tagId || "");
        setDetailOpen(false);
        createDisclosure.current?.removeAttribute("open");
        catalogueRegion.current?.focus();
      } else if (action.kind === "update") {
        setDrafts((current) => {
          const next = { ...current };
          delete next[action.tagId];
          return next;
        });
      }
      setRecordedAt(previous + 1);
      setReload((current) => current + 1);
      focusReceipt.current = source === "receipt";
      setResult(
        source === "receipt"
          ? "The original Security Tag change was recorded."
          : "The security-tag change was applied.",
      );
      setRefreshError(false);
      void Promise.resolve()
        .then(onChanged)
        .catch(() => setRefreshError(true));
    },
  );
  const busy = reading || recovery.busy || recovery.pending;
  const canReview = Boolean(
    actorId &&
      !busy &&
      !error &&
      readRevision !== null &&
      readRevision >= requiredRevision,
  );

  const rowById = useMemo(
    () => new Map(rows.map((row) => [row.tag_id, row])),
    [rows],
  );
  usePreservedDraft(
    workspaceId || "",
    applicationId || "",
    `security-tag-catalog:${owner}`,
    "Unsaved Security Tag catalogue changes",
    Boolean(tagId) ||
      Object.values(createDraft).some(Boolean) ||
      Object.keys(drafts).length > 0,
    { tagId, createDraft, drafts },
    (saved) => {
      setTagId(saved.tagId);
      setCreateDraft(saved.createDraft);
      setDrafts(saved.drafts);
    },
  );

  useEffect(() => {
    if (!workspaceId || !applicationId || !dimensionId || !canRead) return;
    const controller = new AbortController();
    const scope = { workspaceId, applicationId };
    setReading(true);
    setError("");
    void collectSecurityTags(dimensionId, (arguments_) =>
      readProgram(
        scope,
        "metadata.security-tag.list",
        arguments_,
        controller.signal,
      ),
    )
      .then(({ rows, finalPage }) => {
        if (controller.signal.aborted) return;
        if (
          !Number.isSafeInteger(finalPage.metadataRevision) ||
          finalPage.metadataRevision < requiredRevision ||
          rows.some((row) => row.dimension_id !== dimensionId)
        )
          throw new Error(
            "Read the current Security Tag catalogue before editing.",
          );
        setRows(rows);
        setReadRevision(finalPage.metadataRevision);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Unable to read the Security Tag catalogue.",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setReading(false);
      });
    return () => controller.abort();
  }, [
    workspaceId,
    applicationId,
    dimensionId,
    canRead,
    context,
    requiredRevision,
    reload,
  ]);

  useEffect(() => {
    if (!result || !focusReceipt.current) return;
    focusReceipt.current = false;
    return focusWhenInteractive(resultStatus.current);
  }, [result]);

  function invalidate() {
    setResult("");
  }

  function edit(
    row: SecurityTagRow,
    field: keyof SecurityTagDraft,
    value: string,
  ) {
    setDrafts((current) => {
      const patch = { ...current[row.tag_id], [field]: value };
      if (value === row[field]) delete patch[field];
      if (Object.keys(patch).length) return { ...current, [row.tag_id]: patch };
      const next = { ...current };
      delete next[row.tag_id];
      return next;
    });
    invalidate();
  }

  async function execute(
    action: TagAction,
    functionName: (typeof tagWrites)[number],
    args: Record<string, unknown>,
  ) {
    if (
      !app ||
      !actorId ||
      !canReview ||
      !catalog?.functions[functionName] ||
      readRevision === null
    )
      return;
    setResult("");
    await recovery.submit(
      securityTagMutationBody(
        app,
        functionName,
        args,
        mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          functionName,
          args,
        }),
      ),
      { actorId, metadataRevision: readRevision, action },
    );
  }

  if (!canRead) return null;

  const createValid =
    canCreate &&
    validSecurityTagId(tagId) &&
    !rowById.has(tagId) &&
    validDraft(createDraft) &&
    canReview;

  return (
    <section
      className="metadata-subsection metadata-catalogue security-tag-catalogue"
      aria-labelledby="security-tags-heading"
    >
      <div className="metadata-sheet-heading">
        <div>
          <h2 id="security-tags-heading">Security tags</h2>
        </div>
        <span role="status">
          {reading
            ? "Reading Security Tags…"
            : `${rows.length} ${error ? "previously read" : "current"} rows`}
        </span>
      </div>
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      <MetadataReceiptRecovery
        object="security tag"
        recovery={recovery}
        copyReceiptCheck={recovery.copyReceiptCheck}
        onClose={() => {
          if (!recovery.closeRecovery()) return;
          setReadRevision(null);
          setReload((current) => current + 1);
        }}
      />
      {result && (
        <p role="status" tabIndex={-1} ref={resultStatus}>
          {result}
        </p>
      )}
      {refreshError && (
        <p role="status">
          The change was recorded. Refresh the metadata workspace to update
          related views.
        </p>
      )}
      <div className="metadata-tag-tools">
        <label>
          Search loaded tags
          <input
            type="search"
            aria-label="Search loaded security tags"
            value={catalogueQuery}
            onChange={(event) => setCatalogueQuery(event.target.value)}
          />
        </label>
        <span>
          {visibleRows.length} of {rows.length} tags
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => setReload((current) => current + 1)}
        >
          Refresh tags
        </button>
      </div>

      {canCreate && (
        <details className="workspace-create-disclosure" ref={createDisclosure}>
          <summary>New security tag</summary>
          <div
            className="security-tag-form editor-action-scope"
            onFocusCapture={revealEditorFocus}
          >
            <dl className="catalog-fields security-tag-fields">
              <div>
                <dt>Stable ID</dt>
                <dd>
                  <input
                    aria-label="New Security Tag stable ID"
                    value={tagId}
                    maxLength={20}
                    disabled={busy}
                    onChange={(event) => {
                      setTagId(event.target.value);
                      invalidate();
                    }}
                  />
                </dd>
              </div>
              <div>
                <dt>Display name</dt>
                <dd>
                  <input
                    aria-label="New Security Tag display name"
                    value={createDraft.display_name}
                    maxLength={200}
                    disabled={busy}
                    onChange={(event) => {
                      setCreateDraft((current) => ({
                        ...current,
                        display_name: event.target.value,
                      }));
                      invalidate();
                    }}
                  />
                </dd>
              </div>
              <div>
                <dt>Short description</dt>
                <dd>
                  <textarea
                    rows={2}
                    aria-label="New Security Tag short description"
                    value={createDraft.short_description}
                    maxLength={500}
                    disabled={busy}
                    onChange={(event) => {
                      setCreateDraft((current) => ({
                        ...current,
                        short_description: event.target.value,
                      }));
                      invalidate();
                    }}
                  />
                </dd>
              </div>
              <div>
                <dt>Semantic description</dt>
                <dd>
                  <textarea
                    rows={2}
                    aria-label="New Security Tag semantic description"
                    value={createDraft.semantic_description}
                    maxLength={10000}
                    disabled={busy}
                    onChange={(event) => {
                      setCreateDraft((current) => ({
                        ...current,
                        semantic_description: event.target.value,
                      }));
                      invalidate();
                    }}
                  />
                </dd>
              </div>
            </dl>
            <EditorActions>
              <button
                disabled={!createValid}
                onClick={() =>
                  void execute(
                    { kind: "create", tagId },
                    "metadata.security-tag.create",
                    {
                      dimensionId,
                      tagId,
                      displayName: createDraft.display_name,
                      shortDescription: createDraft.short_description,
                      semanticDescription: createDraft.semantic_description,
                      expectedMetadataRevision: readRevision,
                    },
                  )
                }
              >
                Create
              </button>
              <span className="security-tag-status">
                Status <span className="status-chip active">Active</span>
              </span>
            </EditorActions>
          </div>
        </details>
      )}
      <div className="catalog-list-detail" data-detail-open={detailOpen}>
        <div
          ref={catalogueRegion}
          className="react-grid-scroll metadata-sheet"
          role="region"
          tabIndex={0}
          aria-label="Security tag catalogue"
        >
          <table className="react-cube-grid">
            <thead>
              <tr>
                <th>Security tag</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => (
                <tr
                  key={row.tag_id}
                  className={
                    (selectedTagId || rows[0]?.tag_id) === row.tag_id
                      ? "selected-row"
                      : undefined
                  }
                >
                  <th scope="row">
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={
                        row.display_name === row.tag_id
                          ? row.display_name
                          : `${row.display_name} (${row.tag_id})`
                      }
                      aria-current={
                        (selectedTagId || rows[0]?.tag_id) === row.tag_id
                          ? "true"
                          : undefined
                      }
                      onClick={(event) => {
                        catalogueOrigin.current = event.currentTarget;
                        if (detailOpen && selectedTagId === row.tag_id) {
                          detailHeading.current?.focus({ preventScroll: true });
                          detailHeading.current?.scrollIntoView?.({
                            block: "start",
                          });
                        } else {
                          focusDestination.current = "detail";
                        }
                        setDetailOpen(true);
                        setSelectedTagId(row.tag_id);
                      }}
                    >
                      <span>{row.display_name}</span>
                      {row.display_name !== row.tag_id && (
                        <small> {row.tag_id}</small>
                      )}
                    </button>
                  </th>
                  <td>
                    {row.status}
                    {drafts[row.tag_id] && <small> · Unsaved</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 0 && !visibleRows.length && (
            <p role="status">No security tags match this search.</p>
          )}
        </div>
        {rows
          .filter((row) => row.tag_id === (selectedTagId || rows[0]?.tag_id))
          .map((row) => {
            const draft = {
              display_name: row.display_name,
              short_description: row.short_description,
              semantic_description: row.semantic_description,
              ...drafts[row.tag_id],
            };
            const changed =
              draft.display_name !== row.display_name ||
              draft.short_description !== row.short_description ||
              draft.semantic_description !== row.semantic_description;
            const updateAction: TagAction = {
              kind: "update",
              tagId: row.tag_id,
            };
            const nextStatus = row.status === "Active" ? "Inactive" : "Active";
            const statusAction: TagAction = {
              kind: "status",
              tagId: row.tag_id,
              status: nextStatus,
            };
            return (
              <article
                key={row.tag_id}
                aria-label={`Security tag ${row.tag_id}`}
                className="catalog-record security-tag-form editor-action-scope"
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
                    All security tags
                  </button>
                </div>
                <dl className="catalog-fields security-tag-fields">
                  <div>
                    <dt>Stable ID</dt>
                    <dd>{row.tag_id}</dd>
                  </div>
                  <div>
                    <dt>Display name</dt>
                    <dd>
                      <input
                        aria-label={`${row.tag_id} display name`}
                        value={draft.display_name}
                        maxLength={200}
                        disabled={!canUpdate || busy}
                        onChange={(event) =>
                          edit(row, "display_name", event.target.value)
                        }
                      />
                    </dd>
                  </div>
                  <div>
                    <dt>Short description</dt>
                    <dd>
                      <textarea
                        rows={2}
                        aria-label={`${row.tag_id} short description`}
                        value={draft.short_description}
                        maxLength={500}
                        disabled={!canUpdate || busy}
                        onChange={(event) =>
                          edit(row, "short_description", event.target.value)
                        }
                      />
                    </dd>
                  </div>
                  <div>
                    <dt>Semantic description</dt>
                    <dd>
                      <textarea
                        rows={2}
                        aria-label={`${row.tag_id} semantic description`}
                        value={draft.semantic_description}
                        maxLength={10000}
                        disabled={!canUpdate || busy}
                        onChange={(event) =>
                          edit(row, "semantic_description", event.target.value)
                        }
                      />
                    </dd>
                  </div>
                </dl>
                <EditorActions>
                  {canUpdate && (
                    <button
                      disabled={!changed || !validDraft(draft) || !canReview}
                      onClick={() =>
                        void execute(
                          updateAction,
                          "metadata.security-tag.update",
                          {
                            dimensionId,
                            tagId: row.tag_id,
                            displayName: draft.display_name,
                            shortDescription: draft.short_description,
                            semanticDescription: draft.semantic_description,
                            expectedMetadataRevision: readRevision,
                          },
                        )
                      }
                    >
                      Save
                    </button>
                  )}
                  <span className="security-tag-status">
                    Status
                    <span className={`status-chip ${row.status.toLowerCase()}`}>
                      {row.status}
                    </span>
                    {canSetStatus && (
                      <button
                        className="table-link"
                        disabled={!canReview}
                        onClick={() =>
                          void execute(
                            statusAction,
                            "metadata.security-tag.status.set",
                            {
                              dimensionId,
                              tagId: row.tag_id,
                              status: nextStatus,
                              expectedMetadataRevision: readRevision,
                            },
                          )
                        }
                      >
                        {nextStatus === "Active" ? "Reactivate" : "Inactivate"}
                      </button>
                    )}
                  </span>
                </EditorActions>
              </article>
            );
          })}
      </div>
      <p className="authority-note">
        Stable IDs cannot be changed. In-use tags cannot be inactivated.
      </p>
    </section>
  );
}
