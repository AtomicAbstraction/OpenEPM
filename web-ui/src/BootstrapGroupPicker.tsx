import { useCallback, useEffect, useId, useRef, useState } from "react";
import { bootstrapGroups, workspaceAccessRead } from "./workspace-access";
import type { BootstrapGroup } from "./workspace-access";

const groupLabel = (group: BootstrapGroup) =>
  group.displayName || group.groupName || group.groupId;

export function BootstrapGroupPicker({
  workspaceId,
  selected,
  choose,
  disabled,
}: {
  workspaceId: string;
  selected: BootstrapGroup | null;
  choose: (value: BootstrapGroup | null) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("");
  const [groups, setGroups] = useState<BootstrapGroup[]>([]);
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const request = useRef<AbortController | null>(null);
  const resultsHeading = useRef<HTMLHeadingElement | null>(null);
  const selection = useRef<HTMLDivElement | null>(null);
  const focusResults = useRef(false);
  const resultId = useId();
  const readPage = useCallback(
    async (term: string, trail: (string | null)[], moveFocus: boolean) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      focusResults.current = moveFocus;
      setBusy(true);
      setFailed(false);
      setStatus("");
      setGroups([]);
      setNext(null);
      setFilter(term);
      try {
        const cursor = trail[trail.length - 1];
        const page = await workspaceAccessRead(
          workspaceId,
          bootstrapGroups,
          {
            limit: 25,
            ...(term ? { query: term } : {}),
            ...(cursor ? { cursor } : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (page.nextCursor && trail.includes(page.nextCursor))
          throw new Error("Repeated group page");
        setCursors(trail);
        setGroups(page.groups);
        setNext(page.nextCursor);
        if (page.coverage === "partial")
          setStatus("The available group list has partial directory coverage.");
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
          setStatus(
            "Administrator groups could not be loaded. Reload to start from the first page.",
          );
        }
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    },
    [workspaceId],
  );

  useEffect(() => {
    setDraft("");
    void readPage("", [null], false);
    return () => request.current?.abort();
  }, [readPage]);
  useEffect(() => {
    if (!busy && focusResults.current) {
      focusResults.current = false;
      resultsHeading.current?.focus();
    }
  }, [busy]);
  useEffect(() => {
    if (selected) selection.current?.focus();
  }, [selected]);
  function search(term = draft.trim()) {
    choose(null);
    void readPage(term, [null], true);
  }

  return (
    <fieldset className="bootstrap-groups" disabled={disabled}>
      <legend>Initial application administrator group</legend>
      {selected ? (
        <div className="bootstrap-selected" ref={selection} tabIndex={-1}>
          <div>
            <strong>{groupLabel(selected)}</strong>
            <code>{selected.groupId}</code>
            <p>
              {selected.actorMember
                ? "You are a member. You can open the application after creation."
                : "You are not a member. The group will administer this application; you will stay in this workspace."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              choose(null);
              void readPage(filter, [null], true);
            }}
          >
            Change group
          </button>
        </div>
      ) : (
        <>
          <div className="bootstrap-group-search">
            <label>
              Search group names
              <input
                type="search"
                maxLength={128}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  search();
                }}
              />
            </label>
            <button type="button" disabled={busy} onClick={() => search()}>
              Search groups
            </button>
            {(draft || filter) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft("");
                  search("");
                }}
              >
                Clear search
              </button>
            )}
          </div>
          <h3 id={resultId} ref={resultsHeading} tabIndex={-1}>
            {busy
              ? "Loading administrator groups…"
              : failed
                ? "Groups unavailable"
                : `${groups.length} ${groups.length === 1 ? "group" : "groups"} · page ${cursors.length}`}
          </h3>
          {status && <p role="status">{status}</p>}
          {!busy && !failed && !groups.length && (
            <p role="status">
              {filter
                ? `No eligible groups match “${filter}”.`
                : "No eligible administrator groups are available in this workspace."}
            </p>
          )}
          {groups.length > 0 && (
            <ul className="bootstrap-group-list" aria-labelledby={resultId}>
              {groups.map((group) => (
                <li key={group.groupId}>
                  <button
                    type="button"
                    className="bootstrap-group-option"
                    aria-label={`Choose ${groupLabel(group)} ${group.groupId} ${group.actorMember ? "You are a member" : "Not a member"}`}
                    onClick={() => choose(group)}
                  >
                    <span>
                      <strong>{groupLabel(group)}</strong>{" "}
                      <code>{group.groupId}</code>
                    </span>{" "}
                    <span className="bootstrap-membership">
                      {group.actorMember ? "You are a member" : "Not a member"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {failed ? (
            <button type="button" onClick={() => search(filter)}>
              Reload groups
            </button>
          ) : (
            !busy &&
            (cursors.length > 1 || next) && (
              <div className="bootstrap-group-pages" aria-label="Group pages">
                <button
                  type="button"
                  disabled={cursors.length === 1}
                  onClick={() =>
                    void readPage(filter, cursors.slice(0, -1), true)
                  }
                >
                  Previous groups
                </button>
                <button
                  type="button"
                  disabled={!next}
                  onClick={() => {
                    if (next) void readPage(filter, [...cursors, next], true);
                  }}
                >
                  Next groups
                </button>
              </div>
            )
          )}
        </>
      )}
    </fieldset>
  );
}
