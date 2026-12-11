import { useEffect, useRef, useState } from "react";
import { ApiError, readProgram } from "./api";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import { canReadApplicationDecisions } from "./application-navigation";
import type { ApplicationCatalog, Scope } from "./types";
import type { ApplicationDecision } from "./ApplicationDecisions";

export type DecisionSummary = Omit<
  ApplicationDecision,
  "text" | "rationale" | "sourceReference"
>;
export type DecisionPage = {
  items: DecisionSummary[];
  collectionToken: string;
  nextAfterDecisionId: string | null;
};
type ReadPosition = {
  after?: string;
  token?: string;
  history: (string | undefined)[];
};
type Catalogue = ReadPosition & {
  owner: string;
  page: DecisionPage | null;
  loading: boolean;
  error: string;
  stale: boolean;
};
const TOKEN = /^[0-9a-f]{64}$/;

// Page history holds cursors only. Every direction performs a current authorized
// read, using the same collection token, including a return to the first page.
export function useDecisionCatalogue(
  scope: Scope,
  catalog: ApplicationCatalog,
) {
  const canRead = canReadApplicationDecisions(catalog.functions);
  const owner = JSON.stringify([outcomeAuthorityKey(scope, catalog), canRead]);
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const activeRead = useRef<AbortController | null>(null);
  const [state, setState] = useState<Catalogue | null>(null);
  const current = state?.owner === owner ? state : null;

  async function load(position: ReadPosition) {
    if (!canRead || ownerRef.current !== owner) return;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    const pending: Catalogue = {
      ...position,
      owner,
      page: null,
      loading: true,
      error: "",
      stale: false,
    };
    setState(pending);
    try {
      const page = await readProgram<DecisionPage>(
        scope,
        "application.decision.list",
        {
          limit: 25,
          ...(position.after ? { afterDecisionId: position.after } : {}),
          ...(position.token
            ? { expectedCollectionToken: position.token }
            : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted || ownerRef.current !== owner) return;
      if (
        !page ||
        !Array.isArray(page.items) ||
        page.items.length > 25 ||
        !TOKEN.test(page.collectionToken) ||
        (position.token && position.token !== page.collectionToken) ||
        page.items.some(
          (row) =>
            !row ||
            typeof row.decisionId !== "string" ||
            row.decisionId === position.after,
        ) ||
        new Set(page.items.map((row) => row.decisionId)).size !==
          page.items.length ||
        (page.nextAfterDecisionId !== null &&
          (!page.nextAfterDecisionId ||
            page.nextAfterDecisionId !== page.items.at(-1)?.decisionId ||
            page.nextAfterDecisionId === position.after ||
            position.history.includes(page.nextAfterDecisionId)))
      )
        throw new Error("Invalid decision collection response");
      setState({
        ...pending,
        page,
        token: page.collectionToken,
        loading: false,
      });
    } catch (reason) {
      if (controller.signal.aborted || ownerRef.current !== owner) return;
      const stale =
        reason instanceof ApiError &&
        reason.code === "APPLICATION_DECISION_LIST_STALE";
      setState({
        ...pending,
        loading: false,
        stale,
        error: stale
          ? "The decision list changed. Reload from the first page."
          : "Decisions could not be loaded. Reload the list to try again.",
      });
    }
  }

  useEffect(() => {
    if (canRead) void load({ history: [] });
    return () => activeRead.current?.abort();
  }, [owner]);

  return {
    owner,
    page: current?.page ?? null,
    pageNumber: (current?.history.length ?? 0) + 1,
    loading: canRead && (!current || current.loading),
    error: current?.error ?? "",
    stale: current?.stale ?? false,
    canPrevious: Boolean(
      current && !current.loading && !current.stale && current.history.length,
    ),
    canNext: Boolean(
      current?.page?.nextAfterDecisionId && !current.loading && !current.stale,
    ),
    refresh: () => load({ history: [] }),
    first: () => current && load({ token: current.token, history: [] }),
    previous: () =>
      current &&
      current.history.length &&
      load({
        after: current.history.at(-1),
        token: current.token,
        history: current.history.slice(0, -1),
      }),
    next: () =>
      current?.page?.nextAfterDecisionId &&
      load({
        after: current.page.nextAfterDecisionId,
        token: current.page.collectionToken,
        history: [...current.history, current.after],
      }),
  };
}
