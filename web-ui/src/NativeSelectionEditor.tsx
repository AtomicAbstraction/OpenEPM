import { useEffect, useId, useRef, useState } from "react";
import { EditorActions, revealEditorFocus } from "./EditorActions";
import { ApiError, readProgram } from "./api";
import { authoringContextKey } from "./python-authoring";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  collectCapabilityAttributeDefinitions,
  collectCapabilityDimensions,
  type MetadataDimension,
} from "./metadata-data";
import {
  collectMetadataHierarchies,
  type MetadataHierarchy,
} from "./metadata-hierarchies";
import { useUnsavedWork } from "./unsaved-work";
import { parseParameterJson } from "./exact-parameters";
import { MemberListComposer } from "./MemberListComposer";
import type { ListAttribute } from "./MemberListExpressionFields";
import {
  validEditorFields,
  canComposeExpression,
  canComposeInputs,
  expressionObject,
  newSavedExpression,
  type SavedExpression,
  type ListInput,
} from "./member-list-composition";

export type SelectionDefinition = {
  format: "openepm-member-list-v1";
  listId: string;
  dimensionId: string;
  name: string;
  parameters: unknown[];
  expression: SavedExpression;
};
export function NativeSelectionEditor({
  app,
  catalog,
  initial,
  initialDimensionId = "",
  current,
  contextError = "",
  onRefreshCatalog,
  busy,
  onSave,
  onDirtyChange,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  initial?: Record<string, unknown> | null;
  initialDimensionId?: string;
  current: boolean;
  contextError?: string;
  onRefreshCatalog?: (
    signal?: AbortSignal,
    background?: boolean,
  ) => Promise<ApplicationCatalog>;
  busy: boolean;
  onSave: (definition: SelectionDefinition) => Promise<void | false>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const root = useRef<HTMLElement>(null);
  const id = useId();
  const [listId, setListId] = useState(String(initial?.listId ?? ""));
  const [name, setName] = useState(String(initial?.name ?? ""));
  const [dimensionId, setDimensionId] = useState(
    String(initial?.dimensionId ?? initialDimensionId),
  );
  const [expression, setExpression] = useState<SavedExpression>(
    expressionObject(initial?.expression)
      ? initial.expression
      : newSavedExpression("explicit"),
  );
  const [parameters, setParameters] = useState<unknown[]>(
    Array.isArray(initial?.parameters) ? initial.parameters : [],
  );
  const [advanced, setAdvanced] = useState(
    Boolean(initial) &&
      (!canComposeExpression(initial?.expression) ||
        !canComposeInputs(initial?.parameters)),
  );
  const [expressionJson, setExpressionJson] = useState(
    JSON.stringify(
      initial?.expression ?? newSavedExpression("explicit"),
      null,
      2,
    ),
  );
  const [parametersJson, setParametersJson] = useState(
    JSON.stringify(initial?.parameters ?? [], null, 2),
  );
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [dimensions, setDimensions] = useState<MetadataDimension[]>([]);
  const [hierarchies, setHierarchies] = useState<MetadataHierarchy[]>([]);
  const [attributes, setAttributes] = useState<ListAttribute[]>([]);
  const [metadataError, setMetadataError] = useState("");
  const metadataContext = authoringContextKey(app, catalog);
  const dimensionReadOwner = JSON.stringify([
    metadataContext,
    Boolean(catalog.functions["metadata.dimension.list"]),
  ]);
  const selectionReadOwner = JSON.stringify([
    metadataContext,
    dimensionId,
    Boolean(catalog.functions["metadata.hierarchy.list"]),
    Boolean(catalog.functions["metadata.attribute-definition.list"]),
  ]);
  const [completedDimensionRead, setCompletedDimensionRead] = useState("");
  const [completedSelectionRead, setCompletedSelectionRead] = useState("");
  const metadataChecking = Boolean(
    current &&
      ((catalog.functions["metadata.dimension.list"] &&
        completedDimensionRead !== dimensionReadOwner) ||
        (dimensionId &&
          (catalog.functions["metadata.hierarchy.list"] ||
            catalog.functions["metadata.attribute-definition.list"]) &&
          completedSelectionRead !== selectionReadOwner)),
  );
  const contextRefresh = useRef<{
    context: string;
    controller: AbortController;
  } | null>(null);
  const [staleMetadata, setStaleMetadata] = useState<{
    context: string;
    phase: "loading" | "failed";
  } | null>(null);
  const currentStaleMetadata =
    staleMetadata?.context === metadataContext ? staleMetadata : null;
  const generation = useRef(0);
  const disabled =
    busy || !current || !catalog.functions["metadata.member_list.save"];
  const saveDisabled =
    disabled || metadataChecking || Boolean(currentStaleMetadata);
  useEffect(
    () => () => {
      if (contextRefresh.current?.context === metadataContext)
        contextRefresh.current.controller.abort();
    },
    [metadataContext],
  );
  async function refreshMetadataContext(retry = false) {
    if (!retry && contextRefresh.current?.context === metadataContext) return;
    contextRefresh.current?.controller.abort();
    const request = {
      context: metadataContext,
      controller: new AbortController(),
    };
    contextRefresh.current = request;
    setMetadataError("");
    setStaleMetadata({
      context: metadataContext,
      phase: onRefreshCatalog ? "loading" : "failed",
    });
    if (!onRefreshCatalog) return;
    try {
      // Only the application's catalogue publisher may establish new pins.
      // Keep this read independent of the selected dimension's read lifetime.
      const fresh = await onRefreshCatalog(request.controller.signal, true);
      if (
        request.controller.signal.aborted ||
        contextRefresh.current !== request
      )
        return;
      if (authoringContextKey(app, fresh) === metadataContext)
        setStaleMetadata({ context: metadataContext, phase: "failed" });
    } catch {
      if (
        !request.controller.signal.aborted &&
        contextRefresh.current === request
      )
        setStaleMetadata({ context: metadataContext, phase: "failed" });
    }
  }
  function metadataReadFailed(reason: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    if (
      reason instanceof ApiError &&
      /STALE|IDENTITY_CHANGED/.test(reason.code)
    ) {
      void refreshMetadataContext();
    } else {
      setMetadataError(
        reason instanceof Error ? reason.message : String(reason),
      );
    }
  }
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useUnsavedWork("native-selection-definition", "Unsaved member list", dirty);
  useEffect(() => {
    const abort = new AbortController();
    setDimensions([]);
    setCompletedDimensionRead("");
    if (current && catalog.functions["metadata.dimension.list"]) {
      void collectCapabilityDimensions((args) =>
        readProgram(
          app,
          "metadata.dimension.list",
          { ...args, expectedMetadataRevision: catalog.revisions.metadata },
          abort.signal,
        ),
      )
        .then((result) => {
          if (abort.signal.aborted) return;
          if (result.finalPage.metadataRevision !== catalog.revisions.metadata)
            throw new ApiError(409, "STALE_METADATA_REVISION");
          setDimensions(result.rows.filter((row) => row.status === "Active"));
        })
        .catch((reason) => metadataReadFailed(reason, abort.signal))
        .finally(() => {
          if (!abort.signal.aborted)
            setCompletedDimensionRead(dimensionReadOwner);
        });
    }
    return () => abort.abort();
  }, [dimensionReadOwner, current]);
  useEffect(() => {
    const abort = new AbortController();
    const reading = ++generation.current;
    setHierarchies([]);
    setAttributes([]);
    setCompletedSelectionRead("");
    setMetadataError("");
    if (!dimensionId || !current) return () => abort.abort();
    const load = async () => {
      if (catalog.functions["metadata.hierarchy.list"]) {
        const result = await collectMetadataHierarchies(
          dimensionId,
          catalog.revisions.metadata,
          (args) =>
            readProgram(app, "metadata.hierarchy.list", args, abort.signal),
        );
        if (!abort.signal.aborted && reading === generation.current)
          setHierarchies(result.rows.filter((row) => row.status === "Active"));
      }
      if (catalog.functions["metadata.attribute-definition.list"]) {
        const result =
          await collectCapabilityAttributeDefinitions<ListAttribute>(
            (continuation) =>
              readProgram(
                app,
                "metadata.attribute-definition.list",
                {
                  scope: "Member",
                  dimensionId,
                  status: "Active",
                  limit: 200,
                  expectedMetadataRevision: catalog.revisions.metadata,
                  ...continuation,
                },
                abort.signal,
              ),
            { expectedMetadataRevision: catalog.revisions.metadata },
          );
        if (!abort.signal.aborted && reading === generation.current)
          setAttributes(result.rows);
      }
    };
    void load()
      .catch((reason) => metadataReadFailed(reason, abort.signal))
      .finally(() => {
        if (!abort.signal.aborted && reading === generation.current)
          setCompletedSelectionRead(selectionReadOwner);
      });
    return () => abort.abort();
  }, [selectionReadOwner, current]);
  function change(value: SavedExpression) {
    setExpression(value);
    setDirty(true);
  }
  function changeInputs(value: ListInput[]) {
    setParameters(value);
    setDirty(true);
  }
  async function save() {
    if (saveDisabled) return;
    setError("");
    if (!validEditorFields(root.current)) return;
    try {
      const selectedExpression: unknown = advanced
        ? parseParameterJson(expressionJson)
        : expression;
      const selectedParameters: unknown = advanced
        ? parseParameterJson(parametersJson)
        : parameters;
      if (!expressionObject(selectedExpression))
        throw new Error("Selection expression must be a JSON object.");
      if (!Array.isArray(selectedParameters))
        throw new Error("Parameter declarations must be a JSON array.");
      if (!listId.trim() || !name.trim() || !dimensionId.trim())
        throw new Error("Provide the selection ID, name and dimension.");
      if (
        selectedExpression.kind === "explicit" &&
        (!Array.isArray(selectedExpression.memberIds) ||
          !selectedExpression.memberIds.length)
      )
        throw new Error("Choose at least one member ID.");
      const acknowledged = await onSave({
        format: "openepm-member-list-v1",
        listId: listId.trim(),
        name: name.trim(),
        dimensionId: dimensionId.trim(),
        parameters: selectedParameters,
        expression: selectedExpression,
      });
      if (acknowledged !== false) setDirty(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Unable to save selection.",
      );
    }
  }
  function toggleJson(next: boolean) {
    if (!validEditorFields(root.current)) return;
    if (next) {
      setExpressionJson(JSON.stringify(expression, null, 2));
      setParametersJson(JSON.stringify(parameters, null, 2));
      setAdvanced(true);
      setError("");
      return;
    }
    try {
      const parsed = parseParameterJson(expressionJson);
      const parsedInputs = parseParameterJson(parametersJson);
      if (!canComposeExpression(parsed) || !canComposeInputs(parsedInputs))
        throw new Error(
          "These criteria cannot be shown in the selection controls. Correct the expression or inputs in JSON before switching.",
        );
      setExpression(parsed);
      setParameters(parsedInputs);
      setAdvanced(false);
      setError("");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Invalid expression.",
      );
    }
  }
  return (
    <section
      ref={root}
      className="member-list-editor editor-action-scope"
      aria-label="Member-list editor"
      onFocusCapture={revealEditorFocus}
    >
      {!initial && (
        <p className="member-list-editor-intro">
          {initialDimensionId
            ? "Name this selection, then choose the members it includes."
            : "Name this selection, choose its dimension, then define the members it includes."}
        </p>
      )}
      {contextError ? (
        <p role="alert">{contextError}</p>
      ) : (
        (!current ||
          (dirty && !catalog.functions["metadata.member_list.save"])) && (
          <p role="status">
            {!catalog.functions["metadata.member_list.save"]
              ? "Your current access does not allow saving member lists. Your unsaved edits are retained."
              : "Application metadata or access changed. Your unsaved edits are retained."}
          </p>
        )
      )}
      {error && <p role="alert">{error}</p>}
      {metadataError && <p role="alert">{metadataError}</p>}
      {metadataChecking && !currentStaleMetadata && (
        <p role="status">Loading selection metadata…</p>
      )}
      {currentStaleMetadata && (
        <div role="status">
          <p>
            {currentStaleMetadata.phase === "loading"
              ? "Updating application metadata…"
              : onRefreshCatalog
                ? "Application metadata could not be updated. Try again before saving."
                : "Application metadata changed. Reopen this editor before saving."}
          </p>
          {currentStaleMetadata.phase === "failed" && onRefreshCatalog && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void refreshMetadataContext(true)}
            >
              Retry metadata update
            </button>
          )}
        </div>
      )}
      <fieldset disabled={disabled}>
        <div className="member-list-identity-grid">
          <label>
            Member list name
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setDirty(true);
              }}
            />
          </label>
          <label>
            Member list ID
            <input
              value={listId}
              readOnly={Boolean(initial)}
              onChange={(event) => {
                setListId(event.target.value);
                setDirty(true);
              }}
            />
          </label>
        </div>
        <section
          className="member-list-selection"
          aria-label="Selection criteria"
        >
          <div className="member-list-selection-heading">
            <h4>Selection</h4>
            <label>
              Dimension
              <input
                list={`${id}-dimensions`}
                value={dimensionId}
                readOnly={Boolean(initial)}
                onChange={(event) => {
                  setDimensionId(event.target.value);
                  setDirty(true);
                }}
              />
            </label>
          </div>
          <datalist id={`${id}-dimensions`}>
            {dimensions.map((dimension) => (
              <option
                key={dimension.dimension_id}
                value={dimension.dimension_id}
              >
                {dimension.name}
              </option>
            ))}
          </datalist>
          {!advanced && (
            <MemberListComposer
              enabled={!disabled}
              app={app}
              catalog={catalog}
              dimensionId={dimensionId}
              dimensionName={
                dimensions.find((item) => item.dimension_id === dimensionId)
                  ?.name || dimensionId
              }
              expression={expression}
              inputs={parameters as ListInput[]}
              hierarchies={hierarchies}
              attributes={attributes}
              onChange={change}
              onInputsChange={changeInputs}
              onDraftChange={() => setDirty(true)}
            />
          )}
        </section>
        <details
          className="member-list-disclosure"
          open={advanced || undefined}
        >
          <summary>Expression and inputs as JSON</summary>
          <label>
            <input
              type="checkbox"
              checked={advanced}
              onChange={(event) => toggleJson(event.target.checked)}
            />
            Edit expression JSON
          </label>
          {advanced ? (
            <>
              <label>
                Selection expression JSON
                <textarea
                  rows={12}
                  value={expressionJson}
                  onChange={(event) => {
                    setExpressionJson(event.target.value);
                    setDirty(true);
                  }}
                />
              </label>
              <label>
                Parameter declarations JSON
                <textarea
                  rows={4}
                  value={parametersJson}
                  onChange={(event) => {
                    setParametersJson(event.target.value);
                    setDirty(true);
                  }}
                />
              </label>
            </>
          ) : (
            <pre>{JSON.stringify({ expression, parameters }, null, 2)}</pre>
          )}
        </details>
      </fieldset>
      <EditorActions>
        <button
          className="member-list-save"
          disabled={saveDisabled}
          onClick={() => void save()}
        >
          Save member list
        </button>
      </EditorActions>
    </section>
  );
}
