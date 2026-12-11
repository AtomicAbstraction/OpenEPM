import { useDecisionCatalogue } from "./decision-catalogue";
import { canReadApplicationDecisions } from "./application-navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./decision-workspace.css";
import {
  ApiError,
  readProgram,
  readSecurityProgram,
  type AdmittedEffectPacket,
} from "./api";
import { canonicalProgramDigest } from "./canonical-program-digest";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import { receiptForActorAfterRevision } from "./ReceiptInspector";
import type { ApplicationCatalog, Scope } from "./types";
import { usePreservedDraft } from "./unsaved-work";
import {
  collectSecuritySubjectOptions,
  type SecuritySubject,
} from "./security-directory";

export type ApplicationDecision = {
  decisionId: string;
  stateToken: string;
  title: string;
  text: string;
  rationale: string;
  sourceReference: string;
  provenance: "UserDecision" | "AgentInterpretation";
  status: "Active" | "Withdrawn";
  actor: { issuer: string; subjectId: string };
  updatedAt: string;
  operationId: string;
  contentDigest: string;
};
type Draft = {
  decisionId: string;
  expectedStateToken?: string;
  title: string;
  text: string;
  rationale: string;
  sourceReference: string;
  provenance: ApplicationDecision["provenance"];
};

const decisionOutcomes = {
  "application.decision.create": "Active",
  "application.decision.replace": "Active",
  "application.decision.withdraw": "Withdrawn",
} as const;
type DecisionEffect = keyof typeof decisionOutcomes;
type DecisionAttempt = {
  decisionId: string;
  functionName: DecisionEffect;
  issuer: string;
  actorId: string;
  previousCommit: number;
};
type OriginalDecision = {
  packet: AdmittedEffectPacket;
  details: DecisionAttempt;
};
const token = /^[0-9a-f]{64}(?![\s\S])/;

function decisionResult(value: unknown, { packet, details }: OriginalDecision) {
  const reply = value as
    | (Partial<ApplicationDecision> & {
        languageVersion?: unknown;
        function?: unknown;
      })
    | null;
  const status = decisionOutcomes[details.functionName];
  if (
    reply?.languageVersion !== 2 ||
    reply.function !== details.functionName ||
    reply.operationId !== packet.body.idempotencyKey ||
    reply.decisionId !== details.decisionId ||
    reply.status !== status ||
    typeof reply.stateToken !== "string" ||
    !token.test(reply.stateToken) ||
    typeof reply.contentDigest !== "string" ||
    !token.test(reply.contentDigest)
  )
    return null;
  return status;
}

async function decisionReceipt(
  value: unknown,
  { packet, details }: OriginalDecision,
) {
  const body = packet.body;
  const receipt = receiptForActorAfterRevision(
    value,
    body.idempotencyKey,
    details.actorId,
    details.previousCommit,
  );
  const status = decisionOutcomes[details.functionName];
  if (
    receipt?.outcome.function !== details.functionName ||
    receipt.outcome.status !== status ||
    receipt.commandDigest !==
      (await canonicalProgramDigest({
        scope: [body.workspaceId, body.applicationId],
        identity: [details.issuer, details.actorId],
        program: body.program,
      }))
  )
    return null;
  return status;
}

