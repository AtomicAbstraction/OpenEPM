import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readSecurityProgram } from "./api";
import type { ApplicationSummary } from "./types";
import { ScopeCatalogueSearch } from "./ScopeCatalogueSearch";
import { scopeKeyBatches } from "./scope-selection-keys";

export const TAG_CATALOG = "security.application.authorization.tags.list";
type Key = { dimensionId: string; tagId: string };
type Tag = Key & { dimensionName: string; tagName: string };
type Page = {
  workspaceId: string;
  applicationId: string;
  tags: Tag[];
  snapshotToken: string;
  nextAfter: Key | null;
};
type BrowsePage = Page & {
  starts: (Key | null)[];
  index: number;
  query: string;
};
type Props = {
  app: ApplicationSummary;
  available: boolean;
  disabled: boolean;
  selector: Record<string, unknown>;
  onChange: (selector: Record<string, unknown>) => void;
};
const identity = (key: Key) => JSON.stringify([key.dimensionId, key.tagId]);
const named = (name: string, id: string) =>
  name === id ? name : `${name} · ${id}`;
const selectedPageSize = 8;

// PostgreSQL COLLATE "C" orders UTF-8 text by Unicode scalar value, not UTF-16.
function compareText(left: string, right: string) {
  const a = Array.from(left, (c) => c.codePointAt(0)!);
  const b = Array.from(right, (c) => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
function compareKeys(left: Key, right: Key) {
  return (
    compareText(left.dimensionId, right.dimensionId) ||
    compareText(left.tagId, right.tagId)
  );
}
function validId(value: unknown, maximum: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Array.from(value).length <= maximum &&
    !/[\u0000-\u001f]/.test(value) &&
    !Array.from(value).some(
      (c) => c.codePointAt(0)! >= 0xd800 && c.codePointAt(0)! <= 0xdfff,
    )
  );
}

export function DimensionTagScopePicker(props: Props) {
  return (
    <TagChoices
      key={JSON.stringify([
        props.app.workspaceId,
        props.app.applicationId,
        props.available,
      ])}
      {...props}
    />
  );
}

function TagChoices({ app, available, disabled, selector, onChange }: Props) {
  const [current, setCurrent] = useState<BrowsePage | null>(null);
  const [labels, setLabels] = useState<Tag[]>([]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [appliedQuery, setAppliedQuery] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [selectedPage, setSelectedPage] = useState(0);
  const active = useRef<AbortController | null>(null);
  const latest = useRef(selector);
  latest.current = selector;
  const selectionRegion = useRef<HTMLElement>(null);
  const restoreRemovalFocus = useRef<number | null>(null);
  const keys: Key[] = Object.entries(selector).flatMap(
    ([dimensionId, values]) =>
      Array.isArray(values)
        ? values
            .filter((v): v is string => typeof v === "string")
            .map((tagId) => ({ dimensionId, tagId }))
        : [],
  );
  const selectedIds = new Set(keys.map(identity));
  const known = new Map(
    [...labels, ...(current?.tags || [])].map((row) => [identity(row), row]),
  );
  const selected = keys.map(
    (key) =>
      known.get(identity(key)) || {
        ...key,
        dimensionName: key.dimensionId,
        tagName: key.tagId,
      },
  );
  const term = query.trim().toLocaleLowerCase();
  const matching = selected.filter(
    (row) =>
      !term ||
      `${row.dimensionName} ${row.dimensionId} ${row.tagName} ${row.tagId}`
        .toLocaleLowerCase()
        .includes(term),
  );
  const pageIndex = Math.min(
    selectedPage,
    Math.max(0, Math.ceil(matching.length / selectedPageSize) - 1),
  );
  const visible = matching.slice(
    pageIndex * selectedPageSize,
    (pageIndex + 1) * selectedPageSize,
  );
  useEffect(() => {
    if (available) void load("restart");
    return () => active.current?.abort();
  }, [available]);
  useEffect(() => {
    setLabels((previous) => {
      const remaining = previous.filter((row) =>
        selectedIds.has(identity(row)),
      );
      return remaining.length === previous.length ? previous : remaining;
    });
  }, [selector]);
  useLayoutEffect(() => {
    const index = restoreRemovalFocus.current;
    if (index === null) return;
    restoreRemovalFocus.current = null;
    const buttons =
      selectionRegion.current?.querySelectorAll<HTMLButtonElement>(
        "[data-remove-tag]",
      );
    if (buttons?.length) buttons[Math.min(index, buttons.length - 1)].focus();
    else selectionRegion.current?.focus();
  }, [selector]);

  async function load(
    target: number | "restart" | "search",
    search = appliedQuery,
  ) {
    if (!available) return;
    const restart = typeof target !== "number";
    const index = restart ? 0 : target;
    if (!restart && (!current || index < 0 || index > current.index + 1))
      return;
    const after = restart
      ? null
      : index === current!.index + 1
        ? current!.nextAfter
        : current!.starts[index];
    if (index > 0 && !after) return;
    const snapshot = restart ? undefined : current!.snapshotToken;
    const starts = restart
      ? [null]
      : index === current!.index + 1
        ? [...current!.starts.slice(0, index), after!]
        : current!.starts;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setAppliedQuery(search);
    setFailed(false);
    setMessage("");
    if (target === "restart") {
      setCurrent(null);
      setLabels([]);
      setQuery("");
      setSelectedPage(0);
    }
    try {
      const page = await readSecurityProgram<Page>(
        app,
        TAG_CATALOG,
        {
          limit: 50,
          ...(search ? { query: search } : {}),
          ...(after ? { after, expectedSnapshot: snapshot } : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const validPage = (
        page: Page,
        maximum: number,
        lower: Key | null,
        expected?: string,
      ) =>
        page.workspaceId === app.workspaceId &&
        page.applicationId === app.applicationId &&
        typeof page.snapshotToken === "string" &&
        Boolean(page.snapshotToken) &&
        (!expected || expected === page.snapshotToken) &&
        Array.isArray(page.tags) &&
        page.tags.length <= maximum &&
        page.tags.every(
          (row, i, rows) =>
            row &&
            validId(row.dimensionId, 200) &&
            validId(row.tagId, 20) &&
            typeof row.dimensionName === "string" &&
            Boolean(row.dimensionName) &&
            typeof row.tagName === "string" &&
            Boolean(row.tagName) &&
            (!(i ? rows[i - 1] : lower) ||
              compareKeys(row, i ? rows[i - 1] : lower!) > 0),
        ) &&
        (page.nextAfter === null ||
          (page.tags.length > 0 &&
            page.nextAfter?.dimensionId === page.tags.at(-1)?.dimensionId &&
            page.nextAfter?.tagId === page.tags.at(-1)?.tagId));
      if (!validPage(page, 50, after, snapshot))
        throw new Error("Invalid dimensional-tag choices");
      const namedSelections = new Map(
        [
          ...(current?.snapshotToken === page.snapshotToken
            ? [...labels, ...current.tags]
            : []),
          ...page.tags,
        ].map((row) => [identity(row), row]),
      );
      const missing = keys.filter((key) => !namedSelections.has(identity(key)));
      for (const batch of scopeKeyBatches(missing)) {
        const selectedPage = await readSecurityProgram<Page>(
          app,
          TAG_CATALOG,
          {
            keys: batch,
            expectedSnapshot: page.snapshotToken,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const requested = new Set(batch.map(identity));
        if (
          !validPage(selectedPage, batch.length, null, page.snapshotToken) ||
          selectedPage.nextAfter !== null ||
          selectedPage.tags.some((row) => !requested.has(identity(row)))
        )
          throw new Error("Invalid selected tags");
        for (const row of selectedPage.tags)
          namedSelections.set(identity(row), row);
      }
      const stillSelected = (row: Key) => {
        const values = Object.hasOwn(latest.current, row.dimensionId)
          ? latest.current[row.dimensionId]
          : undefined;
        return Array.isArray(values) && values.includes(row.tagId);
      };
      setLabels([...namedSelections.values()].filter(stillSelected));

      setCurrent({ ...page, starts, index, query: search });
      if (
        keys.some(
          (key) => stillSelected(key) && !namedSelections.has(identity(key)),
        )
      )
        setMessage(
          "Some selected tags are not available in the current choices.",
        );
      else if (!page.tags.length)
        setMessage(
          search
            ? `No available tags match “${search}”.`
            : "No eligible tags in this application.",
        );
    } catch {
      if (!controller.signal.aborted) {
        setCurrent(null);
        setLabels([]);
        setFailed(true);
        setMessage(
          "Tag choices could not be loaded or have changed. Retry to see current choices.",
        );
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  function toggle(key: Key, checked: boolean, row?: Tag) {
    if (
      disabled ||
      !available ||
      (checked &&
        (pending ||
          !current?.tags.some((value) => identity(value) === identity(key))))
    )
      return;
    const values = Object.hasOwn(selector, key.dimensionId)
      ? selector[key.dimensionId]
      : undefined;
    const previous = Array.isArray(values) ? values : [];
    if (previous.includes(key.tagId) === checked) return;
    const tags = checked
      ? [...previous, key.tagId]
      : previous.filter((value) => value !== key.tagId);
    // Computed own properties also preserve a dimension literally named __proto__.
    const next = { ...selector, [key.dimensionId]: tags };
    if (!tags.length) delete next[key.dimensionId];
    if (checked && row)
      setLabels((previous) => [
        ...previous.filter((value) => identity(value) !== identity(key)),
        row,
      ]);
    onChange(next);
  }
  const groups = new Map<string, Tag[]>();
  for (const row of current?.tags || [])
    groups.set(row.dimensionId, [...(groups.get(row.dimensionId) || []), row]);
  return (
    <div className="dimension-tag-scope-layout">
      <section
        aria-label="Selected tags"
        className="dimension-tag-selection"
        ref={selectionRegion}
        tabIndex={-1}
      >
        <h4>
          Selected tags <span>{selected.length}</span>
        </h4>
        {selected.length === 0 ? (
          <p>No tags selected.</p>
        ) : (
          <>
            {(selected.length > selectedPageSize || query) && (
              <label className="form-field">
                Find selected tags
                <input
                  type="search"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setSelectedPage(0);
                  }}
                />
              </label>
            )}
            <ul>
              {visible.map((row, index) => (
                <li key={identity(row)}>
                  <div>
                    <strong>{named(row.tagName, row.tagId)}</strong>
                    <span>{named(row.dimensionName, row.dimensionId)}</span>
                  </div>
                  <button
                    type="button"
                    data-remove-tag
                    disabled={disabled || !available}
                    aria-label={`Remove ${named(row.tagName, row.tagId)} from ${named(row.dimensionName, row.dimensionId)}`}
                    onClick={() => {
                      restoreRemovalFocus.current = index;
                      toggle(row, false);
                    }}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            {matching.length === 0 && (
              <p>No selected tags match this search.</p>
            )}
            {matching.length > selectedPageSize && (
              <>
                <p role="status">
                  {pageIndex * selectedPageSize + 1}–
                  {Math.min(
                    (pageIndex + 1) * selectedPageSize,
                    matching.length,
                  )}{" "}
                  of {matching.length} selected tags
                </p>
                <div className="inline-actions">
                  <button
                    type="button"
                    disabled={pageIndex === 0}
                    onClick={() => setSelectedPage(pageIndex - 1)}
                  >
                    Previous selected tags
                  </button>
                  <button
                    type="button"
                    disabled={
                      (pageIndex + 1) * selectedPageSize >= matching.length
                    }
                    onClick={() => setSelectedPage(pageIndex + 1)}
                  >
                    Next selected tags
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </section>
      <section
        aria-label="Available dimension tags"
        className="dimension-tag-choices"
      >
        <h4>Available tags</h4>
        <ScopeCatalogueSearch
          label="Find available tags"
          available={available}
          pending={pending}
          applied={appliedQuery}
          onSearch={(query) => void load("search", query)}
        />
        {!available && (
          <p>Tag choices are unavailable in the current context.</p>
        )}
        {pending && <p role="status">Reading dimension tags…</p>}
        {message && <p role="status">{message}</p>}
        <div
          key={current?.index ?? "empty"}
          className="dimension-tag-page"
          role="region"
          aria-label="Tag choices on this page"
          tabIndex={0}
        >
          {[...groups].map(([id, rows]) => (
            <fieldset
              className="dimension-tag-group"
              key={id}
              disabled={disabled || pending || !available}
            >
              <legend>{named(rows[0].dimensionName, id)}</legend>
              {rows.map((row) => (
                <label key={row.tagId}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(identity(row))}
                    onChange={(event) => toggle(row, event.target.checked, row)}
                  />
                  <span>{named(row.tagName, row.tagId)}</span>
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        {current && !pending && current.tags.length > 0 && (
          <p role="status">
            Page {current.index + 1} · {current.tags.length}{" "}
            {current.tags.length === 1 ? "tag" : "tags"}
            {current.query && <> matching “{current.query}”</>}
          </p>
        )}
        <div className="inline-actions">
          {current && (current.starts.length > 1 || current.nextAfter) && (
            <>
              <button
                type="button"
                disabled={pending || current.index === 0}
                onClick={() => void load(current.index - 1)}
              >
                Previous eligible tags
              </button>
              <button
                type="button"
                disabled={pending || !current.nextAfter}
                onClick={() => void load(current.index + 1)}
              >
                Next eligible tags
              </button>
            </>
          )}
          {available && (
            <button
              type="button"
              disabled={pending}
              onClick={() => void load("restart")}
            >
              {failed ? "Retry dimension tags" : "Refresh dimension tags"}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
