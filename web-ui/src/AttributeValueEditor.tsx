import {
  AttributeTextChoices,
  allowedAttributeTextValues,
} from "./AttributeTextChoices";
import {
  AttributeSaveRecovery,
  attributeChange,
  useAttributeRecovery,
} from "./attribute-recovery";
import {
  attributeDraftValidationError,
  parseAttributeValue,
} from "./attribute-value";
import { editTextareaText, textareaText } from "./metadata-text";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { readProgram } from "./api";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import { collectAllContinuations } from "./continuation";
import { memberListArguments } from "./metadata-data";

type AttributeScope = "Dimension" | "Member" | "Relationship";
type ObjectOption = { id: string; name: string };
type ValueReadback = {
  objectId: string;
  present: boolean;
  value: unknown;
  metadataRevision: number;
};
type AttributeDefinition = {
  attribute_id: string;
  display_name: string;
  value_type: "Text" | "Decimal" | "Boolean" | "MemberReference";
  status: "Active" | "Inactive";
  validation_constraints?: Record<string, unknown>;
};

type MemberObjectPage = {
  rows: Array<{ member_id: string; name: string }>;
  nextAfterMemberId: string | null;
  nextPageToken?: string | null;
  metadataRevision: number;
};

type RelationshipObjectPage = {
  rows: Array<{ relationship_id: string }>;
  nextCursor: string | null;
  metadataRevision: number;
};

export function collectAttributeMemberObjects(
  dimensionId: string,
  expectedRevision: number,
  readPage: (arguments_: Record<string, unknown>) => Promise<MemberObjectPage>,
) {
  let token: string | null | undefined;
  return collectAllContinuations<
    MemberObjectPage,
    MemberObjectPage["rows"][number]
  >({
    label: "Attribute member objects",
    readPage: async (cursor) => {
      const page = await readPage(
        memberListArguments(
          dimensionId,
          cursor,
          cursor ? expectedRevision : undefined,
          token,
        ),
      );
      token = page.nextPageToken;
      return page;
    },
    rows: (page) => page.rows,
    nextCursor: (page) => page.nextAfterMemberId,
    rowIdentity: (row) => row.member_id,
    consistencyIdentity: (page) => {
      if (page.metadataRevision !== expectedRevision)
        throw new Error("Metadata changed while reading attribute objects.");
      return page.metadataRevision;
    },
  });
}

export function collectAttributeRelationshipObjects(
  dimensionId: string,
  expectedRevision: number,
  readPage: (
    arguments_: Record<string, unknown>,
  ) => Promise<RelationshipObjectPage>,
) {
  return collectAllContinuations<
    RelationshipObjectPage,
    RelationshipObjectPage["rows"][number]
  >({
    label: "Attribute relationship objects",
    readPage: (cursor) =>
      readPage(cursor ? { cursor } : { dimension: dimensionId, limit: 100 }),
    rows: (page) => page.rows,
    nextCursor: (page) => page.nextCursor,
    rowIdentity: (row) => row.relationship_id,
    consistencyIdentity: (page) => {
      if (page.metadataRevision !== expectedRevision)
        throw new Error("Metadata changed while reading attribute objects.");
      return page.metadataRevision;
    },
  });
}

