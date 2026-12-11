import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ApiError, readProgram } from "./api";
import { checkedMemberListDetail } from "./member-list-data";
import { useParameterDetail } from "./useParameterDetail";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import { selectorSummary } from "./member-selection/selection-summary";
import {
  canonicalCubeSelector,
  type MemberListSelector,
} from "./member-selection/selection-types";
import {
  useParameterSelection,
  type MemberParameterContext,
} from "./parameter-selection";

function bindingSelector(value: unknown): MemberListSelector | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (
    Object.keys(item).length !== 2 ||
    typeof item.listId !== "string" ||
    !item.parameters ||
    typeof item.parameters !== "object" ||
    Array.isArray(item.parameters) ||
    Object.values(item.parameters).some(
      (p) => typeof p !== "string" && typeof p !== "boolean",
    )
  )
    return null;
  try {
    return canonicalCubeSelector({
      kind: "member_list",
      ...item,
    }) as MemberListSelector;
  } catch {
    return null;
  }
}

export function MemberListParameterField({
  id,
  name,
  dimensionId,
  value,
  disabled,
  describedBy,
  context,
  onChange,
  children,
}: {
  id: string;
  name: string;
  dimensionId: string;
  value: unknown;
  disabled?: boolean;
  describedBy?: string;
  context: MemberParameterContext;
  onChange: (value: {
    listId: string;
    parameters: MemberListSelector["parameters"];
  }) => void;
  children: ReactNode;
}) {
  const { app, catalog } = context;
  const canChoose = Boolean(
    catalog.functions["metadata.member_list.list"] &&
      catalog.functions["metadata.member_list.read"],
  );
  const selection = useParameterSelection(
    context,
    dimensionId,
    value,
    disabled,
    canChoose,
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !selection.open &&
      document.activeElement === document.body &&
      !disabled
    )
      trigger.current?.focus();
    wasOpen.current = selection.open;
  }, [selection.open, disabled]);
  const initial = bindingSelector(value);
  const repair = value !== undefined && !initial;
  const listId = initial?.listId;
  const { workspaceId, applicationId } = app;
  const { metadata, policy } = catalog.revisions;
  const readKey = JSON.stringify([selection.scope, listId]);
  const readDetail = useCallback(
    async (signal: AbortSignal) => {
      const current = checkedMemberListDetail(
        await readProgram<unknown>(
          { workspaceId, applicationId },
          "metadata.member_list.read",
          { listId },
          signal,
        ),
        listId!,
        { metadata, policy },
      );
      const notice =
        current.dimensionId !== dimensionId
          ? "This list belongs to another dimension. Choose a member list for this input."
          : current.status === "Inactive" || current.active === false
            ? "This member list is inactive. Choose an active member list."
            : current.status !== "Active" ||
                current.executable === false ||
                current.valid === false ||
                current.sourceCurrent === false ||
                current.source?.active === false
              ? "This member list is unavailable. Choose another member list."
              : undefined;
      return { name: current.name, notice, invalid: Boolean(notice) };
    },
    [workspaceId, applicationId, listId, metadata, policy, dimensionId],
  );
  const lookup = useParameterDetail(
    canChoose && listId ? readKey : null,
    readDetail,
  );
  const unavailable =
    lookup.error instanceof ApiError &&
    (lookup.error.kind === "authentication" ||
      lookup.error.kind === "authorization" ||
      ["MEMBER_LIST_NOT_FOUND", "BROWSER_IDENTITY_CHANGED"].includes(
        lookup.error.code,
      ));
  const currentDetail = lookup.error
    ? {
        name: undefined,
        notice: unavailable
          ? "This member list is unavailable with your current access. Choose another member list."
          : "Member-list details could not be read. Try again.",
        invalid: false,
      }
    : lookup.detail;
  const noticeId = `${id}-availability`;
  const [detailsExpanded, setDetailsExpanded] = useState(repair);
  useEffect(() => {
    if (repair) setDetailsExpanded(true);
  }, [repair]);
  const summary = initial
    ? selectorSummary(initial, {
        memberLists: currentDetail?.name
          ? { [initial.listId]: currentDetail.name }
          : {},
      })
    : undefined;
  if (!canChoose) return <>{children}</>;
  return (
    <div className="member-list-parameter">
      <div className="member-list-parameter-choice">
        <button
          ref={trigger}
          id={id}
          type="button"
          disabled={disabled}
          aria-describedby={
            [describedBy, currentDetail?.notice ? noticeId : undefined]
              .filter(Boolean)
              .join(" ") || undefined
          }
          aria-invalid={currentDetail?.invalid || undefined}
          aria-label={`Choose member list for ${name}`}
          onClick={selection.begin}
        >
          Choose member list…
        </button>
        <span>{summary || "No member list selected"}</span>
      </div>
      <div id={noticeId} role="status">
        {currentDetail?.notice && <small>{currentDetail.notice}</small>}
        {Boolean(lookup.error) && !unavailable && (
          <button
            type="button"
            disabled={disabled || lookup.reading}
            onClick={() => {
              trigger.current?.focus();
              lookup.retry();
            }}
          >
            Retry list details
          </button>
        )}
      </div>
      <details
        open={detailsExpanded}
        onToggle={(event) => setDetailsExpanded(event.currentTarget.open)}
      >
        <summary>List ID and parameters</summary>
        {children}
      </details>
      {selection.open &&
        createPortal(
          <MemberSelectionDialog
            app={app}
            catalog={catalog}
            members={[]}
            request={{
              title: `Choose ${name} member list`,
              dimensionId,
              dimensionName: dimensionId,
              metadataRevision: catalog.revisions.metadata,
              cardinality: { kind: "zero-or-more" },
              capability: {
                allowExplicitMembers: false,
                allowNativeBrowse: false,
                allowHierarchySelector: false,
                allowNamedMemberList: true,
                allowAttributeSelector: false,
                allowInlineExpression: false,
                allowExclusion: false,
                orderMatters: false,
              },
              initial,
            }}
            onCancel={selection.finish}
            onApply={(result) => {
              if (
                result.dimensionId !== dimensionId ||
                result.metadataRevision !== catalog.revisions.metadata ||
                result.exclude !== null ||
                result.include.kind !== "member_list"
              )
                return;
              const next = {
                listId: result.include.listId,
                parameters: result.include.parameters,
              };
              if (!bindingSelector(next) || !selection.finish()) return;
              onChange(next);
            }}
          />,
          document.body,
        )}
    </div>
  );
}
