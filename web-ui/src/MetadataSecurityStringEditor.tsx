import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { ApiError, readProgram, readSecurityProgram } from "./api";
import { collectSecurityTags, type SecurityTagRow } from "./SecurityTagCatalog";
import { MetadataAccessTags } from "./MetadataAccessTags";
import { EditorActions, revealEditorFocus } from "./EditorActions";
import { useMetadataMutationRecovery } from "./metadata-mutation-recovery";
import { MetadataReceiptRecovery } from "./MetadataReceiptRecovery";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";

type TargetKind = "Dimension" | "Relationship" | "Member";

type SecurityReadback = {
  dimensionId: string;
  relationshipId?: string;
  memberId?: string;
  name?: string;
  status: string;
  readTags: string[];
  writeTags: string[];
  securityString: string;
  metadataRevision: number;
  securityRevision: number;
};

const CONTRACT = {
  Dimension: {
    read: "security.application.dimension-metadata-tags.read",
    write: "metadata.dimension.security-string.set",
    idKey: "dimensionId",
  },
  Relationship: {
    read: "security.application.relationship-tags.read",
    write: "metadata.relationship.security-string.set",
    idKey: "relationshipId",
  },
  Member: {
    read: "security.application.member-tags.read",
    write: "metadata.member.security-string.set",
    idKey: "memberId",
  },
} as const;

export function canReadSecurityString(
  catalog: ApplicationCatalog | null,
  kind: TargetKind,
) {
  return Boolean(catalog?.functions[CONTRACT[kind].read]);
}

