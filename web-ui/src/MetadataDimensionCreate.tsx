import {
  validMetadataDescription,
  metadataCreateBody,
  metadataModelRoles,
  validMetadataText,
} from "./metadata-create";
import { MetadataTextInput, MetadataTextArea } from "./MetadataTextField";
import "./metadata-creation.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  MetadataReceiptRecovery,
  focusWhenInteractive,
} from "./MetadataReceiptRecovery";
import { useMetadataCreationRecovery } from "./metadata-creation-recovery";

import { useStableMutationIntentKey } from "./mutation-intent";
import {
  layoutPreviewRead,
  layoutDependencyReview,
  layoutSourceRead,
  MetadataPopulatedLayoutReview,
  useLayoutSource,
  type LayoutMemberDraft,
} from "./MetadataPopulatedLayoutReview";
import type { useLayoutReplacementRequest } from "./LayoutReplacementRequest";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";

type Dimension = {
  dimension_id: string;
  name: string;
};
const emptyMappingMember: LayoutMemberDraft = { memberId: "", name: "" };

export function MetadataDimensionCreate({
  app,
  catalog,
  dimensions,
  metadataRevision,
  open,
  replacement,
  disabled = false,
  onClose,
  onCreated,
  onCreationRecorded,
  onResumeDraft,
  onRequestActiveChange,
  onRefreshCatalog,
}: {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  dimensions: Dimension[];
  metadataRevision: number | null;
  open: boolean;
  replacement: ReturnType<typeof useLayoutReplacementRequest>;
  disabled?: boolean;
  onClose: () => void;
  onResumeDraft?: () => void;
  onRequestActiveChange?: (active: boolean) => void;
  onCreated: () => Promise<void>;
  onCreationRecorded?: (
    dimension: { id: string; name: string },
    focus: boolean,
  ) => void;
  onRefreshCatalog?: (signal?: AbortSignal) => Promise<ApplicationCatalog>;
}) {
  const mutationIntentKey = useStableMutationIntentKey("dimension-grid-ui");
  const owner = JSON.stringify([
    app?.workspaceId,
    app?.applicationId,
    catalog?.applicationAccess.issuer,
    catalog?.applicationAccess.subjectId,
  ]);
  const currentOwner = useRef(owner);
  currentOwner.current = owner;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [dimensionId, setDimensionId] = useState("");
  const [name, setName] = useState("");
  const [modelRole, setModelRole] = useState("Custom");
  const [shortDescription, setShortDescription] = useState("");
  const [semanticDescription, setSemanticDescription] = useState("");
  const [mappingMember, setMappingMember] = useState(emptyMappingMember);
  const [draftRevision, setDraftRevision] = useState(metadataRevision);

  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  useLayoutEffect(() => {
    reset();
  }, [owner]);
  const actorId = catalog?.applicationAccess.subjectId;
  const workPanel = useRef<HTMLElement>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const createHeading = useRef<HTMLHeadingElement>(null);
  const createAction = useRef<HTMLButtonElement>(null);
  const draft = {
    dimensionId,
    name,
    modelRole,
    shortDescription,
    semanticDescription,
    mappingMember,
    draftRevision,
  };
  const recovery = useMetadataCreationRecovery<{
    actorId: string;
    metadataRevision: number;
    draft: typeof draft;
    focusAfterCreate: boolean;
  }>(app, catalog, owner, "dimension", (details) => {
    if (!mounted.current || currentOwner.current !== owner) return;
    const focus =
      details.focusAfterCreate &&
      (document.activeElement === document.body ||
        Boolean(workPanel.current?.contains(document.activeElement)));
    reset();
    onCreationRecorded?.(
      { id: details.draft.dimensionId, name: details.draft.name },
      focus,
    );
    onClose();
    void onCreated().catch((reason) => {
      if (mounted.current && currentOwner.current === owner)
        setError(
          `The dimension was created, but its updated list could not be read. ${reason instanceof Error ? reason.message : ""}`,
        );
    });
  });
  const busy = recovery.busy;
  const creationLocked = recovery.busy || recovery.pending;
  useLayoutEffect(() => {
    onRequestActiveChange?.(creationLocked);
    return () => onRequestActiveChange?.(false);
  }, [creationLocked, onRequestActiveChange]);
  useEffect(() => {
    if (
      recovery.message &&
      !creationLocked &&
      document.activeElement === document.body
    )
      return focusWhenInteractive(createAction.current);
  }, [recovery.message, creationLocked]);
  function resumeCreationDraft() {
    const original = recovery.closeRecovery();
    if (!original) return;
    const saved = original.draft;
    setDimensionId(saved.dimensionId);
    setName(saved.name);
    setModelRole(saved.modelRole);
    setShortDescription(saved.shortDescription);
    setSemanticDescription(saved.semanticDescription);
    setMappingMember(saved.mappingMember);
    setDraftRevision(saved.draftRevision);
    onResumeDraft?.();
  }
  const replacementError = useRef<HTMLParagraphElement>(null);
  const needsLayout = modelRole !== "Currency";
  const inspecting =
    open &&
    !creationLocked &&
    needsLayout &&
    !replacement.busy &&
    !replacement.pending &&
    !replacement.recorded;
  const inspection = useLayoutSource(app, catalog, inspecting);
  const populated = Boolean(inspection.source?.coordinateCount);
  const canCreate =
    !needsLayout ||
    !catalog?.functions[layoutSourceRead] ||
    (inspection.source !== undefined && !populated);
  const dirty = Boolean(
    dimensionId ||
      name ||
      shortDescription ||
      semanticDescription ||
      mappingMember.memberId ||
      mappingMember.name ||
      modelRole !== "Custom",
  );
  const current = draftRevision === metadataRevision;
  const valid = Boolean(
    actorId &&
      metadataRevision !== null &&
      current &&
      validMetadataText(dimensionId) &&
      validMetadataText(name) &&
      validMetadataDescription(shortDescription, 500) &&
      validMetadataDescription(semanticDescription, 10000) &&
      !dimensions.some((dimension) => dimension.dimension_id === dimensionId),
  );

  usePreservedDraft(
    app?.workspaceId || "none",
    app?.applicationId || "none",
    "metadata-dimension-create-grid",
    "Unsaved dimension creation",
    dirty && !recovery.pending && !replacement.recorded,
    draft,
    (saved) => {
      setDimensionId(saved.dimensionId);
      setName(saved.name);
      setModelRole(saved.modelRole);
      setShortDescription(saved.shortDescription);
      setSemanticDescription(saved.semanticDescription);
      setMappingMember(saved.mappingMember ?? emptyMappingMember);
      setDraftRevision(saved.draftRevision);
    },
  );

  useEffect(() => {
    if (!dirty) setDraftRevision(metadataRevision);
  }, [metadataRevision, open]);
  useEffect(() => {
    if (replacement.recorded) reset();
  }, [replacement.recorded, metadataRevision]);
  useLayoutEffect(() => {
    if (replacement.message) replacementError.current?.focus();
  }, [replacement.message, replacement.busy, replacement.pending]);
  useLayoutEffect(() => {
    if (open && firstField.current) {
      firstField.current.focus({ preventScroll: true });
      createHeading.current?.scrollIntoView?.({ block: "start" });
    }
  }, [open]);

  function change(action: () => void) {
    action();

    setError("");
    recovery.clearRefusal();
  }

  function reset() {
    setDimensionId("");
    setName("");
    setModelRole("Custom");
    setShortDescription("");
    setSemanticDescription("");
    setMappingMember(emptyMappingMember);
    setDraftRevision(metadataRevision);

    setError("");
  }

  async function create() {
    if (
      !app ||
      !actorId ||
      creationLocked ||
      !catalog?.functions["metadata.dimension.create"] ||
      !canCreate ||
      disabled ||
      busy ||
      !valid ||
      metadataRevision === null
    )
      return;
    const args = {
      dimensionId,
      name,
      modelRole,
      shortDescription,
      detailedDescription: semanticDescription,
      expectedMetadataRevision: metadataRevision,
    };
    const focusAfterCreate = Boolean(
      workPanel.current?.contains(document.activeElement),
    );
    setError("");
    await recovery.submit(
      metadataCreateBody(
        app,
        "dimension",
        args,
        mutationIntentKey({
          workspaceId: app.workspaceId,
          applicationId: app.applicationId,
          functionName: "metadata.dimension.create",
          args,
        }),
      ),
      { actorId, metadataRevision, draft, focusAfterCreate },
    );
  }

  async function refreshLayout() {
    setRefreshing(true);

    setError("");
    try {
      await onRefreshCatalog?.();
      await onCreated();
      inspection.refresh();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not refresh the layout.",
      );
    } finally {
      setRefreshing(false);
    }
  }

  // The workspace keeps recorded operation status outside its reloadable list.
  if (replacement.busy || replacement.pending || replacement.recorded)
    return null;

  if (!open && !creationLocked) return null;
  if (creationLocked)
    return (
      <section
        className="metadata-dimension-create"
        aria-label="New dimension work"
        ref={workPanel}
      >
        <MetadataReceiptRecovery
          object="dimension creation"
          target={
            recovery.review
              ? {
                  name: recovery.review.draft.name,
                  id: recovery.review.draft.dimensionId,
                }
              : null
          }
          recovery={recovery}
          onClose={resumeCreationDraft}
        />
      </section>
    );

  return (
    <section
      className="metadata-dimension-create"
      aria-label="New dimension work"
      ref={workPanel}
    >
      <MetadataReceiptRecovery
        object="dimension creation"
        recovery={{
          ...recovery,
          message:
            recovery.refusalCode === "POPULATED_AXIS_REBUILD_REQUIRED"
              ? "The model now has data at its current grain. Refresh the layout to map it before adding a dimension."
              : recovery.message,
        }}
        onClose={resumeCreationDraft}
      />
      <h3 ref={createHeading}>New dimension</h3>
      <div className="metadata-dimension-create-fields">
        <label>
          Stable ID
          <MetadataTextInput
            ref={firstField}
            aria-label="New dimension stable ID"
            limit={200}
            placeholder="Stable ID"
            value={dimensionId}
            onValueChange={(value) => change(() => setDimensionId(value))}
          />
        </label>
        <label>
          Display name
          <MetadataTextInput
            aria-label="New dimension name"
            limit={200}
            placeholder="Display name"
            value={name}
            onValueChange={(value) => change(() => setName(value))}
          />
        </label>
        <label>
          Model role
          <select
            aria-label="New dimension model role"
            value={modelRole}
            onChange={(event) => change(() => setModelRole(event.target.value))}
          >
            {metadataModelRoles.map((role) => (
              <option key={role}>{role}</option>
            ))}
          </select>
        </label>
        <label className="metadata-dimension-description">
          Short description
          <MetadataTextArea
            rows={2}
            aria-label="New dimension short description"
            limit={500}
            placeholder="Optional description"
            value={shortDescription}
            onValueChange={(value) => change(() => setShortDescription(value))}
          />
        </label>
      </div>
      <p className="metadata-dimension-create-state">
        Draft · Creates an active dimension
      </p>
      {!current && metadataRevision !== null && (
        <div className="inline-error" role="status">
          Metadata changed while this dimension was being drafted.
          <button
            type="button"
            onClick={() => {
              setDraftRevision(metadataRevision);
            }}
          >
            Update draft to current model
          </button>
        </div>
      )}
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      <label className="metadata-inline-semantic">
        Semantic description
        <MetadataTextArea
          aria-label="New dimension semantic description"
          limit={10000}
          placeholder="Optional business meaning"
          value={semanticDescription}
          onValueChange={(value) => change(() => setSemanticDescription(value))}
        />
      </label>
      {inspection.checking && <p role="status">Checking the current layout…</p>}
      {inspection.error && (
        <p className="inline-error" role="alert">
          {inspection.error}
        </p>
      )}
      {replacement.message && (
        <p
          ref={replacementError}
          tabIndex={-1}
          className="inline-error"
          role="alert"
        >
          {replacement.message}
        </p>
      )}
      {populated && modelRole !== "Custom" && (
        <p>
          This model already has data. A new axis for that data must use the
          Custom role.
        </p>
      )}
      {app &&
        populated &&
        modelRole === "Custom" &&
        inspection.source &&
        !refreshing && (
          <MetadataPopulatedLayoutReview
            app={app}
            source={inspection.source}
            dimension={{
              dimensionId,
              name,
              shortDescription,
              detailedDescription: semanticDescription,
            }}
            member={mappingMember}
            onMemberChange={setMappingMember}
            canPreview={
              valid &&
              !disabled &&
              Boolean(catalog?.functions[layoutPreviewRead])
            }
            canReviewDependencies={Boolean(
              catalog?.functions[layoutDependencyReview],
            )}
            onRequestReplacement={
              replacement.canSubmit
                ? (intent) => void replacement.submit(intent)
                : undefined
            }
          />
        )}
      <div className="metadata-create-actions">
        {canCreate && (
          <>
            <button
              type="button"
              ref={createAction}
              disabled={!valid || busy || disabled || refreshing}
              onClick={() => void create()}
            >
              Create dimension
            </button>
          </>
        )}
        {needsLayout && catalog?.functions[layoutSourceRead] != null && (
          <button
            type="button"
            className="secondary"
            disabled={refreshing || busy}
            onClick={() => void refreshLayout()}
          >
            Refresh layout
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy || refreshing}
          onClick={() => {
            if (!dirty || window.confirm("Discard this new dimension?")) {
              reset();
              onClose();
            }
          }}
        >
          Cancel dimension
        </button>
      </div>
    </section>
  );
}