const recoveryProtocol = {
  path: "/api/application-decision",
  tool: "execute_v2_application_decision",
  editor: "application-decision-change",
  pendingLabel: "Decision change with an unconfirmed outcome",
  functions: Object.keys(decisionOutcomes),
  subject: "decision change",
  closePrompt:
    "Close the unconfirmed decision request? Review the current decision before trying a new change.",
  initialRefusal: (reason: unknown) =>
    reason instanceof ApiError &&
    [400, 403, 404, 409, 422].includes(reason.status) &&
    (reason.code.startsWith("APPLICATION_DECISION_") ||
      [
        "APPLICATION_GRANT_REQUIRED",
        "APPLICATION_NOT_ACTIVE",
        "APPLICATION_UNAVAILABLE",
        "OPERATION_ADMISSION_EXPIRED",
        "OPERATION_ADMISSION_MISMATCH",
        "PROGRAM_VALIDATION_FAILED",
      ].includes(reason.code)),
  result: decisionResult,
  receiptResult: decisionReceipt,
};
function content(record: ApplicationDecision): Draft {
  return {
    decisionId: record.decisionId,
    expectedStateToken: record.stateToken,
    title: record.title,
    text: record.text,
    rationale: record.rationale,
    sourceReference: record.sourceReference,
    provenance: record.provenance,
  };
}
function DecisionText({
  decision,
  actorName,
  showTitle = true,
}: {
  decision: ApplicationDecision;
  actorName: string;
  showTitle?: boolean;
}) {
  return (
    <article>
      {showTitle && <h3>{decision.title}</h3>}
      <p>
        {decision.status} ·{" "}
        {decision.provenance === "UserDecision"
          ? "User decision"
          : "Agent interpretation"}
      </p>
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {decision.text}
      </p>
      {decision.rationale && (
        <p style={{ whiteSpace: "pre-wrap" }}>
          <strong>Rationale: </strong>
          {decision.rationale}
        </p>
      )}
      {decision.sourceReference && (
        <p>
          <strong>Source: </strong>
          {decision.sourceReference}
        </p>
      )}
      <p className="data-scope-note">
        Recorded by {actorName} at{" "}
        {new Date(decision.updatedAt).toLocaleString()}
      </p>
    </article>
  );
}
export function ApplicationDecisions({
  scope,
  catalog,
  onRequestTransition,
  showHeading = true,
}: {
  scope: Scope;
  catalog: ApplicationCatalog;
  onRequestTransition: (action: () => void) => void;
  showHeading?: boolean;
}) {
  const allowed = (action: string) =>
    Object.hasOwn(catalog.functions, `application.decision.${action}`);
  const canRead = canReadApplicationDecisions(catalog.functions);
  const catalogue = useDecisionCatalogue(scope, catalog);
  const page = catalogue.page;
  const readOwner = useRef(catalogue.owner);
  readOwner.current = catalogue.owner;
  const [selectedRead, setSelectedRead] = useState<{
    owner: string;
    value: ApplicationDecision;
  } | null>(null);
  const selected =
    selectedRead?.owner === catalogue.owner ? selectedRead.value : null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [comparison, setComparison] = useState<ApplicationDecision | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [subjects, setSubjects] = useState<SecuritySubject[]>([]);
  const [directoryIssuer, setDirectoryIssuer] = useState("");
  const [query, setQuery] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [readerId, setReaderId] = useState("");
  const root = useRef<HTMLElement>(null);
  const readerHeading = useRef<HTMLHeadingElement>(null);
  const draftHeading = useRef<HTMLHeadingElement>(null);
  const comparisonHeading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pageStatus = useRef<HTMLParagraphElement>(null);
  const lastSurface = useRef("");
  const alive = useRef(true);
  const readSequence = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  usePreservedDraft(
    scope.workspaceId,
    scope.applicationId,
    "application-decisions",
    "Application decision",
    draft !== null,
    draft,
    setDraft,
  );
  const recovery = useGovernedEffectRecovery(
    scope,
    catalog,
    "application-decisions",
    recoveryProtocol,
    ({ decisionId }, status) => {
      void run(async () => {
        setDraft(null);
        setComparison(null);
        setNotice(
          status === "Withdrawn"
            ? "Original decision withdrawal recorded."
            : "Original decision save recorded.",
        );
        await show(decisionId);
        await loadPage();
      });
    },
  );
  const reviewedProgram = recovery.reviewedProgram;
  const pendingDraft =
    reviewedProgram?.function === "application.decision.create" ||
    reviewedProgram?.function === "application.decision.replace"
      ? (reviewedProgram.arguments as Draft)
      : null;
  const shownDraft = pendingDraft ?? draft;
  const editingBlocked = busy || recovery.busy || recovery.pending;
  const { issuer, subjectId: actorId } = catalog.applicationAccess;
  const canAuthor = Boolean(issuer && actorId);
  const surface = shownDraft
    ? `draft:${shownDraft.decisionId}`
    : detailOpen
      ? `read:${readerId}`
      : "list";
  useLayoutEffect(() => {
    const previous = lastSurface.current;
    lastSurface.current = surface;
    if (!previous || previous === surface) return;
    if (shownDraft) draftHeading.current?.focus();
    else if (detailOpen) readerHeading.current?.focus();
    else {
      const origin = Array.from(
        root.current?.querySelectorAll<HTMLButtonElement>(
          "[data-decision-id]",
        ) ?? [],
      ).find((button) => button.dataset.decisionId === readerId);
      (origin ?? searchInput.current)?.focus();
    }
  }, [surface]);
  useLayoutEffect(() => {
    if (comparison) comparisonHeading.current?.focus();
  }, [comparison]);
  async function loadPage() {
    await catalogue.refresh();
  }
  function changePage(action: () => unknown) {
    pageStatus.current?.focus();
    void action();
  }
  useEffect(() => {
    readSequence.current += 1;
    setSelectedRead(null);
    setDetailOpen(false);
    setReaderId("");
    setQuery("");
  }, [catalogue.owner]);
  useEffect(() => {
    if (
      !Object.hasOwn(catalog.functions, "security.application.subject.list") ||
      !Object.hasOwn(catalog.functions, "security.identity.current.read")
    ) {
      setSubjects([]);
      setDirectoryIssuer("");
      return;
    }
    const controller = new AbortController();
    void Promise.all([
      collectSecuritySubjectOptions((arguments_) =>
        readSecurityProgram(
          scope,
          "security.application.subject.list",
          arguments_,
          controller.signal,
        ),
      ),
      readProgram<{ issuer: string; subjectId: string }>(
        scope,
        "security.identity.current.read",
        {},
        controller.signal,
      ),
    ])
      .then(([directory, identity]) => {
        if (controller.signal.aborted) return;
        setSubjects(directory.rows);
        setDirectoryIssuer(identity.issuer);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSubjects([]);
        setDirectoryIssuer("");
      });
    return () => controller.abort();
  }, [
    scope.workspaceId,
    scope.applicationId,
    Object.hasOwn(catalog.functions, "security.application.subject.list"),
    Object.hasOwn(catalog.functions, "security.identity.current.read"),
  ]);

  function actorName(decision: ApplicationDecision) {
    const subject =
      decision.actor.issuer === directoryIssuer
        ? subjects.find(
            (candidate) => candidate.selectionKey === decision.actor.subjectId,
          )
        : undefined;
    return subject
      ? `${subject.displayName} (${subject.username})`
      : "Directory identity unavailable";
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (reason) {
      if (alive.current)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function show(decisionId: string) {
    const sequence = ++readSequence.current;
    setReaderId(decisionId);
    setDetailOpen(true);
    setSelectedRead(null);
    let result: ApplicationDecision;
    try {
      result = await readProgram<ApplicationDecision>(
        scope,
        "application.decision.read",
        { decisionId },
      );
    } catch (reason) {
      if (
        !alive.current ||
        readOwner.current !== catalogue.owner ||
        sequence !== readSequence.current
      )
        return;
      throw reason;
    }
    if (
      alive.current &&
      readOwner.current === catalogue.owner &&
      sequence === readSequence.current
    ) {
      setSelectedRead({ owner: catalogue.owner, value: result });
      setComparison(null);
    }
  }
  async function submitDecision(
    functionName: DecisionEffect,
    arguments_:
      | Draft
      | {
          decisionId: string;
          expectedStateToken: string;
        },
  ) {
    if (!issuer || !actorId || editingBlocked) return;
    setError("");
    setNotice("");
    await recovery.submit(
      {
        ...scope,
        program: {
          languageVersion: 2,
          function: functionName,
          arguments: arguments_,
        },
        idempotencyKey: `decision-ui-${crypto.randomUUID()}`,
      },
      {
        functionName,
        decisionId: arguments_.decisionId,
        issuer,
        actorId,
        previousCommit: catalog.revisions.commit,
      },
    );
  }

  function save() {
    if (!draft) return;
    const functionName =
      draft.expectedStateToken === undefined
        ? "application.decision.create"
        : "application.decision.replace";
    void submitDecision(functionName, draft);
  }
  function change(field: keyof Draft, value: string) {
    setDraft((current) => (current ? { ...current, [field]: value } : null));
  }
  function returnToCatalogue() {
    onRequestTransition(() => {
      setDraft(null);
      setComparison(null);
      setDetailOpen(false);
    });
  }
  const queryWords = query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const visibleRows = (page?.items ?? []).filter((row) => {
    const text =
      `${row.title} ${row.decisionId} ${row.status} ${row.provenance === "UserDecision" ? "User decision" : "Agent interpretation"}`.toLocaleLowerCase();
    return queryWords.every((word) => text.includes(word));
  });
  if (!canRead) return null;
  return (
    <section
      ref={root}
      className={`panel decisions-panel ${shownDraft ? "is-editing" : detailOpen ? "is-reading" : "is-catalogue"}`}
      aria-label="Application decisions"
    >
      <div className="section-title">
        <div>
          {showHeading && <h2>Application decisions</h2>}
          <p>Decisions, their rationale and source references.</p>
        </div>
        {canAuthor && allowed("create") && (
          <button
            disabled={editingBlocked}
            onClick={() =>
              onRequestTransition(() => {
                setDraft({
                  decisionId: `decision-${crypto.randomUUID()}`,
                  title: "",
                  text: "",
                  rationale: "",
                  sourceReference: "",
                  provenance: "UserDecision",
                });
                setComparison(null);
                setError("");
              })
            }
          >
            Add decision
          </button>
        )}
      </div>
      {error && (
        <div role="alert" className="alert">
          {error}
        </div>
      )}
      {recovery.message && (
        <div role="alert" className="alert">
          {recovery.message}
        </div>
      )}
      {recovery.pending && (
        <section aria-label="Unconfirmed decision request">
          <h3>Unconfirmed decision request</h3>
          <p>Check the original receipt before reviewing another change.</p>
          <div className="button-row">
            {recovery.canCheckReceipt && (
              <>
                <button
                  disabled={recovery.busy}
                  onClick={() => void recovery.checkReceipt()}
                >
                  Check original decision receipt
                </button>
                <button
                  disabled={recovery.busy}
                  onClick={() => void recovery.copyReceiptCheck()}
                >
                  Copy receipt check for MCP
                </button>
              </>
            )}
            {recovery.retryReady && (
              <button
                disabled={recovery.busy}
                onClick={() => void recovery.retry()}
              >
                Retry original decision request
              </button>
            )}
            {recovery.canCloseRecovery && (
              <button
                disabled={recovery.busy}
                onClick={() => {
                  const original = recovery.closeRecovery();
                  if (!original) return;
                  if (pendingDraft) setDraft(pendingDraft);
                  setComparison(null);
                  void run(async () => {
                    if (original.functionName !== "application.decision.create")
                      await show(original.decisionId);
                    await loadPage();
                  });
                }}
              >
                Close unconfirmed decision request
              </button>
            )}
          </div>
        </section>
      )}
      {notice && <p role="status">{notice}</p>}
      {(detailOpen || shownDraft) && (
        <div className="decision-return">
          <button
            type="button"
            disabled={editingBlocked}
            onClick={returnToCatalogue}
          >
            ← All decisions
          </button>
        </div>
      )}
      <div className="decision-workspace">
        <div
          className="decision-catalog"
          hidden={Boolean(shownDraft)}
          aria-busy={catalogue.loading}
        >
          <label className="decision-search">
            Search loaded decisions
            <input
              ref={searchInput}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <p
            className="decision-page-status data-scope-note"
            ref={pageStatus}
            tabIndex={-1}
            role="status"
          >
            Page {catalogue.pageNumber}
            {page &&
              ` · ${visibleRows.length} of ${page.items.length} decisions on this page${page.nextAfterDecisionId ? " · More pages available" : ""}`}
          </p>
          {catalogue.error && (
            <p role="alert" className="alert">
              {catalogue.error}
            </p>
          )}
          {catalogue.loading ? (
            <p>Loading decisions…</p>
          ) : page?.items.length === 0 ? (
            <p>No decisions recorded.</p>
          ) : visibleRows.length > 0 ? (
            <ul aria-label="Loaded decisions">
              {visibleRows.map((row) => (
                <li key={row.decisionId}>
                  <button
                    data-decision-id={row.decisionId}
                    aria-current={
                      detailOpen && readerId === row.decisionId
                        ? "true"
                        : undefined
                    }
                    disabled={editingBlocked}
                    onClick={() =>
                      onRequestTransition(() => {
                        setDraft(null);
                        void run(() => show(row.decisionId));
                      })
                    }
                  >
                    {row.title}
                  </button>
                  <span>
                    {row.status} ·{" "}
                    {row.provenance === "UserDecision"
                      ? "User decision"
                      : "Agent interpretation"}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          {page && page.items.length > 0 && visibleRows.length === 0 && (
            <p>No matching decisions on this page.</p>
          )}
          <nav className="decision-pagination" aria-label="Decision pages">
            <div>
              {catalogue.pageNumber > 2 && (
                <button
                  type="button"
                  disabled={busy || catalogue.loading || catalogue.stale}
                  onClick={() => changePage(catalogue.first)}
                >
                  First page
                </button>
              )}
              <button
                type="button"
                disabled={busy || !catalogue.canPrevious}
                onClick={() => changePage(catalogue.previous)}
              >
                Previous decisions
              </button>
              <button
                type="button"
                disabled={busy || !catalogue.canNext}
                onClick={() => changePage(catalogue.next)}
              >
                Next decisions
              </button>
            </div>
            <button
              type="button"
              disabled={busy || catalogue.loading}
              onClick={() => changePage(catalogue.refresh)}
            >
              {catalogue.pageNumber > 1 || catalogue.stale
                ? "Reload from first page"
                : "Reload decisions"}
            </button>
          </nav>
        </div>
        <div className="decision-detail" hidden={!detailOpen && !shownDraft}>
          {detailOpen && !shownDraft && (
            <h3 ref={readerHeading} tabIndex={-1}>
              {selected?.title ??
                (busy ? "Loading decision…" : "Decision unavailable")}
            </h3>
          )}
          {selected && detailOpen && !shownDraft && (
            <div>
              <DecisionText
                decision={selected}
                actorName={actorName(selected)}
                showTitle={false}
              />
              <div className="button-row">
                {canAuthor && allowed("replace") && (
                  <button
                    disabled={editingBlocked}
                    onClick={() =>
                      onRequestTransition(() => {
                        setDraft(content(selected));
                        setComparison(null);
                      })
                    }
                  >
                    Edit decision
                  </button>
                )}
                {canAuthor &&
                  allowed("withdraw") &&
                  selected.status === "Active" && (
                    <button
                      disabled={editingBlocked || draft !== null}
                      onClick={() =>
                        void submitDecision("application.decision.withdraw", {
                          decisionId: selected.decisionId,
                          expectedStateToken: selected.stateToken,
                        })
                      }
                    >
                      Withdraw decision
                    </button>
                  )}
              </div>
            </div>
          )}
          {shownDraft && (
            <form
              className={comparison ? "has-comparison" : undefined}
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <h3 ref={draftHeading} tabIndex={-1}>
                {shownDraft.expectedStateToken === undefined
                  ? "New decision"
                  : "Edit current decision"}
              </h3>
              <fieldset disabled={editingBlocked || !canAuthor}>
                <label>
                  Title
                  <input
                    value={shownDraft.title}
                    maxLength={200}
                    required
                    onChange={(event) => change("title", event.target.value)}
                  />
                </label>
                <label>
                  Provenance
                  <select
                    value={shownDraft.provenance}
                    onChange={(event) =>
                      change("provenance", event.target.value)
                    }
                  >
                    <option value="UserDecision">User decision</option>
                    <option value="AgentInterpretation">
                      Agent interpretation
                    </option>
                  </select>
                </label>
                <label>
                  Decision
                  <textarea
                    value={shownDraft.text}
                    maxLength={8000}
                    required
                    rows={6}
                    onChange={(event) => change("text", event.target.value)}
                  />
                </label>
                <label>
                  Rationale (optional)
                  <textarea
                    value={shownDraft.rationale}
                    maxLength={2000}
                    rows={3}
                    onChange={(event) =>
                      change("rationale", event.target.value)
                    }
                  />
                </label>
                <label>
                  Source reference (optional)
                  <textarea
                    rows={2}
                    value={shownDraft.sourceReference}
                    maxLength={1000}
                    onChange={(event) =>
                      change("sourceReference", event.target.value)
                    }
                  />
                </label>
                <p>
                  Saving records context and the current actor. It does not
                  change cube data or activate rules.
                </p>
                <div className="button-row">
                  <button className="primary" type="submit">
                    Save decision
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onRequestTransition(() => {
                        setDraft(null);
                        setComparison(null);
                      })
                    }
                  >
                    Discard draft
                  </button>
                  {shownDraft.expectedStateToken !== undefined && (
                    <button
                      type="button"
                      onClick={() =>
                        void run(async () => {
                          const value = await readProgram<ApplicationDecision>(
                            scope,
                            "application.decision.read",
                            { decisionId: shownDraft.decisionId },
                          );
                          if (alive.current) setComparison(value);
                        })
                      }
                    >
                      Compare current decision
                    </button>
                  )}
                </div>
              </fieldset>
              {comparison && (
                <section
                  className="decision-comparison"
                  aria-label="Current saved decision"
                >
                  <h3 ref={comparisonHeading} tabIndex={-1}>
                    Current saved decision
                  </h3>
                  <DecisionText
                    decision={comparison}
                    actorName={actorName(comparison)}
                  />
                  <button
                    type="button"
                    disabled={editingBlocked}
                    onClick={() => {
                      setDraft({
                        ...shownDraft,
                        expectedStateToken: comparison.stateToken,
                      });
                      setError("");
                      setComparison(null);
                      draftHeading.current?.focus();
                    }}
                  >
                    Keep draft against current state
                  </button>
                </section>
              )}
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