export function MetadataSecurityStringEditor({
  app,
  catalog,
  targetKind,
  targetId,
  dimensionId,
  onChanged,
  showEditor = true,
  contextual = false,
  headingLevel = 3,
  headingRef,
  headerActions,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  targetKind: TargetKind;
  targetId: string;
  dimensionId?: string;
  onChanged: () => Promise<void>;
  showEditor?: boolean;
  contextual?: boolean;
  headingLevel?: 2 | 3;
  headingRef?: Ref<HTMLHeadingElement>;
  headerActions?: ReactNode;
}) {
  const mutationIntentKey = useStableMutationIntentKey("security-string-ui");
  const contract = CONTRACT[targetKind];
  const canRead = canReadSecurityString(catalog, targetKind);
  const canWrite = Boolean(catalog?.functions[contract.write]);
  const [readback, setReadback] = useState<SecurityReadback | null>(null);
  const [draft, setDraft] = useState("");

  const [reading, setReading] = useState(false);
  const [settling, setSettling] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [snapshotScope, setSnapshotScope] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const editor = JSON.stringify([
    targetKind,
    targetKind === "Member" ? dimensionId : null,
    targetId,
  ]);
  const scopeKey = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
    editor,
  ]);
  const editorAuthority = JSON.stringify([
    scopeKey,
    canRead,
    canWrite,
    catalog?.applicationAccess.role,
    catalog?.revisions.capability,
  ]);
  const hasSnapshot = Boolean(readback && snapshotScope === scopeKey);
  // The object read already checked this security revision in the core. A
  // catalogue catching up to it is not a new authority change. A revision
  // beyond that reviewed snapshot still cancels an in-flight effect; the
  // original request and receipt recovery remain owned by the same identity.
  const effectAuthority = JSON.stringify([
    editorAuthority,
    hasSnapshot &&
    (catalog?.revisions.security ?? 0) > (readback?.securityRevision ?? 0)
      ? catalog?.revisions.security
      : null,
  ]);
  const authority = JSON.stringify([
    effectAuthority,
    catalog?.revisions.metadata,
    catalog?.revisions.security,
  ]);
  const readController = useRef<AbortController | null>(null);
  const currentView = useRef({ scopeKey, authority, canRead });
  currentView.current = { scopeKey, authority, canRead };
  const hasTarget = Boolean(
    targetId && (targetKind !== "Member" || dimensionId),
  );
  const changed = Boolean(hasSnapshot && draft !== readback?.securityString);
  const stale = Boolean(
    needsRefresh ||
      (hasSnapshot &&
        readback &&
        (readback.metadataRevision < (catalog?.revisions.metadata ?? 0) ||
          readback.securityRevision < (catalog?.revisions.security ?? 0))),
  );

  const canReadTags = Boolean(catalog?.functions["metadata.security-tag.list"]);
  const tagDimension = hasSnapshot ? readback?.dimensionId : undefined;
  const tagOwner = JSON.stringify([
    authority,
    tagDimension,
    readback?.metadataRevision,
    canReadTags,
  ]);
  const [tagCatalogue, setTagCatalogue] = useState<{
    owner: string;
    rows: SecurityTagRow[] | null;
    message: string;
  } | null>(null);
  const [tagReload, setTagReload] = useState(0);
  useEffect(() => {
    if (
      !app ||
      !showEditor ||
      !canRead ||
      !canReadTags ||
      !tagDimension ||
      !readback
    )
      return;
    const request = new AbortController();
    setTagCatalogue(null);
    void collectSecurityTags(tagDimension, (args) =>
      readProgram(app, "metadata.security-tag.list", args, request.signal),
    )
      .then(({ rows, finalPage }) => {
        if (request.signal.aborted) return;
        if (
          finalPage.metadataRevision !== readback.metadataRevision ||
          rows.some((row) => row.dimension_id !== tagDimension)
        )
          throw new Error(
            "The tag catalogue and this object have different revisions. Refresh current security before choosing tags.",
          );
        setTagCatalogue({ owner: tagOwner, rows, message: "" });
      })
      .catch(() => {
        if (!request.signal.aborted)
          setTagCatalogue({
            owner: tagOwner,
            rows: null,
            message:
              "Tag choices could not be read at this object’s revision. Refresh current security or retry the tag choices. Your draft is unchanged.",
          });
      });
    return () => request.abort();
  }, [tagOwner, tagReload, showEditor]);
  const currentTags = tagCatalogue?.owner === tagOwner ? tagCatalogue : null;

  const recovery = useMetadataMutationRecovery<{
    actorId: string;
    metadataRevision: number;
    securityRevision: number;
    securityString: string;
    scopeKey: string;
  }>(
    app,
    catalog,
    effectAuthority,
    {
      editor: `metadata-security-string-change:${editor}`,
      pendingLabel: "Security String change with an unconfirmed outcome",
      functions: [contract.write],
      subject: "security string change",
      closePrompt:
        "Close this unconfirmed Security String change? Read the current value before reviewing another change.",
      refuses: (code) =>
        code.startsWith("SECURITY_STRING_") ||
        [
          "SECURITY_TAG_CATALOG_INVALID",
          "DIMENSION_UNAVAILABLE",
          "MEMBER_UNAVAILABLE",
          "RELATIONSHIP_UNAVAILABLE",
        ].includes(code),
    },
    (attempt, source) => {
      if (currentView.current.scopeKey !== attempt.scopeKey) return;
      const preserveDraft = hasSnapshot && draft !== attempt.securityString;

      setNeedsRefresh(true);
      if (!preserveDraft) {
        setReadback(null);
        setDraft("");
        setSnapshotScope("");
      }
      setResult(
        source === "receipt"
          ? "The original Security String change was recorded."
          : "The access tags were saved.",
      );
      setSettling(attempt.scopeKey);
      void Promise.resolve()
        .then(onChanged)
        .then(async () => {
          if (
            currentView.current.scopeKey === attempt.scopeKey &&
            currentView.current.canRead
          )
            await read(preserveDraft, attempt);
        })
        .catch(() => {
          if (currentView.current.scopeKey === attempt.scopeKey)
            setError(
              "The change is recorded. Refresh current security to read the latest value.",
            );
        })
        .finally(() =>
          setSettling((key) => (key === attempt.scopeKey ? null : key)),
        );
    },
  );
  const busy =
    reading || recovery.busy || recovery.pending || settling === scopeKey;
  const valid = Boolean(
    hasSnapshot &&
      !stale &&
      changed &&
      draft.length <= 10000 &&
      draft === draft.trim(),
  );
  const draftRecovery = usePreservedDraft(
    app?.workspaceId || "none",
    app?.applicationId || "none",
    `metadata-security-string:${editor}`,
    `Unsaved ${targetKind} Security String`,
    changed,
    {
      readback,
      draft,
      snapshotScope,
      securityRevision: catalog?.revisions.security,
      accessContext: catalog?.accessContext,
    },
    (saved) => {
      if (
        !canRead ||
        saved.snapshotScope !== scopeKey ||
        saved.securityRevision !== catalog?.revisions.security ||
        saved.accessContext !== catalog?.accessContext
      )
        return;
      setReadback(saved.readback);
      setDraft(saved.draft);
      setSnapshotScope(saved.snapshotScope);

      setNeedsRefresh(true);
    },
  );

  useLayoutEffect(() => {
    setNeedsRefresh(true);
    if (!canRead) {
      setReadback(null);
      setDraft("");
      setSnapshotScope("");
    }
  }, [editorAuthority, canRead]);

  useLayoutEffect(() => {
    setReading(false);
    return () => readController.current?.abort();
  }, [authority]);

  useEffect(() => {
    setReadback(null);
    setDraft("");
    setSnapshotScope("");
    setError("");
    setResult("");
  }, [scopeKey]);

  const automaticRead = useRef("");
  useEffect(() => {
    if (
      !draftRecovery.ready ||
      !showEditor ||
      !canRead ||
      !hasTarget ||
      changed ||
      recovery.pending ||
      recovery.busy ||
      settling === scopeKey
    )
      return;
    if (automaticRead.current === authority) return;
    automaticRead.current = authority;
    if (!hasSnapshot || stale) void read(false);
  }, [
    authority,
    showEditor,
    canRead,
    hasTarget,
    changed,
    recovery.pending,
    recovery.busy,
    settling,
    scopeKey,
    draftRecovery.ready,
    hasSnapshot,
    stale,
  ]);

  async function read(
    preserveDraft = changed,
    previous?: { metadataRevision: number; securityRevision: number },
  ) {
    const view = currentView.current;
    if (!app || !hasTarget || !view.canRead || view.scopeKey !== scopeKey)
      return;
    readController.current?.abort();
    const request = new AbortController();
    readController.current = request;
    const current = () =>
      !request.signal.aborted &&
      currentView.current.authority === view.authority;
    setReading(true);

    setNeedsRefresh(true);
    setError("");
    try {
      const value = await readSecurityProgram<SecurityReadback>(
        { workspaceId: app.workspaceId, applicationId: app.applicationId },
        contract.read,
        {
          ...(targetKind === "Member" ? { dimensionId } : {}),
          [contract.idKey]: targetId,
        },
        request.signal,
      );
      if (!current()) return;
      if (
        value[contract.idKey] !== targetId ||
        (targetKind === "Member" && value.dimensionId !== dimensionId) ||
        typeof value.securityString !== "string" ||
        !Number.isSafeInteger(value.metadataRevision) ||
        value.metadataRevision < 0 ||
        !Number.isSafeInteger(value.securityRevision) ||
        value.securityRevision < 0
      )
        throw new Error(
          "The security response does not match the selected metadata object.",
        );
      if (
        previous &&
        (value.metadataRevision <= previous.metadataRevision ||
          value.securityRevision <= previous.securityRevision)
      )
        throw new Error(
          "The change is recorded. Refresh current security to read the committed revision.",
        );
      setReadback(value);
      setSnapshotScope(scopeKey);
      if (!preserveDraft) setDraft(value.securityString);
      setNeedsRefresh(false);
    } catch (reason) {
      if (current()) {
        if (
          reason instanceof ApiError &&
          (reason.kind === "authentication" ||
            reason.kind === "authorization" ||
            [
              "SECURITY_READ_AUTHORIZATION_STALE",
              "DIMENSION_UNAVAILABLE",
              "MEMBER_UNAVAILABLE",
              "RELATIONSHIP_UNAVAILABLE",
              "APPLICATION_UNAVAILABLE",
            ].includes(reason.code))
        ) {
          setReadback(null);
          setDraft("");
          setSnapshotScope("");
        }
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to read the current Security String.",
        );
      }
    } finally {
      if (readController.current === request) {
        readController.current = null;
        if (current()) setReading(false);
      }
    }
  }

  async function save() {
    const actorId = catalog?.applicationAccess.subjectId;
    if (
      !app ||
      !actorId ||
      !hasTarget ||
      !readback ||
      !canRead ||
      !canWrite ||
      busy ||
      !valid
    )
      return;
    setError("");
    setResult("");
    const program = {
      languageVersion: 2,
      function: contract.write,
      arguments: {
        ...(targetKind === "Member" ? { dimensionId } : {}),
        [contract.idKey]: targetId,
        securityString: draft,
        expectedMetadataRevision: readback.metadataRevision,
      },
    };
    await recovery.submit(
      {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
        confirmed: true,
        idempotencyKey: mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          program,
        }),
        program,
      },
      {
        actorId,
        metadataRevision: readback.metadataRevision,
        securityRevision: readback.securityRevision,
        securityString: draft,
        scopeKey,
      },
    );
  }

  const Heading = headingLevel === 2 ? "h2" : "h3";
  const showValue = showEditor && canRead && hasTarget;
  if (!showValue && !recovery.pending && !recovery.message && !result)
    return null;

  return (
    <article
      className="program-inspector access-editor metadata-security-editor editor-action-scope"
      onFocusCapture={revealEditorFocus}
    >
      {showValue && (
        <div className="section-heading-row">
          <div>
            {!contextual && <small>{targetKind} access</small>}
            <Heading ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
              {contextual
                ? "Access tags"
                : (hasSnapshot && readback?.name) || targetId}
            </Heading>
            {!contextual &&
              hasSnapshot &&
              readback?.name &&
              readback.name !== targetId && <small>{targetId}</small>}
          </div>
          <div className="metadata-security-heading-actions">
            {headerActions}
            <button
              disabled={busy}
              onClick={() => {
                setResult("");
                void read();
              }}
            >
              {reading
                ? "Reading access tags…"
                : hasSnapshot
                  ? "Refresh current security"
                  : "Retry access read"}
            </button>
          </div>
        </div>
      )}
      <MetadataReceiptRecovery
        object="security string"
        recovery={recovery}
        onClose={() => {
          if (recovery.closeRecovery()) {
            setNeedsRefresh(true);
          }
        }}
      />
      {showValue && error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      {showValue && hasSnapshot && readback && (
        <>
          {stale && (
            <p role="alert">
              Refresh current security to review this restored or outdated
              draft. Your tag changes are kept.
            </p>
          )}
          <MetadataAccessTags
            key={scopeKey}
            value={draft}
            current={readback.securityString}
            tags={currentTags?.rows || null}
            loading={Boolean(canReadTags && tagDimension && !currentTags)}
            catalogueMessage={
              canReadTags
                ? currentTags?.message || ""
                : "Tag choices are not available with your current access. Existing tags are shown by ID; the exact Security String remains available below."
            }
            disabled={Boolean(busy)}
            readOnly={!canWrite}
            targetKind={targetKind}
            onChange={(value) => {
              setDraft(value);

              setResult("");
            }}
          />
          {currentTags?.message && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => setTagReload((value) => value + 1)}
            >
              Retry tag choices
            </button>
          )}
          {canWrite && (
            <EditorActions>
              <button
                disabled={
                  busy || !valid || !catalog?.applicationAccess.subjectId
                }
                onClick={() => void save()}
              >
                Save access tags
              </button>
            </EditorActions>
          )}
        </>
      )}
      {result && <p role="status">{result}</p>}
    </article>
  );
}
