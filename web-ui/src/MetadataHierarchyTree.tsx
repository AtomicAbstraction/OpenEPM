import {
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  type SetStateAction,
  type ReactNode,
} from "react";
import { useViewMemory } from "./view-memory";
import {
  observeMetadataViewport,
  observeMetadataTreeViewport,
  revealMetadataRow,
} from "./metadata-viewport";
import type { MetadataRelationship } from "./metadata-relationships-data";

type Member = { member_id: string; name: string; short_description?: string };
type Location = {
  member: Member;
  relationship?: MetadataRelationship;
  key: string;
  path: string[];
  members: string[];
};
type Row = Location & {
  parentKey?: string;
  depth: number;
  position: number;
  size: number;
  children: string[];
  hasChildren: boolean;
};
const keyFor = (path: string[]) => JSON.stringify(path);
const selectionKey = (memberId: string, relationshipId?: string) =>
  JSON.stringify([memberId, relationshipId || ""]);

function hierarchyIndex(
  members: Member[],
  relationships: MetadataRelationship[],
) {
  const byId = new Map(members.map((member) => [member.member_id, member]));
  const children = new Map<string, MetadataRelationship[]>();
  const parents = new Map<string, MetadataRelationship[]>();
  const byRelationship = new Map<string, MetadataRelationship>();
  for (const edge of relationships) {
    if (!byId.has(edge.parent_member_id) || !byId.has(edge.child_member_id))
      continue;
    const childEdges = children.get(edge.parent_member_id) || [];
    childEdges.push(edge);
    children.set(edge.parent_member_id, childEdges);
    const parentEdges = parents.get(edge.child_member_id) || [];
    parentEdges.push(edge);
    parents.set(edge.child_member_id, parentEdges);
    byRelationship.set(edge.relationship_id, edge);
  }
  const roots = members.filter((member) => !parents.has(member.member_id));
  // One deterministic shortest path per member. Search does not enumerate all
  // implicit paths through shared descendants just to locate an exact edge.
  const prior = new Map<string, MetadataRelationship | null>(
    roots.map((member) => [member.member_id, null]),
  );
  const queue = roots.map((member) => member.member_id);
  for (let cursor = 0; cursor < queue.length; cursor++)
    for (const edge of children.get(queue[cursor]) || [])
      if (!prior.has(edge.child_member_id)) {
        prior.set(edge.child_member_id, edge);
        queue.push(edge.child_member_id);
      }
  function locate(memberId: string, relationshipId?: string): Location | null {
    const member = byId.get(memberId);
    const relationship = relationshipId
      ? byRelationship.get(relationshipId)
      : undefined;
    if (
      !member ||
      (relationshipId && relationship?.child_member_id !== memberId)
    )
      return null;
    const target = relationship?.parent_member_id || memberId;
    if (!prior.has(target)) return null;
    const ids = [target],
      edges: string[] = [];
    for (
      let edge = prior.get(target);
      edge;
      edge = prior.get(edge.parent_member_id)
    ) {
      edges.push(edge.relationship_id);
      ids.push(edge.parent_member_id);
    }
    edges.reverse();
    ids.reverse();
    if (relationship) {
      edges.push(relationship.relationship_id);
      ids.push(memberId);
    }
    if (new Set(ids).size !== ids.length) return null;
    const path = [ids[0], ...edges];
    return {
      member,
      relationship:
        relationship ||
        (edges.length ? byRelationship.get(edges.at(-1)!) : undefined),
      key: keyFor(path),
      path,
      members: ids,
    };
  }
  const rootIds = new Set(roots.map((member) => member.member_id));
  function validPath(location: Location) {
    return (
      rootIds.has(location.members[0]) &&
      location.members.every((id) => byId.has(id)) &&
      location.path.slice(1).every((id, at) => {
        const edge = byRelationship.get(id);
        return (
          edge?.parent_member_id === location.members[at] &&
          edge.child_member_id === location.members[at + 1]
        );
      })
    );
  }
  function atPath(path: string[]): Location | null {
    if (!path.length || !rootIds.has(path[0])) return null;
    const ids = [path[0]];
    let relationship: MetadataRelationship | undefined;
    for (const id of path.slice(1)) {
      relationship = byRelationship.get(id);
      if (
        !relationship ||
        relationship.parent_member_id !== ids.at(-1) ||
        ids.includes(relationship.child_member_id)
      )
        return null;
      ids.push(relationship.child_member_id);
    }
    const member = byId.get(ids.at(-1)!);
    return member
      ? { member, relationship, key: keyFor(path), path, members: ids }
      : null;
  }
  return { byId, children, parents, roots, locate, validPath, atPath };
}

