import { MemberListCriteria, MemberListDefinition } from "./MemberListCriteria";
import "./focused-workspaces.css";
import "./member-lists.css";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, readProgram } from "./api";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { useViewMemory } from "./view-memory";
import { PythonDefinitionEditor } from "./PythonDefinitionEditor";
import { isDefinitionSourceBinding } from "./definition-lifecycle";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  NativeSelectionEditor,
  type SelectionDefinition,
} from "./NativeSelectionEditor";
import { useUnsavedWork } from "./unsaved-work";
import { useStableMutationIntentKey } from "./mutation-intent";
import {
  useMemberListRecovery,
  type MemberListChange,
  type MemberListEffect,
  type MemberListRecorded,
} from "./member-list-recovery";
import {
  collectMemberLists,
  checkedMemberListDetail,
  memberListArguments,
  memberListReadInvalidatesCatalogue,
  type MemberListPage,
  type MemberListSummary,
} from "./member-list-data";
export {
  collectMemberLists,
  memberListArguments,
  type MemberListPage,
  type MemberListSummary,
} from "./member-list-data";
import {
  ParameterFields,
  definitionParameterSchema,
  parameterInputError,
} from "./ParameterFields";
import { authoringContextKey } from "./python-authoring";
import { InexactParameterNumber, parseParameterJson } from "./exact-parameters";
import { MemberListResultTable } from "./MemberListInspection";

type MemberListEvaluation = {
  listId: string;
  stateToken: string;
  dimensionId: string;
  memberIds: string[];
  memberCount: number;
  canonicalDigest: string;
  metadataRevision: number;
  status: string;
};

const consumerLabels = {
  list: "Member list",
  rule: "Rule",
  "saved-view": "Saved view",
  schedule: "Schedule",
  workflow: "Workflow",
};

type RetirementConsumer = { kind: keyof typeof consumerLabels; id: string };
type RetirementReview = {
  items: RetirementConsumer[];
  collectionToken: string;
  nextAfter: RetirementConsumer | null;
};
type RetirementCheck =
  | { phase: "reading" }
  | { phase: "failed"; message: string }
  | { phase: "ready"; page: RetirementReview };

function isRetirementConsumer(value: unknown): value is RetirementConsumer {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2)
    return false;
  const { kind, id } = value as Partial<RetirementConsumer>;
  return (
    typeof kind === "string" &&
    Object.hasOwn(consumerLabels, kind) &&
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 300 &&
    id === id.trim()
  );
}

function consumerKey({ kind, id }: RetirementConsumer) {
  return JSON.stringify([kind, id]);
}

function checkedRetirementPage(
  page: RetirementReview | undefined,
  previous: RetirementReview | null,
): RetirementReview {
  if (
    !page ||
    Object.keys(page).length !== 3 ||
    typeof page.collectionToken !== "string" ||
    !/^[0-9a-f]{64}$/.test(page.collectionToken) ||
    !Array.isArray(page.items) ||
    page.items.length > 100 ||
    !page.items.every(isRetirementConsumer) ||
    (page.nextAfter !== null && !isRetirementConsumer(page.nextAfter))
  )
    throw new Error(
      "The dependency review is incomplete. Check dependencies again.",
    );

  const keys = new Set(page.items.map(consumerKey));
  const last = page.items.at(-1);
  if (
    keys.size !== page.items.length ||
    (page.nextAfter &&
      (!last || consumerKey(last) !== consumerKey(page.nextAfter))) ||
    (previous &&
      (!keys.size ||
        previous.collectionToken !== page.collectionToken ||
        previous.items.some((consumer) => keys.has(consumerKey(consumer)))))
  )
    throw new Error("Dependencies changed. Start the review again.");
  return page;
}

const recordedActions = {
  Saved: "saved",
  Published: "activated",
  Inactive: "deactivated",
  Deleted: "deleted",
};

export function parseMemberListJson(
  value: string,
  label: string,
  shape: "object" | "array",
): Record<string, unknown> | unknown[] {
  let parsed: unknown;
  try {
    parsed = parseParameterJson(value);
  } catch (reason) {
    if (reason instanceof InexactParameterNumber) throw reason;
    throw new Error(`${label} must be valid JSON.`);
  }
  if (
    (shape === "object" &&
      (typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed))) ||
    (shape === "array" && !Array.isArray(parsed))
  )
    throw new Error(`${label} must be a JSON ${shape}.`);
  return parsed as Record<string, unknown> | unknown[];
}

export function memberListMutationBody(
  app: ApplicationSummary,
  functionName: string,
  args: Record<string, unknown>,
  idempotencyKey: string,
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    program: {
      languageVersion: 2,
      function: functionName,
      arguments: args,
    },
    idempotencyKey,
    confirmed: true,
  };
}

type MemberListsProps = {
  currentMemberListId?: string;
  onMemberListLocationChange?: (listId?: string, replace?: boolean) => void;
  onReturnToDataView?: () => void;
  filterDimensionId?: string;
  onFilterDimension?: (dimensionId: string) => void;
  embedded?: boolean;
  app?: ApplicationSummary;
  catalog: ApplicationCatalog | null;
  onRequestTransition?: (action: () => void) => void;
  onRefreshCatalog?: (
    signal?: AbortSignal,
    background?: boolean,
  ) => Promise<ApplicationCatalog>;
};
function memberListReadAuthorityKey(
  app: ApplicationSummary,
  catalog: ApplicationCatalog,
) {
  return JSON.stringify([
    outcomeAuthorityKey(app, catalog),
    catalog.applicationAccess.authorizationModel,
    [
      "metadata.member_list.list",
      "metadata.member_list.read",
      "python.program.read",
      "metadata.member_list.evaluate",
      "metadata.member.select",
    ].map((fn) => Boolean(catalog.functions[fn])),
  ]);
}
function memberListContextKey(
  app: ApplicationSummary,
  catalog: ApplicationCatalog,
) {
  return JSON.stringify([
    authoringContextKey(app, catalog),
    memberListReadAuthorityKey(app, catalog),
  ]);
}
export function MemberLists(props: MemberListsProps) {
  const identity = JSON.stringify([
    props.app?.workspaceId,
    props.app?.applicationId,
    props.filterDimensionId || "",
    props.catalog?.applicationAccess.issuer,
    props.catalog?.applicationAccess.subjectId,
  ]);
  return <MemberListsWorkspace key={identity} {...props} />;
}