function displayValue(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

type AttributeValueEditorProps = {
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  scope: AttributeScope;
  dimensionId: string;
  definitions: AttributeDefinition[];
  dimensions: { dimension_id: string; name: string; status: string }[];
  definitionRevision: number | null;
  onChanged: () => Promise<void>;
  showEditor?: boolean;
};

export function AttributeValueEditor(props: AttributeValueEditorProps) {
  const owner = JSON.stringify([
    props.app?.workspaceId,
    props.app?.applicationId,
    props.catalog?.applicationAccess.issuer,
    props.catalog?.applicationAccess.subjectId,
    props.scope,
    props.dimensionId,
  ]);
  return <AttributeValueWorkspace key={owner} {...props} />;
}

function AttributeValueWorkspace({
  app,
  catalog,
  scope,
  dimensionId,
  definitions,
  dimensions,
  definitionRevision,
  onChanged,
  showEditor = true,
}: AttributeValueEditorProps) {
  const canRead = Boolean(catalog?.functions["metadata.attribute-value.read"]);
  const canWrite = Boolean(catalog?.functions["metadata.attribute-value.set"]);
  const [objects, setObjects] = useState<ObjectOption[]>([]);
  const [objectId, setObjectId] = useState("");
  const [attributeId, setAttributeId] = useState("");
  const [readback, setReadback] = useState<ValueReadback | null>(null);
  const [draft, setDraft] = useState("");
  const [draftTouched, setDraftTouched] = useState(false);
  const [clear, setClear] = useState(false);
  const [validationAttempted, setValidationAttempted] = useState(false);
  const valueControl = useRef<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null
  >(null);
  const inputHelpId = useId();

  const [readingObjects, setReadingObjects] = useState(false);
  const [readingValue, setReadingValue] = useState(false);
  const [objectsAt, setObjectsAt] = useState("");
  const [valueAt, setValueAt] = useState("");
  const [readDefinition, setReadDefinition] =
    useState<AttributeDefinition | null>(null);
  const objectsRequest = useRef<AbortController | null>(null);
  const valueRequest = useRef<AbortController | null>(null);
  const active = useRef(true);
  const authority = JSON.stringify([
    catalog?.applicationAccess.role,
    catalog?.accessContext,
    catalog?.revisions.security,
    catalog?.revisions.capability,
    canRead,
    canWrite,
  ]);
  const collectionKey = JSON.stringify([
    authority,
    definitionRevision,
    scope === "Dimension"
      ? dimensions.map((item) => [item.dimension_id, item.name, item.status])
      : null,
  ]);
  const valueKey = JSON.stringify([collectionKey, objectId, attributeId]);
  const current = useRef({ collectionKey, valueKey });
  current.current = { collectionKey, valueKey };
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const activeDefinitions = useMemo(
    () => definitions.filter((definition) => definition.status === "Active"),
    [definitions],
  );
  const definition = activeDefinitions.find(
    (item) => item.attribute_id === attributeId,
  );

  const displayDefinition =
    draftTouched && readDefinition
      ? readDefinition
      : definition || readDefinition;
  const stale = Boolean(readback && valueAt !== valueKey);
  const validationError =
    validationAttempted && displayDefinition
      ? attributeDraftValidationError(displayDefinition, draft, clear)
      : null;
  const constraints = displayDefinition?.validation_constraints || {};
  const inputHelp =
    displayDefinition?.value_type === "Decimal"
      ? [
          "Use a decimal without exponent notation.",
          typeof constraints.minimum === "string"
            ? `Minimum ${constraints.minimum}.`
            : "",
          typeof constraints.maximum === "string"
            ? `Maximum ${constraints.maximum}.`
            : "",
        ]
          .filter(Boolean)
          .join(" ")
      : displayDefinition?.value_type === "Text" &&
          typeof constraints.maximumLength === "number"
        ? `Maximum ${constraints.maximumLength} characters.`
        : displayDefinition?.value_type === "MemberReference"
          ? "Enter a stable member ID."
          : "";
  const inputFeedback = {
    ref: (
      element:
        | HTMLInputElement
        | HTMLTextAreaElement
        | HTMLSelectElement
        | null,
    ) => {
      valueControl.current = element;
    },
    "aria-describedby":
      [
        inputHelp ? inputHelpId : "",
        validationError ? `${inputHelpId}-error` : "",
      ]
        .filter(Boolean)
        .join(" ") || undefined,
    "aria-invalid": validationError ? true : undefined,
  };
  const recovery = useAttributeRecovery(
    app,
    catalog,
    collectionKey,
    `attribute-value-save:${scope}:${dimensionId}`,
    () => {
      setDraftTouched(false);
      setValidationAttempted(false);
      setResult("The attribute value was saved.");
      void onChanged().catch(() => {
        if (active.current)
          setError(
            "The save was confirmed. Refresh the value to read its current state.",
          );
      });
    },
  );
  const mutating = recovery.busy || recovery.pending;
  const draftMemory = usePreservedDraft(
    app?.workspaceId || "",
    app?.applicationId || "",
    `attribute-value-draft:${scope}:${dimensionId}`,
    "Unsaved metadata attribute value",
    Boolean(readback && draftTouched),
    {
      objectId,
      attributeId,
      readback,
      draft,
      draftTouched,
      clear,
      validationAttempted,
      readDefinition,
      valueAt,
    },
    (saved) => {
      setObjectId(saved.objectId);
      setAttributeId(saved.attributeId);
      setReadback(saved.readback);
      setDraft(saved.draft);
      setDraftTouched(saved.draftTouched);
      setClear(saved.clear);
      setValidationAttempted(Boolean(saved.validationAttempted));
      setReadDefinition(saved.readDefinition);
      setValueAt(saved.valueAt);
    },
  );
  const busy = !draftMemory.ready || readingObjects || readingValue || mutating;

  useEffect(() => {
    let frame: number | undefined;
    const viewport = window.visualViewport;
    const revealFocusedValue = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const field = valueControl.current;
        if (!field || document.activeElement !== field) return;
        const bounds = field.getBoundingClientRect();
        const top = viewport?.offsetTop || 0;
        const bottom = top + (viewport?.height || window.innerHeight);
        if (bounds.top < top || bounds.bottom > bottom)
          field.scrollIntoView({ block: "center", inline: "nearest" });
      });
    };
    window.addEventListener("resize", revealFocusedValue);
    viewport?.addEventListener("resize", revealFocusedValue);
    return () => {
      window.removeEventListener("resize", revealFocusedValue);
      viewport?.removeEventListener("resize", revealFocusedValue);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, []);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      objectsRequest.current?.abort();
      valueRequest.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!draftTouched)
      setAttributeId((current) =>
        activeDefinitions.some((item) => item.attribute_id === current)
          ? current
          : activeDefinitions[0]?.attribute_id || "",
      );
  }, [activeDefinitions]);

  useEffect(() => {
    objectsRequest.current?.abort();
    valueRequest.current?.abort();
    setReadingValue(false);

    // Restore a retained edit before reads decide whether to replace its value.
    if (!draftMemory.ready) return;

    if (!showEditor) {
      setReadingObjects(false);
      return;
    }
    if (!canRead) {
      setObjects([]);
      setReadback(null);
      setDraft("");
      setDraftTouched(false);
      return;
    }
    if (app && definitionRevision !== null && objectsAt !== collectionKey)
      void readObjects();
    return () => objectsRequest.current?.abort();
  }, [collectionKey, showEditor, draftMemory.ready]);

  useEffect(() => {
    valueRequest.current?.abort();
    setReadingValue(false);

    if (
      showEditor &&
      draftMemory.ready &&
      canRead &&
      objectsAt === collectionKey &&
      objectId &&
      attributeId &&
      definition &&
      objects.some((item) => item.id === objectId) &&
      !draftTouched &&
      valueAt !== valueKey
    )
      void readValue();
    return () => valueRequest.current?.abort();
  }, [valueKey, objectsAt, showEditor, draftMemory.ready]);

  function choose(kind: "object" | "attribute", value: string) {
    if (
      draftTouched &&
      !window.confirm(
        "Discard this unsaved attribute value and change selection?",
      )
    )
      return;
    valueRequest.current?.abort();
    setReadback(null);
    setReadDefinition(null);
    setDraft("");
    setDraftTouched(false);
    setClear(false);
    setValidationAttempted(false);

    setResult("");
    setError("");
    if (kind === "object") setObjectId(value);
    else setAttributeId(value);
  }

  function contextArguments() {
    return scope === "Dimension" ? { scope } : { scope, dimensionId };
  }

  async function readObjects() {
    if (!draftMemory.ready || !app || definitionRevision === null) return;
    objectsRequest.current?.abort();
    const request = new AbortController();
    objectsRequest.current = request;
    const owns = () =>
      active.current &&
      !request.signal.aborted &&
      objectsRequest.current === request &&
      current.current.collectionKey === collectionKey;
    setReadingObjects(true);
    setError("");
    try {
      const appScope = {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
      };
      let found: ObjectOption[] = [];
      if (scope === "Dimension") {
        found = dimensions
          .filter((item) => item.status === "Active")
          .map((item) => ({ id: item.dimension_id, name: item.name }));
      } else if (scope === "Member") {
        const collected = await collectAttributeMemberObjects(
          dimensionId,
          definitionRevision,
          (arguments_) =>
            readProgram(
              appScope,
              "metadata.member.list",
              arguments_,
              request.signal,
            ),
        );
        found = collected.rows.map((row) => ({
          id: row.member_id,
          name: row.name,
        }));
      } else {
        const collected = await collectAttributeRelationshipObjects(
          dimensionId,
          definitionRevision,
          (arguments_) =>
            readProgram(
              appScope,
              "metadata.relationship.list",
              arguments_,
              request.signal,
            ),
        );
        found = collected.rows.map((row) => ({
          id: row.relationship_id,
          name: row.relationship_id,
        }));
      }
      if (!owns()) return;
      setObjects(found);
      setObjectsAt(collectionKey);
      if (!draftTouched)
        setObjectId((current) =>
          found.some((item) => item.id === current)
            ? current
            : found[0]?.id || "",
        );
    } catch (reason) {
      if (!owns()) return;
      setObjects([]);
      setObjectId("");
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read attribute objects",
      );
    } finally {
      if (objectsRequest.current === request) {
        objectsRequest.current = null;
        if (active.current) setReadingObjects(false);
      }
    }
  }

  async function readValue(preserveDraft = draftTouched) {
    if (
      !draftMemory.ready ||
      !app ||
      !objectId ||
      !attributeId ||
      !definition ||
      !canRead ||
      objectsAt !== collectionKey ||
      !objects.some((item) => item.id === objectId)
    )
      return;
    valueRequest.current?.abort();
    const request = new AbortController();
    valueRequest.current = request;
    const owns = () =>
      active.current &&
      !request.signal.aborted &&
      valueRequest.current === request &&
      current.current.valueKey === valueKey;
    setReadingValue(true);
    setError("");
    setResult("");

    try {
      const value = await readProgram<ValueReadback>(
        { workspaceId: app.workspaceId, applicationId: app.applicationId },
        "metadata.attribute-value.read",
        { ...contextArguments(), attributeId, objectId },
        request.signal,
      );
      if (!owns()) return;
      if (value.objectId !== objectId)
        throw new Error(
          "The attribute value does not match the selected object.",
        );
      if (value.metadataRevision !== definitionRevision)
        throw new Error("Metadata changed while reading the attribute value.");
      setReadback(value);
      setReadDefinition(definition);
      setValueAt(valueKey);
      if (!preserveDraft) {
        setDraft(displayValue(value.value));
        setDraftTouched(false);
        setClear(false);
        setValidationAttempted(false);
      }
    } catch (reason) {
      if (!owns()) return;
      if (!preserveDraft) {
        setReadback(null);
        setDraft("");
      }
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to read the attribute value",
      );
    } finally {
      if (valueRequest.current === request) {
        valueRequest.current = null;
        if (active.current) setReadingValue(false);
      }
    }
  }

  function parsedValue() {
    if (!definition) throw new Error("Select an active attribute definition.");
    return parseAttributeValue(definition.value_type, draft, clear);
  }

  function canAttemptSave() {
    return Boolean(
      readback &&
        !stale &&
        !error &&
        definition &&
        objectsAt === collectionKey &&
        objects.some((item) => item.id === objectId),
    );
  }

  async function save() {
    if (
      !app ||
      !readback ||
      !canWrite ||
      busy ||
      !canAttemptSave() ||
      !definition
    )
      return;
    setValidationAttempted(true);
    if (attributeDraftValidationError(definition, draft, clear)) {
      valueControl.current?.focus();
      return;
    }
    setError("");
    setResult("");
    const args = {
      ...contextArguments(),
      attributeId,
      objectId,
      value: parsedValue(),
      expectedMetadataRevision: readback.metadataRevision,
    };
    await recovery.submit(
      attributeChange(app, "metadata.attribute-value.set", args),
      {
        kind: "single",
        metadataRevision: readback.metadataRevision,
        commitRevision: catalog?.revisions.commit ?? 0,
      },
    );
  }

  if (!canRead) return null;

  return (
    <section
      className="attribute-value-editor"
      aria-labelledby="attribute-values-heading"
    >
      <div className="metadata-sheet-heading">
        <div>
          <h3 id="attribute-values-heading">{scope} attribute values</h3>
          <p>
            Select an object and active definition. Clear remains distinct from
            an empty Text value.
          </p>
        </div>
        <span>{objects.length} active objects</span>
      </div>
      <AttributeSaveRecovery
        recovery={recovery}
        onClose={() => {
          if (recovery.closeRecovery()) void readValue(true);
        }}
      />
      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}
      <div className="metadata-create-fields">
        <label>
          Object
          <select
            aria-label="Attribute object"
            value={objectId}
            disabled={readingObjects || mutating || objects.length === 0}
            onChange={(event) => choose("object", event.target.value)}
          >
            {objectId && !objects.some((item) => item.id === objectId) && (
              <option value={objectId}>{objectId} (unavailable)</option>
            )}
            {objects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.id})
              </option>
            ))}
          </select>
        </label>
        <label>
          Attribute
          <select
            aria-label="Value attribute"
            value={attributeId}
            disabled={
              readingObjects || mutating || activeDefinitions.length === 0
            }
            onChange={(event) => choose("attribute", event.target.value)}
          >
            {attributeId && !definition && (
              <option value={attributeId}>{attributeId} (unavailable)</option>
            )}
            {activeDefinitions.map((item) => (
              <option key={item.attribute_id} value={item.attribute_id}>
                {item.display_name} ({item.attribute_id})
              </option>
            ))}
          </select>
        </label>
        <button
          disabled={
            busy ||
            !objectId ||
            !attributeId ||
            !definition ||
            objectsAt !== collectionKey ||
            !objects.some((item) => item.id === objectId)
          }
          onClick={() => void readValue()}
        >
          {readingValue
            ? "Reading value…"
            : error
              ? "Retry value read"
              : "Refresh value"}
        </button>
      </div>
      {!activeDefinitions.length && (
        <p role="status">
          No active attribute definition matches the current filters.
        </p>
      )}
      {objectsAt === collectionKey && !readingObjects && !objects.length && (
        <p role="status">
          No active {scope.toLowerCase()} objects are available.
        </p>
      )}
      {stale && draftTouched && (
        <p role="alert">
          The model changed. Your draft is retained. Refresh this value before
          reviewing it again.
        </p>
      )}
      {readback &&
        displayDefinition &&
        (draftTouched || valueAt === valueKey) && (
          <div className="program-inspector">
            <p>
              {readback.present ? "Present" : "Not set"} ·{" "}
              {displayDefinition.value_type}
            </p>
            <label>
              Typed value
              {displayDefinition.value_type === "Boolean" ? (
                <select
                  {...inputFeedback}
                  aria-label="Typed attribute value"
                  value={draft}
                  disabled={clear || busy || !canWrite}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setDraftTouched(true);
                  }}
                >
                  <option value="true">True</option>
                  <option value="false">False</option>
                </select>
              ) : displayDefinition.value_type === "Text" ? (
                <textarea
                  {...inputFeedback}
                  rows={3}
                  aria-label="Typed attribute value"
                  value={textareaText(draft)}
                  disabled={clear || busy}
                  readOnly={!canWrite}
                  onChange={(event) => {
                    setDraft(editTextareaText(draft, event.target.value));
                    setDraftTouched(true);
                  }}
                />
              ) : (
                <input
                  {...inputFeedback}
                  aria-label="Typed attribute value"
                  value={draft}
                  disabled={clear || busy || !canWrite}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setDraftTouched(true);
                  }}
                />
              )}
            </label>
            {inputHelp && (
              <p id={inputHelpId} className="attribute-value-hint">
                {inputHelp}
              </p>
            )}
            {validationError && (
              <p
                id={`${inputHelpId}-error`}
                className="attribute-value-error"
                role="alert"
              >
                {validationError}
              </p>
            )}
            {displayDefinition.value_type === "Text" && (
              <AttributeTextChoices
                choices={allowedAttributeTextValues(displayDefinition)}
                maximumLength={
                  displayDefinition.validation_constraints?.maximumLength
                }
                name={displayDefinition.display_name}
                context={`${scope} · ${objects.find((item) => item.id === objectId)?.name || objectId}`}
                value={
                  clear || (!draftTouched && !readback.present) ? null : draft
                }
                disabled={busy || !canWrite || stale}
                onChange={(value) => {
                  setDraft(value);
                  setClear(false);
                  setDraftTouched(true);
                }}
              />
            )}
            <label className="review-check">
              <input
                type="checkbox"
                checked={clear}
                disabled={busy || !canWrite}
                onChange={(event) => {
                  setClear(event.target.checked);
                  setDraftTouched(true);
                }}
              />
              Clear value (absence)
            </label>
            {canWrite && (
              <div className="reviewed-inline-action">
                <button
                  disabled={busy || !canAttemptSave()}
                  onClick={() => void save()}
                >
                  Save value
                </button>
              </div>
            )}
          </div>
        )}
      {result && <p role="status">{result}</p>}
    </section>
  );
}
