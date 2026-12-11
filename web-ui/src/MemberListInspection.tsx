import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError } from "./api";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import {
  collectSelectionRows,
  navigation,
} from "./member-selection/native-selection";
import { MemberResultDetails } from "./MemberResultDetails";
import { readMemberDetails } from "./member-result-data";

export function MemberListResultTable({
  app,
  catalog,
  dimensionId,
  memberIds,
  page,
  onPage,
  onInvalidated,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  dimensionId: string;
  memberIds: string[];
  page: number;
  onPage: (page: number) => void;
  onInvalidated: (reason: unknown) => void;
}) {
  const ids = memberIds.slice(page * 100, (page + 1) * 100);
  const canReadNames = Boolean(catalog.functions["metadata.member.select"]);
  const canInspect = Boolean(catalog.functions["metadata.member.resolve"]);
  const authority = JSON.stringify([
    app.workspaceId,
    app.applicationId,
    catalog.applicationAccess,
    catalog.accessContext,
    catalog.revisions.metadata,
    catalog.revisions.policy,
    catalog.revisions.security,
    catalog.revisions.schemaEpoch,
    dimensionId,
    canReadNames,
    canInspect,
  ]);
  const owner = JSON.stringify([authority, ids]);
  const lookupScope = useMemo(
    () => ({ authority, memberIds }),
    [authority, memberIds],
  );
  const lookupContext = useMemo(
    () => ({ scope: lookupScope, page }),
    [lookupScope, page],
  );
  const latestLookupContext = useRef(lookupContext);
  latestLookupContext.current = lookupContext;
  const lookupController = useRef<AbortController | null>(null);
  const memberButtons = useRef(new Map<string, HTMLButtonElement>());
  const [query, setQuery] = useState({ scope: lookupScope, value: "" });
  const queryValue = query.scope === lookupScope ? query.value : "";
  const [lookup, setLookup] = useState<{
    context: typeof lookupContext;
    busy: boolean;
    message: string;
  } | null>(null);
  const currentLookup = lookup?.context === lookupContext ? lookup : null;
  const [located, setLocated] = useState<{
    scope: typeof lookupScope;
    id: string;
    name: string;
    index: number;
    focused: boolean;
  } | null>(null);
  const currentLocated = located?.scope === lookupScope ? located : null;
  useEffect(() => () => lookupController.current?.abort(), [lookupContext]);
  useEffect(() => {
    if (
      !currentLocated ||
      currentLocated.focused ||
      !ids.includes(currentLocated.id)
    )
      return;
    const button = memberButtons.current.get(currentLocated.id);
    if (!button) return;
    button.focus();
    button.scrollIntoView({ block: "center", inline: "nearest" });
    setLocated({ ...currentLocated, focused: true });
  }, [currentLocated, owner]);
  function cancelPendingLookup() {
    lookupController.current?.abort();
    setLookup(null);
  }
  function clearLookup() {
    cancelPendingLookup();
    setLocated(null);
  }
  function changePage(next: number) {
    clearLookup();
    onPage(next);
  }
  async function findMember() {
    const reference = queryValue.trim();
    if (!canInspect || !reference) return;
    clearLookup();
    const active = new AbortController();
    lookupController.current = active;
    const current = () =>
      !active.signal.aborted && latestLookupContext.current === lookupContext;
    setLookup({
      context: lookupContext,
      busy: true,
      message: "Finding member…",
    });
    try {
      const member = await readMemberDetails(
        app,
        dimensionId,
        reference,
        active.signal,
        !memberIds.includes(reference),
      );
      if (!current()) return;
      const index = memberIds.indexOf(member.member_id);
      if (index < 0) {
        setLookup({
          context: lookupContext,
          busy: false,
          message: `${member.name} is not in these selected members.`,
        });
        return;
      }
      setLookup(null);
      setLocated({
        scope: lookupScope,
        id: member.member_id,
        name: member.name,
        index,
        focused: false,
      });
      onPage(Math.floor(index / 100));
    } catch (reason) {
      if (!current()) return;
      if (
        reason instanceof ApiError &&
        (reason.kind === "authentication" ||
          reason.kind === "authorization" ||
          /STALE|IDENTITY_CHANGED/.test(reason.code))
      ) {
        onInvalidated(reason);
        return;
      }
      setLookup({
        context: lookupContext,
        busy: false,
        message:
          reason instanceof ApiError &&
          reason.code === "UNKNOWN_OR_AMBIGUOUS_MEMBER"
            ? `No unique member matches “${reference}”. Enter its exact name or ID.`
            : "The member could not be found. Try again.",
      });
    }
  }
  const [names, setNames] = useState<{
    owner: string;
    values: Record<string, string>;
    error?: string;
  } | null>(null);
  const currentNames = names?.owner === owner ? names : null;
  const inspectionId = useId();
  const inspectionTrigger = useRef<HTMLButtonElement | null>(null);
  const inspectionOwner = JSON.stringify([owner, canInspect]);
  const [inspection, setInspection] = useState<{
    owner: string;
    memberId: string;
  } | null>(null);
  const inspectedMember =
    canInspect &&
    inspection?.owner === inspectionOwner &&
    ids.includes(inspection.memberId)
      ? inspection.memberId
      : null;
  useEffect(() => setInspection(null), [inspectionOwner]);
  function closeInspection() {
    cancelPendingLookup();
    setInspection(null);
    inspectionTrigger.current?.focus();
    inspectionTrigger.current?.scrollIntoView({ block: "center" });
  }
  function memberLabel(id: string, label: string) {
    return canInspect ? (
      <button
        type="button"
        className="member-result-disclosure"
        ref={(element) => {
          if (element) memberButtons.current.set(id, element);
          else memberButtons.current.delete(id);
        }}
        aria-label={`${inspectedMember === id ? "Hide" : "Show"} details for ${label}`}
        aria-expanded={inspectedMember === id}
        aria-controls={`${inspectionId}-${encodeURIComponent(id)}`}
        onClick={(event) => {
          cancelPendingLookup();
          inspectionTrigger.current = event.currentTarget;
          setInspection(
            inspectedMember === id
              ? null
              : { owner: inspectionOwner, memberId: id },
          );
        }}
      >
        <span aria-hidden="true">{inspectedMember === id ? "▾" : "▸"}</span>
        <span>{label}</span>
      </button>
    ) : (
      label
    );
  }
  useEffect(() => {
    const active = new AbortController();
    if (!canReadNames || !ids.length) return;
    void collectSelectionRows(
      app,
      dimensionId,
      catalog.revisions,
      { kind: "explicit", memberIds: ids },
      100,
      active.signal,
    )
      .then(({ rows }) => {
        if (active.signal.aborted) return;
        const requested = new Set(ids);
        if (
          rows.length !== ids.length ||
          rows.some((row) => !requested.has(row.memberId))
        )
          throw new Error(
            "Member names could not be matched to the selected members.",
          );
        setNames({
          owner,
          values: Object.fromEntries(
            rows.map((row) => [row.memberId, row.name]),
          ),
        });
      })
      .catch((reason: unknown) => {
        if (active.signal.aborted) return;
        if (
          reason instanceof ApiError &&
          (reason.kind === "authentication" ||
            reason.kind === "authorization" ||
            /STALE|IDENTITY_CHANGED/.test(reason.code))
        ) {
          onInvalidated(reason);
          return;
        }
        setNames({
          owner,
          values: {},
          error:
            "Member names are unavailable. The saved selection’s member IDs are shown.",
        });
      });
    return () => active.abort();
  }, [owner]);
  return (
    <section
      aria-label="Member-list evaluation"
      className="member-list-results"
    >
      {canInspect && memberIds.length > 100 && (
        <form
          className="member-list-locate"
          role="search"
          aria-label="Find a selected member"
          onSubmit={(event) => {
            event.preventDefault();
            void findMember();
          }}
        >
          <label>
            Member name or ID
            <input
              type="search"
              value={queryValue}
              placeholder="Exact name or ID"
              onChange={(event) => {
                clearLookup();
                setQuery({ scope: lookupScope, value: event.target.value });
              }}
            />
          </label>
          <button
            type="submit"
            disabled={!queryValue.trim() || currentLookup?.busy}
          >
            Find member
          </button>
        </form>
      )}
      {(currentLocated || currentLookup) && (
        <p role="status" className="member-list-locate-status">
          {currentLocated
            ? `Found ${currentLocated.name} at position ${currentLocated.index + 1} of ${memberIds.length}.`
            : currentLookup?.message}
        </p>
      )}
      {canReadNames && ids.length > 0 && !currentNames && (
        <p role="status">Loading names…</p>
      )}
      {currentNames?.error && <p role="status">{currentNames.error}</p>}
      {memberIds.length ? (
        <div
          className={`member-list-result-scroll${canReadNames ? " has-names" : ""}`}
          role="region"
          aria-label="Selected members"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                {canReadNames && <th scope="col">Member</th>}
                <th scope="col">Member ID</th>
              </tr>
            </thead>
            <tbody>
              {ids.map((id, index) => (
                <Fragment key={id}>
                  <tr
                    key={id}
                    data-located={currentLocated?.id === id || undefined}
                  >
                    <td>{page * 100 + index + 1}</td>
                    {canReadNames && (
                      <td>
                        {memberLabel(
                          id,
                          currentNames?.values[id] ??
                            (canInspect
                              ? id
                              : currentNames
                                ? "Name unavailable"
                                : "—"),
                        )}
                        <span className="member-list-inline-id">
                          ID: <code>{id}</code>
                        </span>
                      </td>
                    )}
                    <th scope="row">
                      {canReadNames ? <code>{id}</code> : memberLabel(id, id)}
                    </th>
                  </tr>
                  {inspectedMember === id && (
                    <tr className="member-result-detail-row">
                      <td
                        colSpan={canReadNames ? 3 : 2}
                        id={`${inspectionId}-${encodeURIComponent(id)}`}
                      >
                        <MemberResultDetails
                          key={`${inspectionOwner}:${id}`}
                          app={app}
                          dimensionId={dimensionId}
                          memberId={id}
                          onClose={closeInspection}
                          onInvalidated={onInvalidated}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No members match the saved criteria and supplied parameters.</p>
      )}
      {memberIds.length > 100 && (
        <div className="member-list-pagination">
          <span>
            {page * 100 + 1}–{Math.min((page + 1) * 100, memberIds.length)} of{" "}
            {memberIds.length}
          </span>
          <button disabled={page === 0} onClick={() => changePage(page - 1)}>
            Previous selected members
          </button>
          <button
            disabled={(page + 1) * 100 >= memberIds.length}
            onClick={() => changePage(page + 1)}
          >
            Next selected members
          </button>
        </div>
      )}
    </section>
  );
}
