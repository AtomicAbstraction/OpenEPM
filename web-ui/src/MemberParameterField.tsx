import { useCallback, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "./api";
import { useParameterDetail } from "./useParameterDetail";
import { collectSelectionRows } from "./member-selection/native-selection";
import {
  useParameterSelection,
  type MemberParameterContext,
} from "./parameter-selection";
export type { MemberParameterContext } from "./parameter-selection";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import {
  canonicalCubeSelector,
  explicitMemberIds,
  type CubeSelector,
} from "./member-selection/selection-types";

export function MemberParameterField({
  id,
  name,
  dimensionId,
  value,
  example,
  disabled,
  describedBy,
  invalid,
  required,
  context,
  onChange,
}: {
  id: string;
  name: string;
  dimensionId: string;
  value: string;
  example?: string;
  disabled?: boolean;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
  context: MemberParameterContext;
  onChange: (value: string) => void;
}) {
  const { app, catalog } = context;
  const canChoose = Boolean(catalog.functions["metadata.member.select"]);
  const selection = useParameterSelection(
    context,
    dimensionId,
    value,
    disabled,
    canChoose,
  );
  const { scope, open } = selection;
  const input = useRef<HTMLInputElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (
      wasOpen.current &&
      !open &&
      document.activeElement === document.body &&
      !disabled
    )
      input.current?.focus();
    wasOpen.current = open;
  }, [open, disabled]);
  let initial: CubeSelector | null = null;
  if (value) {
    try {
      initial = canonicalCubeSelector({ kind: "member", memberId: value });
    } catch {
      /* Keep an invalid typed draft intact; choosing a member may replace it. */
    }
  }
  const memberId = initial ? value : null;
  const { workspaceId, applicationId } = app;
  const { metadata, policy, security, schemaEpoch } = catalog.revisions;
  const readDetail = useCallback(
    async (signal: AbortSignal) => {
      const result = await collectSelectionRows(
        { workspaceId, applicationId },
        dimensionId,
        { metadata, policy, security, schemaEpoch },
        { kind: "explicit", memberIds: [memberId!] },
        1,
        signal,
      );
      if (!result.rows.length) return null;
      if (result.rows[0].memberId !== memberId || !result.rows[0].name.trim())
        throw new Error(
          "The selected member response does not match this input.",
        );
      return result.rows[0].name;
    },
    [
      workspaceId,
      applicationId,
      dimensionId,
      memberId,
      metadata,
      policy,
      security,
      schemaEpoch,
    ],
  );
  const lookup = useParameterDetail(
    canChoose && memberId ? JSON.stringify([scope, memberId]) : null,
    readDetail,
  );
  const unavailable = Boolean(
    canChoose &&
      memberId &&
      !lookup.reading &&
      ((!lookup.error && lookup.detail === null) ||
        (lookup.error instanceof ApiError &&
          (lookup.error.kind === "authentication" ||
            lookup.error.kind === "authorization" ||
            [
              "MEMBER_LIST_MEMBER_UNAVAILABLE",
              "METADATA_SELECTION_SCOPE_UNAVAILABLE",
              "BROWSER_IDENTITY_CHANGED",
            ].includes(lookup.error.code)))),
  );
  const notice = unavailable
    ? "This member is unavailable with your current access. Choose another member."
    : lookup.error
      ? "Member details could not be read. Try again."
      : null;
  const detailId = `${id}-member-detail`;
  const currentName =
    lookup.detail && lookup.detail !== value ? lookup.detail : null;
  return (
    <>
      <div className="member-parameter-control">
        <input
          ref={input}
          id={id}
          disabled={disabled}
          aria-describedby={
            [describedBy, currentName || notice ? detailId : undefined]
              .filter(Boolean)
              .join(" ") || undefined
          }
          aria-invalid={invalid || undefined}
          aria-required={required}
          value={value}
          placeholder={example}
          onChange={(event) => onChange(event.target.value)}
        />
        {canChoose && (
          <button
            type="button"
            disabled={disabled}
            aria-label={`Choose member for ${name}`}
            onClick={selection.begin}
          >
            Choose member…
          </button>
        )}
      </div>
      <div id={detailId} className="member-parameter-name" role="status">
        {currentName && <small>{currentName}</small>}
        {notice && <small>{notice}</small>}
        {Boolean(lookup.error) && !unavailable && (
          <button
            type="button"
            disabled={disabled || lookup.reading}
            onClick={() => {
              input.current?.focus();
              lookup.retry();
            }}
          >
            Retry member details
          </button>
        )}
      </div>
      {open &&
        createPortal(
          <MemberSelectionDialog
            app={app}
            catalog={catalog}
            request={{
              title: `Choose ${name}`,
              dimensionId,
              dimensionName: dimensionId,
              metadataRevision: catalog.revisions.metadata,
              cardinality: { kind: "exactly-one" },
              capability: {
                allowExplicitMembers: true,
                allowNativeBrowse: true,
                allowHierarchySelector: false,
                allowNamedMemberList: false,
                allowAttributeSelector: false,
                allowInlineExpression: false,
                allowExclusion: false,
                orderMatters: false,
              },
              initial,
            }}
            members={[]}
            onCancel={selection.finish}
            onApply={(result) => {
              if (
                result.dimensionId !== dimensionId ||
                result.metadataRevision !== catalog.revisions.metadata ||
                result.exclude !== null
              )
                return;
              let ids: string[];
              try {
                ids = explicitMemberIds(canonicalCubeSelector(result.include));
              } catch {
                return;
              }
              if (ids.length !== 1 || !selection.finish()) return;
              onChange(ids[0]);
            }}
          />,
          document.body,
        )}
    </>
  );
}