function MemberListsWorkspace({
  app,
  catalog,
  currentMemberListId,
  onMemberListLocationChange,
  onReturnToDataView,
  embedded = false,
  filterDimensionId = "",
  onFilterDimension,
  onRequestTransition = (action) => action(),
  onRefreshCatalog,
}: MemberListsProps) {
  const identityPrefix = useId();
  const [sourceOpen, setSourceOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const detailFocus = useRef(false);
  const librarySearch = useRef<HTMLInputElement>(null);
  const libraryRows = useRef<HTMLDivElement>(null);
  const libraryReturn = useRef<{
    control: Element | null;
    listId?: string;
  } | null>(null);
  const [items, setItems] = useState<MemberListSummary[]>([]),
    [read, setRead] = useState(false);
  const viewOwner =
    app && catalog ? memberListReadAuthorityKey(app, catalog) : "";
  const [view, setView] = useViewMemory(
    viewOwner,
    JSON.stringify(["member-lists", filterDimensionId]),
    {
      query: "",
      page: 0,
      selectedId: "",
    },
  );
  const { query, page } = view;
  function setQuery(query: string) {
    setView((current) => ({ ...current, query }));
  }
  function setPage(page: number) {
    setView((current) => ({ ...current, page }));
  }
  const [selected, setSelected] = useState<MemberListSummary | null>(null),
    [creating, setCreating] = useState(false);
  const contextKey = app && catalog ? memberListContextKey(app, catalog) : "";
  const previousLocation = useRef<{ context: string; id?: string } | null>(
    null,
  );
  const publishedLocation = useRef<{ context: string; id?: string } | null>(
    null,
  );
  function publishLocation(id?: string, replace = false, context = contextKey) {
    if (!onMemberListLocationChange || id === currentMemberListId) return;
    publishedLocation.current = { context, id };
    onMemberListLocationChange(id, replace);
  }
  const [selectedContextKey, setSelectedContextKey] = useState("");
  const [selectedReadOwner, setSelectedReadOwner] = useState("");
  const [draftDirty, setDraftDirty] = useState(false);
  const [draftEpoch, setDraftEpoch] = useState(0);
  const current = selectedContextKey === contextKey;
  // Keep the editor itself mounted: its unfinished controls may contain input
  // that is not yet representable in the canonical saved definition.
  const retainNativeDraft = Boolean(
    draftDirty &&
      (creating ||
        (editing &&
          selected?.definition &&
          !selected.source &&
          selected.sourceCurrent !== false)),
  );
  const acceptedContext = useRef<string | null>(null);
  const mounted = useRef(true);
  const [metadataRevision, setMetadataRevision] = useState<number | null>(null),
    [policyRevision, setPolicyRevision] = useState<number | null>(null);
  const [evaluationPage, setEvaluationPage] = useState(0);
  const [parameters, setParameters] = useState("{}"),
    [evaluation, setEvaluation] = useState<MemberListEvaluation | null>(null);
  const [parameterDefinitionChanged, setParameterDefinitionChanged] =
    useState(false);
  const [retirementCheck, setRetirementCheck] =
    useState<RetirementCheck | null>(null);
  const retirementReview =
    retirementCheck?.phase === "ready" ? retirementCheck.page : null;
  const retirementRegion = useRef<HTMLElement | null>(null);
  const [reading, setBusy] = useState(false),
    [error, setError] = useState("");
  const [recordedMessage, setRecordedMessage] = useState("");
  const recovery = useMemberListRecovery(
    app,
    catalog,
    contextKey,
    (change, result) => {
      void settleChange(change, result);
    },
  );
  const busy = reading || recovery.busy;
  const effectDisabled = busy || recovery.pending;
  const controller = useRef<AbortController | null>(null);
  const evaluationController = useRef<AbortController | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const catalogueController = useRef<AbortController | null>(null);
  const [readingCatalogue, setReadingCatalogue] = useState(false);
  const refreshingAfterChange = useRef<AbortController | null>(null);
  useUnsavedWork(
    "member-list-evaluation-parameters",
    "Unsubmitted member-list parameters",
    parameters !== "{}" && evaluation === null,
  );
  const mutationKey = useStableMutationIntentKey("member-list-ui");
  const filtered = useMemo(
    () =>
      items.filter(
        (item) =>
          (!filterDimensionId || item.dimensionId === filterDimensionId) &&
          `${item.listId} ${item.name} ${item.dimensionId}`
            .toLowerCase()
            .includes(query.toLowerCase()),
      ),
    [items, query, filterDimensionId],
  );
  const dimensionCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items)
      counts.set(item.dimensionId, (counts.get(item.dimensionId) || 0) + 1);
    if (filterDimensionId && !counts.has(filterDimensionId))
      counts.set(filterDimensionId, 0);
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [items, filterDimensionId]);
  const start = Math.min(
    page * 50,
    Math.max(0, Math.floor((filtered.length - 1) / 50) * 50),
  );
  const canRead = Boolean(catalog?.functions["metadata.member_list.list"]);
  const canReadDetail = Boolean(
    catalog?.functions["metadata.member_list.read"],
  );
  const canCreate = Boolean(catalog?.functions["metadata.member_list.save"]);
  const inspectingDefinition = editing && !canCreate && !draftDirty;
  const retainDefinitionInspection = Boolean(
    selected?.definition &&
      editing &&
      !creating &&
      !recovery.pending &&
      selectedReadOwner === viewOwner &&
      canReadDetail &&
      !selected.source &&
      selected.sourceCurrent !== false,
  );
  const retainEditor = retainNativeDraft || retainDefinitionInspection;
  const retainParameterInputs = Boolean(
    selected &&
      !creating &&
      !recovery.pending &&
      selectedReadOwner === viewOwner &&
      canReadDetail &&
      catalog?.functions["metadata.member_list.evaluate"] &&
      Array.isArray(selected.definition?.parameters) &&
      selected.definition.parameters.length > 0,
  );
  const parameterSchema =
    current || retainParameterInputs
      ? definitionParameterSchema(
          selected?.definition?.parameters,
          selected?.dimensionId,
        )
      : undefined;
  const showActivationNext = Boolean(
    selected &&
      current &&
      !editing &&
      !selected.source &&
      selected.sourceCurrent !== false &&
      selected.valid === true &&
      selected.active !== true &&
      catalog?.functions["metadata.member_list.activate"] &&
      catalog.functions["metadata.member_list.evaluate"],
  );
  const canReviewRetirement = Boolean(
    !recovery.pending &&
      selected &&
      !selected.source &&
      selected.sourceCurrent !== false &&
      current &&
      catalog?.functions["metadata.member_list.delete"] &&
      catalog.functions["metadata.member_list.read"],
  );
  function begin() {
    controller.current?.abort();
    evaluationController.current?.abort();
    setEvaluating(false);
    const next = new AbortController();
    controller.current = next;
    setBusy(true);
    setError("");
    return next;
  }
  function clearSavedSelection(forget = false) {
    evaluationController.current?.abort();
    setEvaluating(false);
    setEditing(false);
    if (forget) setView((current) => ({ ...current, selectedId: "" }));
    setSourceOpen(false);
    setSelected(null);
    setSelectedReadOwner("");
    setEvaluation(null);
    setRetirementCheck(null);
    setParameterDefinitionChanged(false);
    if (!creating) {
      setSelectedContextKey("");
      setDraftDirty(false);
      setParameters("{}");
    }
  }
  function forgetCatalogue(reason: unknown) {
    if (!memberListReadInvalidatesCatalogue(reason)) return;
    setItems([]);
    setRead(false);
    setRecordedMessage("");
    if (
      retainNativeDraft ||
      ((retainParameterInputs || retainDefinitionInspection) &&
        reason instanceof ApiError &&
        ["MEMBER_LIST_READ_STALE", "MEMBER_LIST_LIST_STALE"].includes(
          reason.code,
        ))
    ) {
      evaluationController.current?.abort();
      setEvaluating(false);
      setEvaluation(null);
      setRetirementCheck(null);
      setSelectedContextKey("");
    } else clearSavedSelection(true);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      evaluationController.current?.abort();
      catalogueController.current?.abort();
      acceptedContext.current = null;
    };
  }, []);
  useEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = { context: contextKey, id: currentMemberListId };
    const sameContext = acceptedContext.current === contextKey;
    const changedLocation = Boolean(
      previous && previous.id !== currentMemberListId,
    );
    if (sameContext && !changedLocation) return;
    const published = publishedLocation.current;
    publishedLocation.current = null;
    // Local selection has already checked the exact directory row. Publishing
    // its location must not reread it or discard the local state it owns.
    if (
      sameContext &&
      published?.context === contextKey &&
      published.id === currentMemberListId
    )
      return;
    if (sameContext && changedLocation) {
      if (currentMemberListId && canReadDetail) {
        void open(currentMemberListId, catalog, undefined, true);
      } else {
        closeLocation(false);
        if (currentMemberListId)
          setError(
            "This member list is not available with your current access.",
          );
      }
      return;
    }
    acceptedContext.current = contextKey;
    const settlingOwnChange = Boolean(
      refreshingAfterChange.current &&
        controller.current === refreshingAfterChange.current,
    );
    if (!settlingOwnChange) {
      controller.current?.abort();
      catalogueController.current?.abort();
      setReadingCatalogue(false);
      setBusy(false);
    }
    setItems([]);
    setRead(false);
    if (!settlingOwnChange) setRecordedMessage("");
    if (
      (retainEditor || retainParameterInputs) &&
      !settlingOwnChange &&
      !changedLocation
    ) {
      evaluationController.current?.abort();
      setEvaluating(false);
      setEvaluation(null);
      setRetirementCheck(null);
      setSourceOpen(false);
    } else clearSavedSelection();
    setSelectedContextKey("");
    // The confirmed-change path owns its refresh and reopens the changed list.
    // Restore the current object directly. Its catalogue can then read in the
    // background without cancelling or disabling the object being inspected.
    if (app && catalog && !settlingOwnChange) {
      if (creating && canCreate && !recovery.pending && !changedLocation) {
        // A new list has no saved version to rebase. Keep its creation-only
        // intent and raw editor, using the freshly authorized catalog's pins.
        // An admitted request with an uncertain outcome must never be changed.
        setError("");
        setSelectedContextKey(contextKey);
        setMetadataRevision(catalog.revisions.metadata);
        setPolicyRevision(catalog.revisions.policy);
        if (canRead) void refresh(catalog, true, true);
      } else if (retainEditor && !changedLocation) {
        if (selected && canReadDetail && !recovery.pending)
          void refreshDraftContext(selected, catalog);
        if (canRead) void refresh(catalog, true, true);
      } else if (retainParameterInputs && selected && !changedLocation) {
        void refreshDraftContext(selected, catalog, true);
        if (canRead) void refresh(catalog, true, true);
      } else if ((currentMemberListId || view.selectedId) && canReadDetail) {
        void open(
          currentMemberListId || view.selectedId,
          catalog,
          undefined,
          true,
          currentMemberListId ? undefined : "replace",
        ).then(async (result) => {
          if (
            !result ||
            result.active.signal.aborted ||
            !mounted.current ||
            acceptedContext.current !== contextKey
          )
            return;
          if (canRead) {
            const rows = await refresh(catalog, true, !result.unavailable);
            if (
              result.unavailable &&
              rows &&
              acceptedContext.current === contextKey
            )
              setError(
                "This member list is no longer available. Choose a current list.",
              );
          }
        });
      } else if (canRead) {
        void refresh(catalog, true).then(() => {
          if (currentMemberListId && acceptedContext.current === contextKey)
            setError(
              "This member list is not available with your current access.",
            );
        });
      }
    }
  }, [contextKey, currentMemberListId]);
  async function refreshDraftContext(
    original: MemberListSummary,
    currentCatalog = catalog,
    consumerParameters = false,
  ) {
    if (
      !app ||
      !currentCatalog?.functions["metadata.member_list.read"] ||
      recovery.pending
    )
      return;
    const active = begin();
    const checkingContext = memberListContextKey(app, currentCatalog);
    setSelectedContextKey("");
    if (consumerParameters) setParameterDefinitionChanged(false);
    try {
      const result = checkedMemberListDetail(
        await readProgram<unknown>(
          app,
          "metadata.member_list.read",
          { listId: original.listId },
          active.signal,
        ),
        original.listId,
        currentCatalog.revisions,
      );
      if (
        active.signal.aborted ||
        !mounted.current ||
        acceptedContext.current !== checkingContext
      )
        return;
      if (
        result.stateToken !== original.stateToken ||
        result.canonicalDigest !== original.canonicalDigest ||
        result.dimensionId !== original.dimensionId ||
        !result.definition ||
        (!consumerParameters &&
          (result.source || result.sourceCurrent === false))
      ) {
        if (consumerParameters) setParameterDefinitionChanged(true);
        throw new Error(
          consumerParameters
            ? "The saved member list changed. Your parameters are retained. Reload the saved list before evaluating again."
            : draftDirty
              ? "The saved member list changed. Your edits are retained. Reload the saved list to start from its current definition."
              : "The saved member list changed. Reload the saved list to inspect its current definition.",
        );
      }
      // The original object version still owns this draft. Only its freshly
      // checked application context advances; a replaced list never rebases it.
      setSelected(result);
      setSelectedReadOwner(memberListReadAuthorityKey(app, currentCatalog));
      setMetadataRevision(result.currentMetadataRevision!);
      setPolicyRevision(result.policyRevision!);
      setSelectedContextKey(checkingContext);
    } catch (reason) {
      if (
        !active.signal.aborted &&
        mounted.current &&
        acceptedContext.current === checkingContext
      ) {
        forgetCatalogue(reason);
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to read the current member list.",
        );
      }
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  }
  async function refresh(
    currentCatalog = catalog,
    preservePage = false,
    retainSelection = false,
  ) {
    if (!app || !currentCatalog?.functions["metadata.member_list.list"]) return;
    catalogueController.current?.abort();
    setReadingCatalogue(false);
    let active: AbortController;
    if (retainSelection) {
      active = new AbortController();
      catalogueController.current = active;
      setReadingCatalogue(true);
    } else {
      active = begin();
      setRetirementCheck(null);
    }
    try {
      const result = await collectMemberLists((args) =>
        readProgram<MemberListPage>(
          app,
          "metadata.member_list.list",
          args,
          active.signal,
        ),
      );
      if (active.signal.aborted) return;
      if (!retainSelection) clearSavedSelection(true);
      setItems(result.rows);
      setMetadataRevision(currentCatalog.revisions.metadata);
      setPolicyRevision(currentCatalog.revisions.policy);
      setRead(true);
      if (!preservePage) setPage(0);
      return result.rows;
    } catch (reason) {
      if (!active.signal.aborted) {
        forgetCatalogue(reason);
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to read member lists.",
        );
      }
    } finally {
      if (!active.signal.aborted) {
        if (retainSelection) setReadingCatalogue(false);
        else setBusy(false);
      }
    }
  }
  async function open(
    item: MemberListSummary | string,
    currentCatalog = catalog,
    acceptedKey?: string,
    focus = false,
    location?: "push" | "replace",
  ) {
    if (!app || !currentCatalog?.functions["metadata.member_list.read"]) return;
    const active = begin();
    libraryReturn.current = null;
    const listId = typeof item === "string" ? item : item.listId;
    const openingControl = document.activeElement;
    setSourceOpen(false);
    setEditing(false);
    setSelected(null);
    setCreating(false);
    setEvaluation(null);
    setRetirementCheck(null);
    setParameterDefinitionChanged(false);
    try {
      const result = checkedMemberListDetail(
        await readProgram<unknown>(
          app,
          "metadata.member_list.read",
          { listId },
          active.signal,
        ),
        item,
        currentCatalog.revisions,
      );
      if (active.signal.aborted) return;
      detailFocus.current =
        focus &&
        (document.activeElement === openingControl ||
          document.activeElement === document.body);
      setSelected(result);
      setSelectedReadOwner(memberListReadAuthorityKey(app, currentCatalog));
      setView((current) => ({ ...current, selectedId: result.listId }));
      setSelectedContextKey(
        acceptedKey ?? memberListContextKey(app, currentCatalog),
      );
      setDraftDirty(false);
      setParameters("{}");
      if (result.currentMetadataRevision !== undefined)
        setMetadataRevision(result.currentMetadataRevision);
      if (location)
        publishLocation(
          result.listId,
          location === "replace",
          acceptedKey ?? memberListContextKey(app, currentCatalog),
        );
      return { active, unavailable: false };
    } catch (reason) {
      if (!active.signal.aborted) {
        forgetCatalogue(reason);
        if (
          typeof item === "string" &&
          reason instanceof ApiError &&
          reason.code === "MEMBER_LIST_NOT_FOUND"
        ) {
          setView((current) => ({ ...current, selectedId: "" }));
          setError(
            "This member list is no longer available. Choose a current list.",
          );
          return { active, unavailable: true };
        }
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to open member list.",
        );
      }
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  }
  function closeLocation(updateLocation = true) {
    libraryReturn.current = {
      control: document.activeElement,
      listId: selected?.listId,
    };
    controller.current?.abort();
    setBusy(false);
    clearSavedSelection(true);
    setCreating(false);
    setSelectedContextKey("");
    setDraftDirty(false);
    setParameters("{}");
    setError("");
    if (!read && !readingCatalogue) void refresh(catalog, true);
    if (updateLocation) publishLocation(undefined);
  }
  useLayoutEffect(() => {
    const returning = libraryReturn.current;
    if (!returning || selected || creating) return;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== returning.control
    ) {
      libraryReturn.current = null;
    } else if (
      read &&
      librarySearch.current &&
      !librarySearch.current.disabled
    ) {
      libraryReturn.current = null;
      const origin = [
        ...(libraryRows.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-member-list-id]",
        ) || []),
      ].find(
        (button) =>
          button.dataset.memberListId === returning.listId && !button.disabled,
      );
      const target = origin || librarySearch.current;
      target.focus();
      target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [read, selected, creating, busy]);
  async function evaluate(active = new AbortController()) {
    if (
      !app ||
      !selected ||
      draftDirty ||
      metadataRevision === null ||
      !current ||
      selected.executable !== true
    )
      return;
    evaluationController.current?.abort();
    evaluationController.current = active;
    setEvaluating(true);
    setError("");
    setEvaluation(null);
    setEvaluationPage(0);
    try {
      const inputError = parameterInputError(parameters, parameterSchema);
      if (inputError) throw new Error(inputError);
      const values = parseMemberListJson(
        parameters,
        "Evaluation parameters",
        "object",
      );
      const result = await readProgram<MemberListEvaluation>(
        app,
        "metadata.member_list.evaluate",
        {
          listId: selected.listId,
          parameters: values,
          expectedMetadataRevision: metadataRevision,
        },
        active.signal,
      );
      if (active.signal.aborted) return;
      if (
        result.listId !== selected.listId ||
        result.stateToken !== selected.stateToken ||
        result.canonicalDigest !== selected.canonicalDigest
      )
        throw new Error(
          "The saved selection changed. Reopen it before evaluating again.",
        );
      if (
        result.dimensionId !== selected.dimensionId ||
        result.metadataRevision !== metadataRevision ||
        !Array.isArray(result.memberIds) ||
        result.memberIds.length > 100_000 ||
        result.memberCount !== result.memberIds.length ||
        !result.memberIds.every(
          (id) =>
            typeof id === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id),
        ) ||
        new Set(result.memberIds).size !== result.memberIds.length
      )
        throw new Error(
          "The selected members could not be read completely. Read the members again.",
        );
      setEvaluation(result);
    } catch (reason) {
      if (!active.signal.aborted) {
        forgetCatalogue(reason);
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to evaluate member list.",
        );
      }
    } finally {
      if (!active.signal.aborted) setEvaluating(false);
    }
  }
  useEffect(() => {
    // Open with results when the saved definition accepts empty inputs.
    // Edited or retained inputs still require explicit submission.
    let automatic: AbortController | undefined;
    if (
      selected &&
      current &&
      !editing &&
      selected.executable === true &&
      catalog?.functions["metadata.member_list.evaluate"] &&
      Array.isArray(selected.definition?.parameters) &&
      parameterSchema &&
      parameters === "{}" &&
      !parameterInputError(parameters, parameterSchema)
    ) {
      automatic = new AbortController();
      void evaluate(automatic);
    }
    return () => {
      automatic?.abort();
      if (automatic && evaluationController.current === automatic)
        setEvaluating(false);
    };
  }, [selected, contextKey, editing]);
  useEffect(() => {
    if (!draftDirty) return;
    evaluationController.current?.abort();
    setEvaluating(false);
    setEvaluation(null);
  }, [draftDirty]);
  async function mutate(
    functionName: MemberListEffect,
    listId: string,
    extra: Record<string, unknown>,
    token?: string,
  ) {
    if (!app || !catalog || effectDisabled || !current)
      throw new Error("Reopen the current selection before changing it.");
    const { issuer, subjectId } = catalog.applicationAccess;
    if (!issuer || !subjectId)
      throw new Error(
        "Refresh the application to confirm the current account.",
      );
    setRetirementCheck(null);
    setRecordedMessage("");
    setError("");
    const args = {
      ...extra,
      ...(token ? { expectedStateToken: token } : {}),
      expectedMetadataRevision: metadataRevision ?? catalog.revisions.metadata,
      expectedPolicyRevision: policyRevision ?? catalog.revisions.policy,
    };
    const body = memberListMutationBody(
      app,
      functionName,
      args,
      mutationKey({ contextKey, functionName, args }),
    );
    await recovery.submit(body, {
      functionName,
      listId,
      actorId: subjectId,
      issuer,
      previousCommit: catalog.revisions.commit,
      metadataRevision: args.expectedMetadataRevision,
      policyRevision: args.expectedPolicyRevision,
    });
  }

  async function settleChange(
    change: MemberListChange,
    result: MemberListRecorded,
  ) {
    if (!app || !catalog) return;
    catalogueController.current?.abort();
    setReadingCatalogue(false);
    const active = begin();
    setRecordedMessage(
      `Member list ${change.listId} ${recordedActions[result.status]}.`,
    );
    setSelected(null);
    setCreating(false);
    setDraftDirty(false);
    setEvaluation(null);
    setSelectedContextKey("");
    try {
      let nextCatalog = catalog;
      if (onRefreshCatalog) {
        refreshingAfterChange.current = active;
        try {
          nextCatalog = await onRefreshCatalog();
        } finally {
          if (refreshingAfterChange.current === active)
            refreshingAfterChange.current = null;
        }
      } else {
        let pins = result.pins;
        if (!pins) {
          const snapshot = await readProgram<{
            metadataRevision: number;
            policyRevision: number;
          }>(app, "application.state.read", {}, active.signal);
          pins = {
            metadata: snapshot.metadataRevision,
            policy: snapshot.policyRevision,
          };
        }
        nextCatalog = {
          ...catalog,
          revisions: { ...catalog.revisions, ...pins },
        };
      }
      active.signal.throwIfAborted();
      if (!mounted.current) return;
      const nextKey = onRefreshCatalog
        ? memberListContextKey(app, nextCatalog)
        : contextKey;
      acceptedContext.current = nextKey;
      const rows = await refresh(nextCatalog);
      const item =
        result.status === "Deleted"
          ? undefined
          : rows?.find((row) => row.listId === change.listId);
      if (item) await open(item, nextCatalog, nextKey, false, "replace");
      else publishLocation(undefined, true, nextKey);
    } catch {
      if (!active.signal.aborted)
        setError(
          "The change is recorded. Refresh member lists to see the current definitions.",
        );
    } finally {
      if (
        mounted.current &&
        controller.current === active &&
        !active.signal.aborted
      )
        setBusy(false);
    }
  }
  async function saveNative(definition: SelectionDefinition): Promise<false> {
    await mutate(
      "metadata.member_list.save",
      definition.listId,
      { definition },
      selected?.stateToken,
    );
    // The editor closes only when the original outcome is confirmed.
    return false;
  }
  async function reviewRetirement(continuePage = false) {
    if (
      !app ||
      !catalog ||
      !selected ||
      !canReviewRetirement ||
      busy ||
      draftDirty
    )
      return;
    const previous = continuePage ? retirementReview : null;
    if (continuePage && !previous?.nextAfter) return;
    const continuation = previous?.nextAfter
      ? {
          after: previous.nextAfter,
          expectedCollectionToken: previous.collectionToken,
        }
      : {};
    retirementRegion.current?.focus();
    const active = begin();
    setRetirementCheck({ phase: "reading" });
    try {
      const result = await readProgram<
        MemberListSummary & { retirementConsumers?: RetirementReview }
      >(
        app,
        "metadata.member_list.read",
        { listId: selected.listId, retirementConsumers: continuation },
        active.signal,
      );
      if (active.signal.aborted) return;
      if (
        result.listId !== selected.listId ||
        result.stateToken !== selected.stateToken ||
        result.currentMetadataRevision !== catalog.revisions.metadata ||
        result.policyRevision !== catalog.revisions.policy
      )
        throw new Error(
          "The application changed. Reopen the selection before reviewing its dependencies.",
        );
      setRetirementCheck({
        phase: "ready",
        page: checkedRetirementPage(result.retirementConsumers, previous),
      });
    } catch (reason) {
      if (!active.signal.aborted) {
        const message =
          reason instanceof Error
            ? reason.message
            : "Unable to review member-list dependencies.";
        if (memberListReadInvalidatesCatalogue(reason)) {
          forgetCatalogue(reason);
          setError(message);
        } else {
          setRetirementCheck({ phase: "failed", message });
        }
      }
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  }
  async function lifecycle(action: "activate" | "deactivate" | "delete") {
    if (!selected || selected.source || !current || effectDisabled) return;
    if (
      action === "delete" &&
      (!retirementReview ||
        retirementReview.items.length ||
        retirementReview.nextAfter)
    )
      return;
    if (
      action === "delete" &&
      !window.confirm(`Permanently delete member list ${selected.name}?`)
    )
      return;
    try {
      await mutate(
        `metadata.member_list.${action}`,
        selected.listId,
        { listId: selected.listId },
        selected.stateToken,
      );
    } catch (reason) {
      if (mounted.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Unable to change member list.",
        );
    }
  }
  if (!app || !catalog) return null;
  const showDetail = Boolean(
    creating ||
      (selected && (current || retainEditor || retainParameterInputs)),
  );
  const editorContextError = !current && retainEditor ? error : "";
  const parameterContextError =
    !current && retainParameterInputs && !retainEditor ? error : "";
  return (
    <section
      className={`member-lists-workspace${showDetail ? " has-selection" : ""}`}
      aria-label="Member lists"
      data-dimension-scoped={Boolean(filterDimensionId) || undefined}
    >
      {!embedded && <h2>Member lists</h2>}
      <div className="member-list-page-heading">
        <div className="member-list-filters">
          <label className="member-list-search">
            <span>Find member list</span>
            <input
              ref={librarySearch}
              type="search"
              aria-label="Find member list"
              placeholder="Find a member list…"
              value={query}
              disabled={!read}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
            />
          </label>
          {onFilterDimension && (
            <label className="member-list-dimension-filter">
              <span>Dimension</span>
              <select
                aria-label="List dimension"
                value={filterDimensionId}
                disabled={!read || busy || recovery.pending || readingCatalogue}
                onChange={(event) => onFilterDimension(event.target.value)}
              >
                <option value="">
                  All dimensions{read ? ` (${items.length})` : ""}
                </option>
                {dimensionCounts.map(([dimension, count]) => (
                  <option key={dimension} value={dimension}>
                    {dimension}
                    {read ? ` (${count})` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="member-list-heading-actions">
          {onReturnToDataView && (
            <button
              type="button"
              disabled={recovery.pending}
              onClick={() => onRequestTransition(onReturnToDataView)}
            >
              Return to data view
            </button>
          )}
          <button
            aria-label="Refresh member lists"
            disabled={busy || readingCatalogue || !canRead}
            onClick={() =>
              onRequestTransition(
                () =>
                  void refresh().then((rows) => {
                    if (rows) publishLocation(undefined);
                  }),
              )
            }
          >
            <span aria-hidden="true">↻</span> Refresh
          </button>
          {canCreate && (
            <button
              className={showDetail ? undefined : "primary"}
              disabled={effectDisabled}
              onClick={() =>
                onRequestTransition(() => {
                  detailFocus.current = true;
                  evaluationController.current?.abort();
                  setEditing(false);
                  setView((current) => ({ ...current, selectedId: "" }));
                  setSelected(null);
                  setDraftDirty(false);
                  setCreating(true);
                  setDraftEpoch((value) => value + 1);
                  setSelectedContextKey(contextKey);
                  setMetadataRevision(catalog.revisions.metadata);
                  setPolicyRevision(catalog.revisions.policy);
                  setEvaluation(null);
                  setRetirementCheck(null);
                  setParameters("{}");
                  publishLocation(undefined);
                })
              }
            >
              New member list
            </button>
          )}
        </div>
      </div>
      {error && !editorContextError && !parameterContextError && (
        <p role="alert">{error}</p>
      )}
      {canRead && acceptedContext.current === contextKey && recordedMessage && (
        <p role="status">{recordedMessage}</p>
      )}
      {recovery.message && <p role="status">{recovery.message}</p>}
      {recovery.pending && (
        <section
          className="member-list-outcome"
          aria-label="Member-list change outcome"
        >
          {!recovery.busy && !recovery.message && (
            <p>The original member-list change may have completed.</p>
          )}
          <p>
            Operation reference <code>{recovery.operationId}</code>
          </p>
          {recovery.canCheckReceipt && (
            <button
              disabled={busy}
              onClick={() => void recovery.checkReceipt()}
            >
              Read original member-list outcome
            </button>
          )}
          {recovery.retryReady && (
            <button disabled={busy} onClick={() => void recovery.retry()}>
              Retry original member-list request
            </button>
          )}
          {recovery.review && (
            <button
              disabled={busy}
              onClick={() => void recovery.copyOriginal()}
            >
              Copy original member-list request for MCP
            </button>
          )}
          {recovery.canCloseRecovery && (
            <button disabled={busy} onClick={() => recovery.closeRecovery()}>
              Close unresolved member-list request
            </button>
          )}
        </section>
      )}
      {busy && !(retainParameterInputs && !current) && (
        <p role="status">Working…</p>
      )}
      {!showDetail && readingCatalogue && (
        <p role="status">Loading current member lists…</p>
      )}
      <div
        className={`member-list-workspace${showDetail ? " has-editor" : ""}`}
      >
        {!read && showDetail && canRead && (
          <section
            className="member-list-inventory"
            aria-label="Saved member lists"
          >
            <div className="member-list-inventory-heading" role="status">
              {readingCatalogue
                ? "Loading current member lists…"
                : "Member lists have not been read."}
            </div>
            {!readingCatalogue && !busy && (
              <button onClick={() => void refresh(catalog, true, true)}>
                Load member lists
              </button>
            )}
          </section>
        )}
        {read && acceptedContext.current === contextKey && (
          <section
            className="member-list-inventory"
            aria-label="Saved member lists"
          >
            <div className="member-list-inventory-heading">
              <strong>
                {filtered.length} member{" "}
                {filtered.length === 1 ? "list" : "lists"}
              </strong>
              {filterDimensionId && <span>in {filterDimensionId}</span>}
              {query && <span>matching “{query}”</span>}
            </div>
            <div
              className="react-grid-scroll member-list-grid-scroll"
              ref={libraryRows}
              role="region"
              aria-label="Member list catalogue"
              tabIndex={0}
            >
              <table className="react-cube-grid">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    {!showDetail && (
                      <th scope="col" className="member-list-id">
                        List ID
                      </th>
                    )}
                    {!showDetail && !filterDimensionId && (
                      <th scope="col" className="member-list-dimension">
                        Dimension
                      </th>
                    )}
                    {!showDetail && <th scope="col">Status</th>}
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(start, start + 50).map((item) => (
                    <tr
                      key={item.listId}
                      data-selected={
                        selected?.listId === item.listId || undefined
                      }
                    >
                      <th scope="row">
                        <button
                          aria-describedby={`${identityPrefix}-${encodeURIComponent(item.listId)}`}
                          data-member-list-id={item.listId}
                          disabled={recovery.pending || !canReadDetail}
                          onClick={() =>
                            onRequestTransition(
                              () =>
                                void open(
                                  item,
                                  catalog,
                                  undefined,
                                  true,
                                  "push",
                                ),
                            )
                          }
                        >
                          {item.name}
                        </button>
                        <span
                          className={`member-list-row-context${showDetail ? "" : " member-list-row-context-narrow"}`}
                          id={
                            showDetail
                              ? `${identityPrefix}-${encodeURIComponent(item.listId)}`
                              : undefined
                          }
                        >
                          {item.listId}
                          {!filterDimensionId && ` · ${item.dimensionId}`}
                          {showDetail ? ` · ${item.status}` : ""}
                        </span>
                      </th>
                      {!showDetail && (
                        <td
                          className="member-list-id"
                          id={`${identityPrefix}-${encodeURIComponent(item.listId)}`}
                        >
                          {item.listId}
                        </td>
                      )}
                      {!showDetail && !filterDimensionId && (
                        <td className="member-list-dimension">
                          {item.dimensionId}
                        </td>
                      )}
                      {!showDetail && <td>{item.status}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {items.length > 0 && !filtered.length && (
              <div className="empty-state" role="status">
                <p>
                  {query
                    ? `No member lists match “${query}”${filterDimensionId ? ` in ${filterDimensionId}` : ""}.`
                    : `No member lists are available in ${filterDimensionId}.`}
                </p>
                {query && (
                  <button
                    onClick={() => {
                      setQuery("");
                      setPage(0);
                    }}
                  >
                    Clear search
                  </button>
                )}
                {filterDimensionId && onFilterDimension && (
                  <button onClick={() => onFilterDimension("")}>
                    Show all dimensions
                  </button>
                )}
              </div>
            )}
            {!canReadDetail && items.length > 0 && (
              <p role="status">
                You can browse this catalogue. Opening a member list requires
                member-list read access.
              </p>
            )}
            {!items.length && (
              <p>No member lists are available in this application.</p>
            )}
            <div className="member-list-pagination">
              <span>
                {filtered.length
                  ? `${start + 1}–${Math.min(start + 50, filtered.length)}`
                  : "0"}{" "}
                of {filtered.length}
              </span>
              <button
                aria-label="Previous member lists"
                disabled={start === 0}
                onClick={() => setPage(start / 50 - 1)}
              >
                Previous
              </button>
              <button
                aria-label="Next member lists"
                disabled={start + 50 >= filtered.length}
                onClick={() => setPage(start / 50 + 1)}
              >
                Next
              </button>
            </div>
          </section>
        )}
        {showDetail && (
          <article
            className="program-inspector member-list-detail"
            aria-label="Member list detail"
          >
            <div className="member-list-editor-header">
              <h3
                tabIndex={-1}
                ref={(element) => {
                  if (element && detailFocus.current) {
                    detailFocus.current = false;
                    element.focus({ preventScroll: true });
                    const rect = element.getBoundingClientRect();
                    const headerHeight =
                      Number.parseFloat(
                        getComputedStyle(
                          document.documentElement,
                        ).getPropertyValue("--shell-header-height"),
                      ) || 0;
                    if (
                      rect.top < headerHeight ||
                      rect.bottom > window.innerHeight
                    )
                      element.scrollIntoView({ block: "start" });
                  }
                }}
              >
                {selected ? selected.name : "New member list"}
              </h3>
              <button
                aria-label="Close member list"
                disabled={recovery.pending}
                onClick={() => onRequestTransition(() => closeLocation())}
              >
                Close
              </button>
            </div>
            {selected &&
              (current ||
                (inspectingDefinition && retainDefinitionInspection)) &&
              (editing && !inspectingDefinition ? (
                <details className="member-list-saved-criteria">
                  <summary>Saved criteria</summary>
                  <MemberListCriteria selected={selected} />
                </details>
              ) : (
                <MemberListCriteria selected={selected} compact={!editing} />
              ))}
            {selected?.definition &&
              !selected.source &&
              selected.sourceCurrent !== false && (
                <div className="member-list-definition-actions">
                  <button
                    ref={editTrigger}
                    disabled={
                      effectDisabled ||
                      (!current && (!editing || !canReadDetail))
                    }
                    aria-expanded={editing}
                    onClick={() => {
                      const transition = () => {
                        if (editing && !current) {
                          void open(selected.listId, catalog, undefined, true);
                          return;
                        }
                        setEditing(!editing);
                        setDraftDirty(false);
                        if (editing) editTrigger.current?.focus();
                      };
                      if (draftDirty || (editing && !current))
                        onRequestTransition(transition);
                      else transition();
                    }}
                  >
                    {editing
                      ? current
                        ? "Return to saved list"
                        : "Reload saved list"
                      : canCreate
                        ? "Edit definition"
                        : "View definition"}
                  </button>
                  {editing && current && !inspectingDefinition && (
                    <span>Editing the saved criteria</span>
                  )}
                </div>
              )}
            {selected?.source || selected?.sourceCurrent === false ? (
              <section aria-label="Member-list source">
                <p>This selection is managed by its Python source.</p>
                {selected?.source &&
                isDefinitionSourceBinding(selected.source) &&
                catalog.functions["python.program.read"] ? (
                  <>
                    <button
                      type="button"
                      ref={sourceTrigger}
                      disabled={effectDisabled}
                      aria-expanded={sourceOpen}
                      onClick={() =>
                        onRequestTransition(() => {
                          setSourceOpen(!sourceOpen);
                          if (sourceOpen) sourceTrigger.current?.focus();
                        })
                      }
                    >
                      {sourceOpen
                        ? "Close source"
                        : `Open source ${selected.source.programId}`}
                    </button>
                    {sourceOpen && (
                      <PythonDefinitionEditor
                        app={app}
                        catalog={catalog}
                        kind="MemberList"
                        definitionId={selected.listId}
                        binding={selected.source}
                        onRefreshCatalog={onRefreshCatalog}
                        onChanged={() => void refresh()}
                      />
                    )}
                  </>
                ) : (
                  <p>
                    The current source is unavailable under this application
                    access. Its definition remains read-only here.
                  </p>
                )}
              </section>
            ) : inspectingDefinition && selected?.definition ? (
              <MemberListDefinition
                key={`${selected.listId}:${selected.stateToken}`}
                definition={selected.definition}
                current={current}
                contextError={editorContextError}
              />
            ) : creating || (editing && selected?.definition) ? (
              <NativeSelectionEditor
                key={
                  selected
                    ? `${selected.listId}:${selected.stateToken}`
                    : `new:${draftEpoch}`
                }
                app={app}
                catalog={catalog}
                initial={selected?.definition ?? undefined}
                initialDimensionId={filterDimensionId}
                current={current}
                contextError={editorContextError}
                onRefreshCatalog={onRefreshCatalog}
                busy={effectDisabled}
                onSave={saveNative}
                onDirtyChange={setDraftDirty}
              />
            ) : !selected?.definition ? (
              <p>This selection has no current definition to edit.</p>
            ) : null}
            {!current && !retainEditor && !retainParameterInputs && (
              <p role="status">
                Reopen the selection from the current list to refresh its
                metadata and access.
              </p>
            )}
            {!current &&
              retainEditor &&
              selected &&
              canReadDetail &&
              !recovery.pending && (
                <button
                  disabled={busy}
                  onClick={() => void refreshDraftContext(selected)}
                >
                  Retry loading current list
                </button>
              )}
            {selected && (current || retainParameterInputs) && (
              <>
                {current &&
                  !selected.source &&
                  selected.sourceCurrent !== false &&
                  (catalog.functions["metadata.member_list.activate"] ||
                    catalog.functions["metadata.member_list.deactivate"] ||
                    canReviewRetirement) && (
                    <details className="member-list-management">
                      <summary>Manage member list</summary>
                      <div className="member-list-management-actions">
                        {!showActivationNext &&
                          !selected.source &&
                          Boolean(
                            catalog.functions["metadata.member_list.activate"],
                          ) && (
                            <button
                              disabled={
                                effectDisabled ||
                                draftDirty ||
                                selected.active === true ||
                                selected.valid !== true
                              }
                              onClick={() => void lifecycle("activate")}
                            >
                              Activate member list
                            </button>
                          )}
                        {!selected.source &&
                          Boolean(
                            catalog.functions[
                              "metadata.member_list.deactivate"
                            ],
                          ) && (
                            <button
                              disabled={
                                effectDisabled ||
                                draftDirty ||
                                selected.active !== true
                              }
                              onClick={() => void lifecycle("deactivate")}
                            >
                              Deactivate member list
                            </button>
                          )}
                        {canReviewRetirement && (
                          <section
                            aria-label="Member-list retirement"
                            tabIndex={-1}
                            ref={retirementRegion}
                          >
                            <button
                              disabled={busy || draftDirty}
                              onClick={() => void reviewRetirement()}
                            >
                              {retirementCheck &&
                              retirementCheck.phase !== "reading"
                                ? "Check dependencies again"
                                : "Review member-list deletion"}
                            </button>
                            {retirementCheck?.phase === "reading" && (
                              <p role="status">
                                Checking current dependencies…
                              </p>
                            )}
                            {retirementCheck?.phase === "failed" && (
                              <p className="inline-error" role="alert">
                                {retirementCheck.message}
                              </p>
                            )}
                            {retirementReview &&
                              (retirementReview.items.length ? (
                                <>
                                  <p role="status">
                                    Update these dependencies before deleting
                                    the member list.
                                  </p>
                                  <ul
                                    aria-label="Member-list dependencies"
                                    className="member-list-dependencies"
                                  >
                                    {retirementReview.items.map(
                                      ({ kind, id }) => (
                                        <li key={`${kind}:${id}`}>
                                          {consumerLabels[kind]} {id}
                                        </li>
                                      ),
                                    )}
                                  </ul>
                                  {retirementReview.nextAfter && (
                                    <button
                                      disabled={busy || draftDirty}
                                      onClick={() =>
                                        void reviewRetirement(true)
                                      }
                                    >
                                      Next dependencies
                                    </button>
                                  )}
                                </>
                              ) : (
                                <>
                                  <p role="status">
                                    No current definitions use this member list.
                                  </p>
                                  <button
                                    disabled={
                                      busy ||
                                      draftDirty ||
                                      Boolean(retirementReview.nextAfter)
                                    }
                                    onClick={() => void lifecycle("delete")}
                                  >
                                    Delete member list
                                  </button>
                                </>
                              ))}
                          </section>
                        )}
                      </div>
                    </details>
                  )}
                {Boolean(
                  catalog.functions["metadata.member_list.evaluate"],
                ) && (
                  <section
                    aria-label="Evaluate member list"
                    className="member-list-read-controls"
                  >
                    <div className="member-list-members-heading">
                      <h4>
                        {evaluation && !draftDirty
                          ? `${evaluation.memberCount} selected ${evaluation.memberCount === 1 ? "member" : "members"}`
                          : "Members"}
                      </h4>
                      {showActivationNext ? (
                        <button
                          className="primary"
                          disabled={effectDisabled || draftDirty}
                          onClick={() => void lifecycle("activate")}
                        >
                          Activate member list
                        </button>
                      ) : (
                        <button
                          className={evaluation ? undefined : "primary"}
                          disabled={
                            busy ||
                            evaluating ||
                            !current ||
                            draftDirty ||
                            selected.executable !== true
                          }
                          onClick={() => void evaluate()}
                        >
                          {evaluating
                            ? "Loading members…"
                            : evaluation
                              ? "Refresh members"
                              : "Show members"}
                        </button>
                      )}
                    </div>
                    {!(
                      Array.isArray(selected.definition?.parameters) &&
                      selected.definition.parameters.length === 0
                    ) && (
                      <ParameterFields
                        label="Evaluation parameters"
                        advancedLabel="Member-list evaluation parameters"
                        value={parameters}
                        schema={parameterSchema}
                        memberContext={{
                          app,
                          catalog,
                          ownerKey: JSON.stringify([
                            selected.listId,
                            selected.stateToken,
                            selected.canonicalDigest,
                          ]),
                        }}
                        disabled={evaluating || draftDirty || (busy && current)}
                        onChange={(value) => {
                          setParameters(value);
                          setEvaluation(null);
                        }}
                      />
                    )}
                    {!current && retainParameterInputs && !retainEditor && (
                      <>
                        {parameterContextError ? (
                          <p className="inline-error" role="alert">
                            {parameterContextError}
                          </p>
                        ) : (
                          <p role="status">Checking the current saved list…</p>
                        )}
                        {!busy && (
                          <button
                            onClick={() => {
                              if (parameterDefinitionChanged)
                                onRequestTransition(
                                  () =>
                                    void open(
                                      selected.listId,
                                      catalog,
                                      undefined,
                                      true,
                                    ),
                                );
                              else
                                void refreshDraftContext(
                                  selected,
                                  catalog,
                                  true,
                                );
                            }}
                          >
                            {parameterDefinitionChanged
                              ? "Reload saved list"
                              : "Retry loading current list"}
                          </button>
                        )}
                      </>
                    )}
                    {evaluating && (
                      <p role="status">
                        Reading members from the saved criteria…
                      </p>
                    )}
                    {draftDirty && (
                      <p role="status">
                        Save the definition to see its members, or return to the
                        saved list.
                      </p>
                    )}
                    {selected.executable !== true && !draftDirty && (
                      <p role="status">
                        {showActivationNext
                          ? "Activate this saved list to use it and show its members."
                          : selected.valid === true && selected.active === false
                            ? "This saved list is inactive. Activation is required before its members can be shown."
                            : selected.reason === "metadata_stale" &&
                                !selected.source
                              ? canCreate &&
                                catalog.functions[
                                  "metadata.member_list.activate"
                                ]
                                ? editing
                                  ? "The model changed. Save this definition again, then activate the list to show its members."
                                  : "The model changed. Open Edit definition, save the list again, and activate it before showing members."
                                : "The model changed. The list author must save and activate the current definition before it can be used."
                              : "This member list is not executable in its current state."}
                      </p>
                    )}
                  </section>
                )}
              </>
            )}
            {evaluation && current && !draftDirty && app && (
              <MemberListResultTable
                key={`${selected?.listId}:${selected?.stateToken}:${contextKey}`}
                app={app}
                catalog={catalog}
                dimensionId={evaluation.dimensionId}
                memberIds={evaluation.memberIds}
                page={evaluationPage}
                onPage={setEvaluationPage}
                onInvalidated={(reason) => {
                  controller.current?.abort();
                  catalogueController.current?.abort();
                  setBusy(false);
                  setReadingCatalogue(false);
                  setItems([]);
                  setRead(false);
                  clearSavedSelection(true);
                  setError(
                    reason instanceof Error
                      ? reason.message
                      : "Application access changed. Refresh member lists.",
                  );
                }}
              />
            )}
          </article>
        )}
      </div>
    </section>
  );
}