export function MetadataHierarchyTree({
  viewOwner = "standalone",
  members,
  relationships,
  selectedMemberId,
  selectedRelationshipId,
  onSelect,
  onDragStart,
  onDragEnd,
  onDrop,
}: {
  viewOwner?: string;
  members: Member[];
  relationships: MetadataRelationship[];
  selectedMemberId: string;
  selectedRelationshipId: string;
  onSelect: (
    memberId: string,
    relationship: MetadataRelationship | undefined,
    accepted: () => void,
  ) => void;
  onDragStart: (memberId: string, relationship?: MetadataRelationship) => void;
  onDragEnd: () => void;
  onDrop: (memberId: string, origin: HTMLElement) => void;
}) {
  const index = useMemo(
    () => hierarchyIndex(members, relationships),
    [members, relationships],
  );
  const [view, setView] = useViewMemory(viewOwner, "metadata-hierarchy", {
    focusedKey: "",
    chosenSelection: "",
    chosenPath: "",
    query: "",
    showResults: false as boolean,
    page: 0,
    location: "",
  });
  // Expanded paths can exceed the bounded tab memory. Keep the chosen
  // occurrence and search independently so returning never silently selects
  // another occurrence just because many branches were opened.
  const [expansion, setExpansion] = useViewMemory(
    viewOwner,
    "metadata-hierarchy-expansion",
    { paths: null as string | null },
  );
  const { focusedKey, query, showResults, page } = view;
  const expanded = useMemo(
    () => new Set<string>(JSON.parse(expansion.paths || "[]")),
    [expansion.paths],
  );
  const chosenLocation = view.chosenPath
    ? index.atPath(JSON.parse(view.chosenPath))
    : null;
  const chosen = chosenLocation
    ? { selection: view.chosenSelection, location: chosenLocation }
    : null;
  function setExpanded(update: SetStateAction<Set<string>>) {
    setExpansion((current) => {
      const previous = new Set<string>(JSON.parse(current.paths || "[]"));
      const next = typeof update === "function" ? update(previous) : update;
      return { paths: JSON.stringify([...next]) };
    });
  }
  function updateView<K extends keyof typeof view>(
    field: K,
    value: (typeof view)[K],
  ) {
    setView((current) => ({ ...current, [field]: value }));
  }
  const setFocusedKey = (value: string) => updateView("focusedKey", value);
  const setQuery = (value: string) => updateView("query", value);
  const setShowResults = (value: boolean) => updateView("showResults", value);
  const setPage = (value: number) => updateView("page", value);
  function setChosen(value: { selection: string; location: Location }) {
    setView((current) => ({
      ...current,
      chosenSelection: value.selection,
      chosenPath: JSON.stringify(value.location.path),
    }));
  }
  const tree = useRef<HTMLUListElement>(null);
  const items = useRef(new Map<string, HTMLLIElement>());
  const search = useRef<HTMLInputElement>(null);
  const resultOrigin = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<string | "results" | null>(null);
  const wasTreeFocused = useRef(false);
  const initialized = useRef(expansion.paths !== null);
  const previousLocation = useRef(view.location);
  const previousOwner = useRef(viewOwner);
  const typeAhead = useRef({ text: "", time: 0 });
  const instructionsId = useId();
  const currentSelection = selectionKey(
    selectedMemberId,
    selectedRelationshipId,
  );
  const preferred =
    chosen?.selection === currentSelection ? chosen.location : null;
  const selectedLocation =
    preferred && index.validPath(preferred)
      ? preferred
      : index.locate(selectedMemberId, selectedRelationshipId);
  const currentLocation = JSON.stringify([
    currentSelection,
    selectedLocation?.key,
  ]);
  function expandPath(location: Location, includeRoots = false) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (includeRoots)
        index.roots.forEach((root) => next.add(keyFor([root.member_id])));
      for (let length = 1; length < location.path.length; length++)
        next.add(keyFor(location.path.slice(0, length)));
      return next;
    });
  }
  useEffect(() => {
    if (previousOwner.current !== viewOwner) {
      previousOwner.current = viewOwner;
      initialized.current = expansion.paths !== null;
      previousLocation.current = view.location;
    }
    if (!index.roots.length) return;
    if (!initialized.current || previousLocation.current !== currentLocation) {
      if (selectedLocation) expandPath(selectedLocation, !initialized.current);
      else if (!initialized.current)
        setExpanded(
          new Set(index.roots.map((root) => keyFor([root.member_id]))),
        );
      initialized.current = true;
      previousLocation.current = currentLocation;
      updateView("location", currentLocation);
    }
  }, [index, currentLocation, viewOwner]);

  const rows = useMemo(() => {
    const result: Row[] = [];
    const stack: Array<Omit<Row, "children" | "hasChildren">> = index.roots
      .map((member, position) => ({
        member,
        key: keyFor([member.member_id]),
        path: [member.member_id],
        members: [member.member_id],
        depth: 0,
        position: position + 1,
        size: index.roots.length,
      }))
      .reverse();
    while (stack.length) {
      const current = stack.pop()!;
      const edges = (index.children.get(current.member.member_id) || []).filter(
        (edge) => !current.members.includes(edge.child_member_id),
      );
      const children = edges.map((edge, position) => {
        const path = [...current.path, edge.relationship_id];
        return {
          member: index.byId.get(edge.child_member_id)!,
          relationship: edge,
          path,
          members: [...current.members, edge.child_member_id],
          key: keyFor(path),
          parentKey: current.key,
          depth: current.depth + 1,
          position: position + 1,
          size: edges.length,
        };
      });
      const open = expanded.has(current.key);
      result.push({
        ...current,
        hasChildren: edges.length > 0,
        children: open ? children.map((child) => child.key) : [],
      });
      if (open) stack.push(...children.reverse());
    }
    return result;
  }, [index, expanded]);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const selectedRow = rows.find(
    (row) =>
      row.key === selectedLocation?.key &&
      selectionKey(row.member.member_id, row.relationship?.relationship_id) ===
        currentSelection,
  );
  const revealedLocation = useRef<string | null>(null);
  useLayoutEffect(() => {
    const location = JSON.stringify([viewOwner, currentLocation]);
    if (showResults || !selectedRow || revealedLocation.current === location)
      return;
    const row = items.current
      .get(selectedRow.key)
      ?.querySelector<HTMLElement>(":scope > .hierarchy-tree-row");
    const scroller = tree.current?.closest<HTMLElement>(
      ".metadata-tree-scroll",
    );
    if (!row || !scroller) return;
    const bounds = row.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    if (!viewport.height || !bounds.height) return;
    revealedLocation.current = location;
    // A new representation should expose its existing selection. Scroll only
    // this panel; retain keyboard focus and subsequent manual exploration.
    revealMetadataRow(scroller, row);
  }, [viewOwner, currentLocation, selectedRow?.key, rows, showResults]);
  const tabKey = byKey.has(focusedKey)
    ? focusedKey
    : selectedRow?.key || rows[0]?.key;
  function focus(key: string | undefined) {
    if (!key) return;
    setFocusedKey(key);
    const item = items.current.get(key);
    item?.focus({ preventScroll: true });
    item
      ?.querySelector(":scope > .hierarchy-tree-row")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === "results" && showResults) {
      pendingFocus.current = null;
      if (resultOrigin.current?.isConnected) resultOrigin.current.focus();
      else search.current?.focus();
    } else if (
      target &&
      target !== "results" &&
      !showResults &&
      byKey.has(target)
    ) {
      pendingFocus.current = null;
      focus(target);
    } else if (
      !showResults &&
      wasTreeFocused.current &&
      !tree.current?.contains(document.activeElement)
    )
      focus(tabKey);
  }, [rows, showResults]);
  function toggle(row: Row) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      return next;
    });
    focus(row.key);
  }
  function select(location: Location, origin?: HTMLButtonElement) {
    onSelect(location.member.member_id, location.relationship, () => {
      setChosen({
        selection: selectionKey(
          location.member.member_id,
          location.relationship?.relationship_id,
        ),
        location,
      });
      if (origin) resultOrigin.current = origin;
      expandPath(location);
      setShowResults(false);
      pendingFocus.current = location.key;
      setFocusedKey(location.key);
    });
  }
  function keyboard(event: React.KeyboardEvent<HTMLLIElement>, row: Row) {
    if (
      event.target !== event.currentTarget ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    const at = rows.findIndex((item) => item.key === row.key);
    let handled = true;
    switch (event.key) {
      case "ArrowDown":
        focus(rows[Math.min(at + 1, rows.length - 1)]?.key);
        break;
      case "ArrowUp":
        focus(rows[Math.max(at - 1, 0)]?.key);
        break;
      case "Home":
        focus(rows[0]?.key);
        break;
      case "End":
        focus(rows.at(-1)?.key);
        break;
      case "ArrowRight":
        if (row.hasChildren) {
          if (!expanded.has(row.key)) toggle(row);
          else focus(row.children[0]);
        }
        break;
      case "ArrowLeft":
        if (row.hasChildren && expanded.has(row.key)) toggle(row);
        else focus(row.parentKey);
        break;
      case "Enter":
      case " ":
        select(row);
        break;
      case "*":
        setExpanded(
          (previous) =>
            new Set([
              ...previous,
              ...rows
                .filter(
                  (item) =>
                    item.parentKey === row.parentKey && item.hasChildren,
                )
                .map((item) => item.key),
            ]),
        );
        break;
      default: {
        if ([...event.key].length !== 1) {
          handled = false;
          break;
        }
        const now = Date.now();
        const text =
          (now - typeAhead.current.time < 700 ? typeAhead.current.text : "") +
          event.key.toLocaleLowerCase();
        typeAhead.current = { text, time: now };
        const term = [...text].every((char) => char === text[0])
          ? text[0]
          : text;
        const order = [...rows.slice(at + 1), ...rows.slice(0, at + 1)];
        const match = order.find(
          (item) =>
            item.member.name.toLocaleLowerCase().startsWith(term) ||
            item.member.member_id.toLocaleLowerCase().startsWith(term),
        );
        if (match) focus(match.key);
      }
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  const normalized = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (!normalized) return [];
    return members
      .filter((member) =>
        [member.name, member.member_id, member.short_description || ""].some(
          (text) => text.toLocaleLowerCase().includes(normalized),
        ),
      )
      .flatMap<{ member: Member; relationship?: MetadataRelationship }>(
        (member) => {
          const parents = index.parents.get(member.member_id);
          return parents?.length
            ? parents.map((edge) => ({ member, relationship: edge }))
            : [{ member, relationship: undefined }];
        },
      );
  }, [index, members, normalized]);
  const pageSize = 40;
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(matches.length / pageSize) - 1),
  );
  const rendered = new Map<string, ReactNode>();
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const selected = row.key === selectedRow?.key;
    const name = `Select ${row.member.name}${row.member.name !== row.member.member_id ? ` ${row.member.member_id}` : ""} in hierarchy${row.relationship ? ` under ${index.byId.get(row.relationship.parent_member_id)?.name || row.relationship.parent_member_id}` : ""}${row.depth > 8 ? ` Level ${row.depth + 1}` : ""}`;
    rendered.set(
      row.key,
      <li
        key={row.key}
        ref={(element) => {
          if (element) items.current.set(row.key, element);
          else items.current.delete(row.key);
        }}
        role="treeitem"
        aria-label={name}
        aria-selected={selected}
        aria-expanded={row.hasChildren ? expanded.has(row.key) : undefined}
        aria-level={row.depth + 1}
        aria-posinset={row.position}
        aria-setsize={row.size}
        tabIndex={row.key === tabKey ? 0 : -1}
        onFocus={(event) => {
          if (event.target === event.currentTarget) {
            setFocusedKey(row.key);
            wasTreeFocused.current = true;
          }
        }}
        onClick={(event) => {
          if (
            (event.target as HTMLElement).closest('[role="treeitem"]') !==
            event.currentTarget
          )
            return;
          focus(row.key);
          select(row);
        }}
        onKeyDown={(event) => keyboard(event, row)}
      >
        <div
          className="hierarchy-tree-row"
          style={{ paddingInlineStart: `${Math.min(row.depth, 8) * 14}px` }}
        >
          {row.hasChildren ? (
            <span
              className="hierarchy-disclosure"
              aria-hidden="true"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.stopPropagation();
                toggle(row);
              }}
            >
              {expanded.has(row.key) ? "−" : "+"}
            </span>
          ) : (
            <span className="hierarchy-disclosure-spacer" aria-hidden="true" />
          )}
          <div
            className={`hierarchy-tree-node${selected ? " selected" : ""}`}
            draggable
            onDragStart={() =>
              onDragStart(row.member.member_id, row.relationship)
            }
            onDragEnd={onDragEnd}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onDrop(row.member.member_id, items.current.get(row.key)!);
            }}
          >
            <strong>{row.member.name}</strong>{" "}
            {row.member.name !== row.member.member_id && (
              <small>{row.member.member_id}</small>
            )}
            {row.depth > 8 && <small>Level {row.depth + 1}</small>}
          </div>
        </div>
        {row.children.length > 0 && (
          <ul role="group">{row.children.map((key) => rendered.get(key))}</ul>
        )}
      </li>,
    );
  }
  return (
    <div className="hierarchy-navigator">
      <div className="hierarchy-find">
        <label>
          <span>Find in hierarchy</span>
          <input
            ref={search}
            type="search"
            value={query}
            placeholder="Name, ID or description"
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
              setShowResults(Boolean(event.target.value.trim()));
            }}
          />
        </label>
        {normalized && (
          <div className="hierarchy-find-actions">
            {!showResults && (
              <button
                type="button"
                onClick={() => {
                  pendingFocus.current = "results";
                  setShowResults(true);
                }}
              >
                Back to results
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setShowResults(false);
                setPage(0);
                search.current?.focus();
              }}
            >
              Clear search
            </button>
          </div>
        )}
      </div>
      <div className="hierarchy-search-results" hidden={!showResults}>
        <p role="status">
          {matches.length} results
          {matches.length > pageSize
            ? ` · ${currentPage * pageSize + 1}–${Math.min((currentPage + 1) * pageSize, matches.length)} shown`
            : ""}
        </p>
        {!matches.length ? (
          <p>No matching members in this hierarchy.</p>
        ) : (
          <div
            className="hierarchy-results-scroll"
            ref={observeMetadataViewport}
          >
            <table>
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Parent</th>
                </tr>
              </thead>
              <tbody>
                {matches
                  .slice(currentPage * pageSize, (currentPage + 1) * pageSize)
                  .map(({ member, relationship }) => (
                    <tr
                      key={selectionKey(
                        member.member_id,
                        relationship?.relationship_id,
                      )}
                    >
                      <td>
                        <button
                          type="button"
                          className="hierarchy-search-hit"
                          onClick={(event) => {
                            const location = index.locate(
                              member.member_id,
                              relationship?.relationship_id,
                            );
                            if (location) select(location, event.currentTarget);
                          }}
                        >
                          <strong>{member.name}</strong>{" "}
                          {member.name !== member.member_id && (
                            <small>{member.member_id}</small>
                          )}
                        </button>
                        {member.short_description
                          ?.toLocaleLowerCase()
                          .includes(normalized) && (
                          <p>{member.short_description}</p>
                        )}
                      </td>
                      <td>
                        {relationship ? (
                          <>
                            <span>
                              {index.byId.get(relationship.parent_member_id)
                                ?.name || relationship.parent_member_id}
                            </span>
                            {(index.byId.get(relationship.parent_member_id)
                              ?.name || relationship.parent_member_id) !==
                              relationship.parent_member_id && (
                              <small>{relationship.parent_member_id}</small>
                            )}
                          </>
                        ) : (
                          "Hierarchy root"
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
        {matches.length > pageSize && (
          <nav aria-label="Hierarchy search pages">
            <button
              type="button"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={(currentPage + 1) * pageSize >= matches.length}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </button>
          </nav>
        )}
      </div>
      <div hidden={showResults}>
        {selectedLocation && selectedLocation.members.length > 2 && (
          <details className="hierarchy-location">
            <summary>Location in hierarchy</summary>
            <p>
              {selectedLocation.members
                .map((id) => index.byId.get(id)?.name || id)
                .join(" → ")}
            </p>
          </details>
        )}
        <p id={instructionsId} className="sr-only">
          Arrow keys browse and expand. Enter or Space selects. Home and End
          reach the first and last visible member. Type a name to move within
          expanded branches.
        </p>
        <div
          className="metadata-tree-scroll"
          ref={observeMetadataTreeViewport}
          role="region"
          aria-label="Hierarchy members"
        >
          <ul
            className="hierarchy-tree"
            ref={tree}
            role="tree"
            aria-label="Hierarchy"
            aria-describedby={instructionsId}
            onBlur={(event) => {
              if (
                !event.currentTarget.contains(
                  event.relatedTarget as Node | null,
                )
              ) {
                wasTreeFocused.current = false;
                setFocusedKey(
                  selectedRow?.key ||
                    (byKey.has(focusedKey) ? focusedKey : rows[0]?.key || ""),
                );
              }
            }}
          >
            {rows
              .filter((row) => row.depth === 0)
              .map((row) => rendered.get(row.key))}
          </ul>
          {!rows.length && <p>No active members in this hierarchy.</p>}
        </div>
      </div>
    </div>
  );
}
