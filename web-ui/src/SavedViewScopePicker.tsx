import { useEffect, useRef, useState } from "react";
import { readSecurityProgram } from "./api";
import type { ApplicationSummary } from "./types";
import { ScopeCatalogueSearch } from "./ScopeCatalogueSearch";

export const OBJECT_CATALOG = "security.application.authorization.objects.list";
type Key = { objectType: "saved_view"; objectId: string };
type Choice = Key & { objectName: string };
type Page = {
  workspaceId: string;
  applicationId: string;
  objects: Choice[];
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
  selector: Record<string, unknown>;
  onSelect: (key: Key) => void;
};

export function SavedViewScopePicker(props: Props) {
  return (
    <SavedViewScopeChoices
      key={JSON.stringify([
        props.app.workspaceId,
        props.app.applicationId,
        props.available,
      ])}
      {...props}
    />
  );
}

function SavedViewScopeChoices({ app, available, selector, onSelect }: Props) {
  const [current, setCurrent] = useState<BrowsePage | null>(null);
  const [retainedSelection, setRetainedSelection] = useState<Choice | null>(
    null,
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [appliedQuery, setAppliedQuery] = useState("");
  const active = useRef<AbortController | null>(null);
  const selected =
    typeof selector.objectId === "string" ? selector.objectId : "";
  const choices = current?.objects ?? [];
  const selectedChoice =
    choices.find((row) => row.objectId === selected) ||
    (retainedSelection?.objectId === selected ? retainedSelection : null);
  useEffect(() => {
    if (available) void load("restart");
    return () => active.current?.abort();
  }, [available]);
  async function load(
    target: number | "restart" | "search",
    query = appliedQuery,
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
    const expectedSnapshot = restart ? undefined : current!.snapshotToken;
    const starts = restart
      ? [null]
      : index === current!.index + 1
        ? [...current!.starts.slice(0, index), after!]
        : current!.starts;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setMessage("");
    setFailed(false);
    setPending(true);
    setAppliedQuery(query);
    if (target === "restart") {
      setCurrent(null);
      setRetainedSelection(null);
    }
    try {
      const page = await readSecurityProgram<Page>(
        app,
        OBJECT_CATALOG,
        {
          limit: 50,
          ...(query ? { query } : {}),
          ...(after ? { after, expectedSnapshot } : {}),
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
        (!expected || page.snapshotToken === expected) &&
        Array.isArray(page.objects) &&
        page.objects.length <= maximum &&
        page.objects.every(
          (v, index, rows) =>
            v?.objectType === "saved_view" &&
            typeof v.objectId === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(v.objectId) &&
            typeof v.objectName === "string" &&
            v.objectName.length > 0 &&
            v.objectId >
              (index ? rows[index - 1].objectId : lower?.objectId || ""),
        ) &&
        (page.nextAfter === null ||
          (page.nextAfter?.objectType === "saved_view" &&
            page.nextAfter.objectId === page.objects.at(-1)?.objectId));
      if (!validPage(page, 50, after, expectedSnapshot))
        throw new Error("Invalid saved-view choices");
      // Resolve a persisted selection even when it is outside the browse page.
      // The lookup uses this same catalogue snapshot and never changes its ID.
      let namedSelection =
        page.objects.find((row) => row.objectId === selected) ||
        (current?.snapshotToken === page.snapshotToken ? selectedChoice : null);
      if (selected && !namedSelection) {
        const selectedPage = await readSecurityProgram<Page>(
          app,
          OBJECT_CATALOG,
          {
            keys: [{ objectType: "saved_view", objectId: selected }],
            expectedSnapshot: page.snapshotToken,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (
          !validPage(selectedPage, 1, null, page.snapshotToken) ||
          selectedPage.nextAfter !== null ||
          selectedPage.objects.some((row) => row.objectId !== selected)
        )
          throw new Error("Invalid selected saved view");
        namedSelection = selectedPage.objects[0] ?? null;
      }
      setCurrent({ ...page, starts, index, query });
      setRetainedSelection(namedSelection ?? null);
      if (selected && !namedSelection)
        setMessage(
          "The selected view is not available in the current choices.",
        );
      else if (!page.objects.length)
        setMessage(
          query
            ? `No saved views match “${query}”.`
            : "No saved views available for this scope.",
        );
    } catch {
      if (!controller.signal.aborted) {
        setCurrent(null);
        setRetainedSelection(null);
        setFailed(true);
        setMessage(
          "Saved views could not be loaded or have changed. Retry to see current choices.",
        );
      }
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return (
    <section aria-label="Saved-view choices">
      <ScopeCatalogueSearch
        label="Find saved views"
        available={available}
        pending={pending}
        applied={appliedQuery}
        onSearch={(query) => void load("search", query)}
      />
      {pending && <p role="status">Reading saved views…</p>}
      {message && <p role="status">{message}</p>}
      <label className="form-field">
        Saved view
        <select
          aria-label="Saved view"
          value={selected}
          disabled={!available || pending || !choices.length}
          onChange={(event) => {
            if (!available || pending) return;
            const choice = choices.find(
              (item) => item.objectId === event.target.value,
            );
            if (choice && choice.objectId !== selected) {
              setRetainedSelection(choice);
              onSelect({
                objectType: choice.objectType,
                objectId: choice.objectId,
              });
            }
          }}
        >
          <option value="">Select a saved view</option>
          {selected && !choices.some((row) => row.objectId === selected) && (
            <option value={selected} disabled>
              {selectedChoice
                ? `${selectedChoice.objectName} · ${selected}`
                : `Selected view · ${selected}`}
            </option>
          )}
          {choices.map((row) => (
            <option key={row.objectId} value={row.objectId}>
              {row.objectName} · {row.objectId}
            </option>
          ))}
        </select>
        {selected && (
          <span className="saved-view-selected-value" aria-hidden="true">
            {selectedChoice
              ? `${selectedChoice.objectName} · ${selected}`
              : `Selected view · ${selected}`}
          </span>
        )}
      </label>
      {current && !pending && choices.length > 0 && (
        <p role="status">
          Page {current.index + 1} · {choices.length}{" "}
          {choices.length === 1 ? "saved view" : "saved views"}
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
              Previous eligible saved views
            </button>
            <button
              type="button"
              disabled={pending || !current.nextAfter}
              onClick={() => void load(current.index + 1)}
            >
              Next eligible saved views
            </button>
          </>
        )}
        {available && (
          <button
            type="button"
            disabled={pending}
            onClick={() => void load("restart")}
          >
            {failed ? "Retry saved views" : "Refresh saved views"}
          </button>
        )}
      </div>
    </section>
  );
}
