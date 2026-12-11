import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, readProgram } from "./api";
import {
  PlanningPolicyRuleTable,
  PlanningPolicyRuleEditor,
} from "./PlanningPolicyRules";
import "./planning-policies.css";
import { parseParameterJson } from "./exact-parameters";
import { useGovernedEffectRecovery } from "./governed-effect-recovery";
import { MetadataReceiptRecovery } from "./MetadataReceiptRecovery";
import { useStableMutationIntentKey } from "./mutation-intent";
import protocol, {
  authoredDefinition,
  newDefinition,
  newRule,
  policyFunctions as fn,
  policyPage,
  policyRecord,
  validDefinition,
  type Definition,
  type Policy,
  type PolicyAction,
  type PolicyPage,
  type Review,
  type Rule,
} from "./planning-policy";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import { useUnsavedWork } from "./unsaved-work";
import { useViewMemory } from "./view-memory";
import { outcomeAuthorityKey } from "./ReceiptInspector";
import type { PolicyCursor } from "./planning-policy";

function restoredCursor(value: string): PolicyCursor | undefined {
  if (!value) return;
  try {
    const cursor = JSON.parse(value);
    if (
      typeof cursor.collectionToken === "string" &&
      /^[0-9a-f]{64}$/.test(cursor.collectionToken) &&
      typeof cursor.nextAfterPolicyId === "string" &&
      cursor.nextAfterPolicyId.length > 0 &&
      Array.isArray(cursor.policies) &&
      cursor.policies.length <= 25 &&
      cursor.policies.every(
        (row: { policyId?: unknown }) =>
          typeof row?.policyId === "string" && row.policyId.length > 0,
      )
    )
      return cursor;
  } catch {
    /* A missing presentation hint starts at the first page. */
  }
}

function cursorHint(cursor?: PolicyCursor) {
  return cursor
    ? JSON.stringify({
        collectionToken: cursor.collectionToken,
        nextAfterPolicyId: cursor.nextAfterPolicyId,
        policies: cursor.policies.map(({ policyId }) => ({ policyId })),
      })
    : "";
}

type Props = {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  headingActions?: ReactNode;
};
type Draft = {
  definition: Definition;
  expectedStateToken?: string;
  sourceId?: string;
};
function PolicySummary({ title, policy }: { title: string; policy: Policy }) {
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <div className="policy-definition-facts">
        <span>
          <strong>Effective from</strong> {policy.definition.effectiveFrom}
        </span>
        <span>
          <strong>Through</strong>{" "}
          {policy.definition.effectiveTo || "No end date"}
        </span>
        <span>{policy.definition.rules.length} rules</span>
      </div>
      <PlanningPolicyRuleTable rules={policy.definition.rules} />
      <details>
        <summary>Definition, references and last change</summary>
        <p>
          Last changed by {policy.actor.subjectId} on {policy.updatedAt}.
        </p>
        <p>
          State token <code>{policy.stateToken}</code>
        </p>
        <p>
          Content digest <code>{policy.canonicalDigest}</code>
        </p>
        <pre>{JSON.stringify(policy.definition, null, 2)}</pre>
      </details>
    </section>
  );
}
export function PlanningPolicies(props: Props) {
  const { app, catalog } = props;
  const context = JSON.stringify([
    app.workspaceId,
    app.applicationId,
    catalog.accessContext,
    catalog.applicationAccess.issuer,
    catalog.applicationAccess.subjectId,
    catalog.applicationAccess.authorizationModel,
    catalog.revisions.policy,
    catalog.revisions.metadata,
    catalog.revisions.security,
    Object.values(fn).map((f) => Boolean(catalog.functions[f])),
  ]);
  return (
    <PolicyWorkspace
      key={JSON.stringify([
        app.workspaceId,
        app.applicationId,
        catalog.applicationAccess.issuer,
        catalog.applicationAccess.subjectId,
      ])}
      {...props}
      context={context}
    />
  );
}
function PolicyWorkspace({
  app,
  catalog,
  context,
  headingActions,
}: Props & { context: string }) {
  const Heading = headingActions ? "h1" : "h2";
  const [page, setPage] = useState<PolicyPage | null>(null);
  const currentContext = useRef(context);
  const previousContext = useRef(context);
  useLayoutEffect(() => {
    currentContext.current = context;
  }, [context]);
  const viewOwner = JSON.stringify([
    outcomeAuthorityKey(app, catalog),
    catalog.applicationAccess.authorizationModel,
    Object.values(fn).map((functionId) =>
      Boolean(catalog.functions[functionId]),
    ),
  ]);
  const [view, setView] = useViewMemory(viewOwner, "planning-policies", {
    query: "",
    selectedId: "",
    variant: "active",
    cursor: "",
  });
  const query = view.query;
  const variant = view.variant === "pending" ? "pending" : "active";
  function setQuery(query: string) {
    setView((current) => ({ ...current, query }));
  }
  function setVariant(variant: "active" | "pending") {
    setView((current) => ({ ...current, variant }));
  }
  const initialView = useRef(view).current;
  const catalogueSearch = useRef<HTMLInputElement>(null);
  const [ruleIndex, setRuleIndex] = useState<number | null>(null);
  const ruleReturn = useRef<HTMLButtonElement | null>(null);
  const ruleCatalogue = useRef<HTMLDivElement>(null);
  const restoreRuleReturn = useRef(false);
  const catalogueReturn = useRef<HTMLButtonElement | null>(null);
  const restoreCatalogueReturn = useRef(false);
  const workspaceHeading = useRef<HTMLHeadingElement>(null);

  const [selected, setSelected] = useState<Policy | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [advanced, setAdvanced] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [stale, setStale] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const controller = useRef<AbortController | null>(null);
  const keyFor = useStableMutationIntentKey("planning-policy");
  const group =
    catalog.applicationAccess.authorizationModel === "group_assignments";
  const can = (a: keyof typeof fn) => Boolean(catalog.functions[fn[a]]);
  const identity = catalog.applicationAccess;
  const recovery = useGovernedEffectRecovery(
    app,
    catalog,
    context,
    {
      ...protocol,
      initialRefusal(reason) {
        if (
          reason instanceof ApiError &&
          [
            "PLANNING_POLICY_STATE_STALE",
            "PLANNING_POLICY_DIGEST_MISMATCH",
            "PLANNING_POLICY_EXPECTED_STATE_TOKEN_REQUIRED",
            "PLANNING_POLICY_HIERARCHY_STALE",
            "PLANNING_POLICY_ANOTHER_ACTIVE",
            "PLANNING_POLICY_ALREADY_ACTIVE",
            "PLANNING_POLICY_NOT_ACTIVE",
          ].includes(reason.code)
        )
          setStale(true);
        return protocol.initialRefusal(reason);
      },
    },
    (details) => {
      setReview(null);
      setDraft(null);
      setAdvanced(null);
      setSelected(null);
      setNotice(
        details.action === "save"
          ? "Draft saved. Activate it to apply its rules."
          : details.action === "activate"
            ? "Policy activation recorded."
            : "Policy deactivation recorded.",
      );
      void load(details.policyId);
    },
  );
  const busy = working || recovery.busy || recovery.pending;
  const locked = busy || stale;
  useEffect(() => {
    if (previousContext.current === context) return;
    previousContext.current = context;
    controller.current?.abort();
    setWorking(false);
    setReview(null);
    setStale(true);
    setError(
      "Application context changed. Reload the current policy before continuing; unsaved fields remain until you discard them.",
    );
  }, [context]);
  useEffect(() => {
    if (selected || draft || review) workspaceHeading.current?.focus();
    else if (restoreCatalogueReturn.current) {
      restoreCatalogueReturn.current = false;
      if (catalogueReturn.current?.isConnected) catalogueReturn.current.focus();
      else catalogueSearch.current?.focus();
    }
  }, [selected?.policyId, Boolean(draft), Boolean(review)]);
  useEffect(() => {
    if (ruleIndex === null && restoreRuleReturn.current) {
      restoreRuleReturn.current = false;
      if (ruleReturn.current?.isConnected) ruleReturn.current.focus();
      else ruleCatalogue.current?.querySelector("input")?.focus();
    }
  }, [ruleIndex, advanced]);

  useUnsavedWork(
    "planning-policy-definition",
    "Unsubmitted planning policy",
    Boolean(draft || review) && !recovery.pending,
  );
  function begin() {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setWorking(true);
    setError("");
    const owner = currentContext.current;
    return {
      signal: next.signal,
      current: () =>
        !next.signal.aborted &&
        controller.current === next &&
        owner === currentContext.current,
    };
  }
  async function load(id?: string, next?: PolicyCursor, restoring = false) {
    if (!can("list")) return;
    const { signal, current } = begin();
    setReview(null);
    setSelected(null);
    setPage(null);
    setStale(false);
    if (!restoring)
      setView((current) => ({
        ...current,
        selectedId: "",
        variant: "active",
        cursor: "",
      }));
    try {
      const data = await readProgram<unknown>(
        app,
        fn.list,
        {
          limit: 25,
          ...(next && {
            afterPolicyId: next.nextAfterPolicyId,
            expectedCollectionToken: next.collectionToken,
          }),
        },
        signal,
      );
      if (!current()) return;
      setPage(policyPage(data, app, next));
      setView((current) => ({ ...current, cursor: cursorHint(next) }));
      if (id && can("read")) {
        const row = await readProgram<unknown>(
          app,
          fn.read,
          { policyId: id },
          signal,
        );
        if (current()) {
          setSelected(policyRecord(row, app, id));
          setView((current) => ({ ...current, selectedId: id }));
        }
      }
    } catch (e) {
      if (current()) {
        if (
          restoring &&
          next &&
          e instanceof ApiError &&
          e.code === "PLANNING_POLICY_LIST_STALE"
        ) {
          setQuery("");
          setNotice("The policy list changed. Showing its first page.");
          void load(id);
          return;
        }
        setView((current) => ({ ...current, selectedId: "" }));
        setError(
          e instanceof ApiError && e.code === "PLANNING_POLICY_LIST_STALE"
            ? "The policy collection changed. Refresh to return to its first page."
            : e instanceof Error
              ? e.message
              : "Unable to read policies.",
        );
      }
    } finally {
      if (current()) setWorking(false);
    }
  }
  useEffect(() => {
    void load(
      initialView.selectedId || undefined,
      restoredCursor(initialView.cursor),
      true,
    );
    return () => controller.current?.abort();
  }, []);
  async function open(id: string) {
    if (locked || draft || !can("read")) return;
    setVariant("active");
    const { signal, current } = begin();
    setStale(false);
    setReview(null);
    setSelected(null);
    setView((current) => ({ ...current, selectedId: "" }));
    setNotice("");
    try {
      const data = await readProgram<unknown>(
        app,
        fn.read,
        { policyId: id },
        signal,
      );
      if (current()) {
        setSelected(policyRecord(data, app, id));
        setView((current) => ({ ...current, selectedId: id }));
      }
    } catch (e) {
      if (current())
        setError(
          e instanceof Error ? e.message : "Unable to read this policy.",
        );
    } finally {
      if (current()) setWorking(false);
    }
  }
  function edit(row?: Policy) {
    if (locked || !can("save")) return;
    setRuleIndex(row ? null : 0);
    setReview(null);
    setAdvanced(null);
    setNotice("");
    setError("");
    if (!row) {
      setSelected(null);
      setView((current) => ({ ...current, selectedId: "" }));
      setDraft({ definition: newDefinition(app) });
      return;
    }
    const copy = authoredDefinition(row);
    if (!group && row.status === "Active") {
      copy.policyId = "";
      setDraft({ definition: copy, sourceId: row.policyId });
      return;
    }
    setDraft({ definition: copy, expectedStateToken: row.stateToken });
  }
  function update(definition: Definition) {
    if (!draft || locked) return;
    setDraft({ ...draft, definition });
    setReview(null);
    setError("");
  }
  function updateRule(index: number, fields: Partial<Rule>) {
    if (!draft) return;
    update({
      ...draft.definition,
      rules: draft.definition.rules.map((r, i) =>
        i === index ? { ...r, ...fields } : r,
      ),
    });
  }
  const savedDraft =
    selected?.pendingDraft ?? (selected?.status === "Saved" ? selected : null);
  function proposed(action: PolicyAction): Review | null {
    if (
      !can(action) ||
      !identity.subjectId ||
      !identity.issuer ||
      busy ||
      stale
    )
      return null;
    let args: Record<string, unknown>, id: string;
    if (action === "save") {
      if (
        !draft ||
        advanced !== null ||
        !validDefinition(draft.definition, app) ||
        draft.sourceId === draft.definition.policyId
      )
        return null;
      id = draft.definition.policyId;
      args = {
        definition: draft.definition,
        ...(draft.expectedStateToken && {
          expectedStateToken: draft.expectedStateToken,
        }),
      };
    } else {
      const row =
        action === "activate"
          ? savedDraft
          : selected?.status === "Active"
            ? selected
            : null;
      if (draft || !row) return null;
      id = row.policyId;
      args = {
        policyId: id,
        expectedStateToken: row.stateToken,
        canonicalDigest: row.canonicalDigest,
      };
    }
    return {
      action,
      policyId: id,
      args,
      issuer: identity.issuer,
      actorId: identity.subjectId,
      groupAssigned: group,
      previousCommit: catalog.revisions.commit,
    };
  }
  function prepare(action: Exclude<PolicyAction, "save">) {
    const next = proposed(action);
    if (next) {
      setReview(next);
      setNotice("");
      setError("");
    }
  }
  async function submit(action?: "save") {
    const operation = action ? proposed(action) : review;
    if (
      !operation ||
      JSON.stringify(proposed(operation.action)) !== JSON.stringify(operation)
    )
      return;
    const program = {
      languageVersion: 2,
      function: fn[operation.action],
      arguments: operation.args,
    };
    setReview(null);
    setNotice("");
    setError("");
    await recovery.submit(
      {
        workspaceId: app.workspaceId,
        applicationId: app.applicationId,
        program,
        confirmed: true,
        idempotencyKey: keyFor([context, program]),
      },
      operation,
    );
  }
  const definition = draft?.definition;
  const inObject = Boolean(selected || draft || review);
  function leavePolicy() {
    if (busy || (draft && !window.confirm("Discard the current policy draft?")))
      return;
    setSelected(null);
    setView((current) => ({ ...current, selectedId: "" }));
    setDraft(null);
    setReview(null);
    setAdvanced(null);
    setError("");
    restoreCatalogueReturn.current = true;
  }
  return (
    <section
      className="panel planning-policy-workspace"
      aria-label="Planning policies"
    >
      <div className="section-heading-row">
        <Heading ref={workspaceHeading} tabIndex={-1}>
          {draft
            ? "Policy draft"
            : selected
              ? selected.policyId
              : "Planning policies"}
        </Heading>
        <div className="policy-heading-actions">
          {inObject && (
            <button type="button" disabled={busy} onClick={leavePolicy}>
              All policies
            </button>
          )}
          <button
            disabled={busy || !can("list")}
            onClick={() => {
              if (
                draft &&
                !window.confirm("Discard the current policy draft and reload?")
              )
                return;
              setDraft(null);
              setAdvanced(null);
              void load();
            }}
          >
            Refresh policies
          </button>
          {can("save") && !inObject && (
            <button
              className="primary"
              disabled={locked || !page}
              onClick={(event) => {
                catalogueReturn.current = event.currentTarget;
                edit();
              }}
            >
              New policy draft
            </button>
          )}
        </div>
        {headingActions}
      </div>
      {working && <p role="status">Reading policies…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {stale && (
        <section aria-label="Policy changed">
          <p>
            The policy changed. Read the current policy before preparing another
            change.
          </p>
          <button
            disabled={busy}
            onClick={() => {
              const id = selected?.policyId || draft?.definition.policyId;
              setDraft(null);
              setAdvanced(null);
              void load(id);
            }}
          >
            {draft ? "Discard local edits and reread policy" : "Reread policy"}
          </button>
        </section>
      )}
      <MetadataReceiptRecovery
        object="planning policy"
        recovery={recovery}
        onClose={() => {
          if (recovery.closeRecovery()) {
            setDraft(null);
            setAdvanced(null);
            void load();
          }
        }}
        copyReceiptCheck={() => recovery.copyReceiptCheck()}
      />
      <div hidden={inObject}>
        {page && (
          <section aria-label="Policy list" className="policy-catalogue">
            <div className="policy-rule-toolbar">
              <label>
                Find a policy on this page
                <input
                  ref={catalogueSearch}
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <span>{page.policies.length} policies on this page</span>
            </div>
            <div
              className="react-grid-scroll"
              role="region"
              aria-label="Planning policy comparison"
              tabIndex={0}
            >
              <table className="react-cube-grid policy-catalogue-grid">
                <thead>
                  <tr>
                    <th scope="col">Policy</th>
                    <th scope="col">Status</th>
                    <th scope="col">Effective period</th>
                    <th scope="col">Rules</th>
                    <th scope="col">Pending revision</th>
                  </tr>
                </thead>
                <tbody>
                  {page.policies
                    .filter((row) =>
                      row.policyId
                        .toLocaleLowerCase()
                        .includes(query.trim().toLocaleLowerCase()),
                    )
                    .map((row) => (
                      <tr key={row.policyId}>
                        <th scope="row">
                          <button
                            disabled={locked || !can("read")}
                            onClick={(event) => {
                              catalogueReturn.current = event.currentTarget;
                              void open(row.policyId);
                            }}
                          >
                            {row.policyId}
                          </button>
                        </th>
                        <td>
                          <span
                            className={
                              row.status === "Active"
                                ? "policy-state-active"
                                : "policy-state-saved"
                            }
                          >
                            {row.status === "Active" ? "Active" : "Saved draft"}
                          </span>
                        </td>
                        <td>
                          {row.definition.effectiveFrom}
                          <br />
                          through {row.definition.effectiveTo || "No end date"}
                        </td>
                        <td>{row.definition.rules.length}</td>
                        <td>
                          {row.pendingDraft
                            ? `${row.pendingDraft.definition.rules.length} rules · saved draft`
                            : "None"}
                        </td>
                      </tr>
                    ))}
                  {!page.policies.some((row) =>
                    row.policyId
                      .toLocaleLowerCase()
                      .includes(query.trim().toLocaleLowerCase()),
                  ) && (
                    <tr>
                      <td colSpan={5}>
                        {page.policies.length
                          ? "No policies on this page match this search."
                          : "No policies were found."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {page.nextAfterPolicyId && (
              <button
                disabled={locked}
                onClick={() => {
                  setQuery("");
                  void load(undefined, page);
                }}
              >
                Next policy page
              </button>
            )}
          </section>
        )}
      </div>
      {selected && !draft && !review && (
        <section aria-label="Policy details" className="policy-detail">
          <div className="policy-detail-controls">
            {selected.pendingDraft && (
              <nav aria-label="Policy versions">
                <button
                  type="button"
                  aria-current={variant === "active" ? "page" : undefined}
                  onClick={() => setVariant("active")}
                >
                  Active policy
                </button>
                <button
                  type="button"
                  aria-current={variant === "pending" ? "page" : undefined}
                  onClick={() => setVariant("pending")}
                >
                  Pending draft
                </button>
              </nav>
            )}
            <div className="policy-heading-actions">
              {can("save") && (
                <button
                  disabled={locked}
                  onClick={() => edit(selected.pendingDraft ?? selected)}
                >
                  {!group && selected.status === "Active"
                    ? "Copy to a new policy draft"
                    : savedDraft
                      ? "Edit draft"
                      : "Draft a revision"}
                </button>
              )}
              {savedDraft && can("activate") && (
                <button
                  disabled={!proposed("activate")}
                  onClick={() => prepare("activate")}
                >
                  Activate policy…
                </button>
              )}
              {selected.status === "Active" && can("deactivate") && (
                <button
                  disabled={!proposed("deactivate")}
                  onClick={() => prepare("deactivate")}
                >
                  Deactivate policy…
                </button>
              )}
            </div>
          </div>
          <PolicySummary
            policy={
              variant === "pending" && selected.pendingDraft
                ? selected.pendingDraft
                : selected
            }
            title={
              variant === "pending" && selected.pendingDraft
                ? "Pending draft"
                : selected.status === "Active"
                  ? "Active policy"
                  : "Saved draft"
            }
          />
        </section>
      )}
      {draft && definition && !recovery.pending && !review && (
        <fieldset className="policy-draft" disabled={locked}>
          <legend>Draft policy</legend>
          {draft.sourceId && (
            <p>Choose a new policy ID. The source policy stays active.</p>
          )}
          <div className="policy-draft-identity">
            <label className="form-field">
              Policy ID
              <input
                value={definition.policyId}
                readOnly={Boolean(draft.expectedStateToken)}
                onChange={(e) =>
                  update({ ...definition, policyId: e.target.value })
                }
              />
            </label>
            <label className="form-field">
              Effective from
              <input
                type="date"
                value={definition.effectiveFrom}
                onChange={(e) =>
                  update({ ...definition, effectiveFrom: e.target.value })
                }
              />
            </label>
            <label className="form-field">
              Effective through
              <input
                type="date"
                value={definition.effectiveTo ?? ""}
                onChange={(e) =>
                  update({ ...definition, effectiveTo: e.target.value || null })
                }
              />
            </label>
          </div>
          {advanced === null && (
            <>
              <div ref={ruleCatalogue} hidden={ruleIndex !== null}>
                <PlanningPolicyRuleTable
                  rules={definition.rules}
                  locked={locked}
                  onOpen={(index, trigger) => {
                    ruleReturn.current = trigger;
                    setRuleIndex(index);
                  }}
                />
              </div>
              {ruleIndex !== null && definition.rules[ruleIndex] && (
                <PlanningPolicyRuleEditor
                  key={ruleIndex}
                  app={app}
                  catalog={catalog}
                  rule={definition.rules[ruleIndex]}
                  index={ruleIndex}
                  count={definition.rules.length}
                  update={(change) => updateRule(ruleIndex, change)}
                  onBack={() => {
                    restoreRuleReturn.current = true;
                    setRuleIndex(null);
                  }}
                  onRemove={() => {
                    ruleReturn.current = null;
                    restoreRuleReturn.current = true;
                    update({
                      ...definition,
                      rules: definition.rules.filter(
                        (_, index) => index !== ruleIndex,
                      ),
                    });
                    setRuleIndex(null);
                  }}
                  onAdvanced={() => {
                    setReview(null);
                    setAdvanced(JSON.stringify(definition.rules, null, 2));
                  }}
                />
              )}
            </>
          )}
          {advanced === null ? (
            <>
              <button
                disabled={definition.rules.length >= 500}
                onClick={(event) => {
                  ruleReturn.current = event.currentTarget;
                  setRuleIndex(definition.rules.length);
                  update({
                    ...definition,
                    rules: [
                      ...definition.rules,
                      {
                        ...newRule(),
                        ...(definition.format && { levelSelector: null }),
                      },
                    ],
                  });
                }}
              >
                Add rule
              </button>
              <button
                onClick={() => {
                  setReview(null);
                  setAdvanced(JSON.stringify(definition.rules, null, 2));
                }}
              >
                {ruleIndex !== null &&
                definition.rules[ruleIndex] &&
                (Object.values(
                  definition.rules[ruleIndex].memberSelectors,
                ).some((ids) => ids.length !== 1) ||
                  definition.rules[ruleIndex].scenarioBound ||
                  definition.rules[ruleIndex].periodBound ||
                  definition.rules[ruleIndex].levelSelector)
                  ? "Edit all rules as JSON"
                  : "Edit full rule definitions"}
              </button>
            </>
          ) : (
            <>
              <label className="form-field">
                Rules JSON
                <textarea
                  rows={12}
                  value={advanced}
                  onChange={(e) => {
                    setAdvanced(e.target.value);
                    setError("");
                  }}
                />
              </label>
              <p>
                Use memberSelectors for sets of members, scenarioBound or
                periodBound for ranges, and levelSelector for a hierarchy level.
              </p>
              <button
                onClick={() => {
                  try {
                    const rules: unknown = parseParameterJson(advanced);
                    if (!Array.isArray(rules)) throw new Error();
                    const v2 = rules.some(
                      (r) => r && Object.hasOwn(r, "levelSelector"),
                    );
                    const value = {
                      ...definition,
                      rules,
                      format: v2
                        ? ("openepm-planning-workflow-policy-v2" as const)
                        : undefined,
                    };
                    if (value.format === undefined) delete value.format;
                    if (!validDefinition(value, app)) throw new Error();
                    ruleReturn.current = null;
                    restoreRuleReturn.current = true;
                    setRuleIndex(null);
                    setAdvanced(null);
                    update(value);
                  } catch {
                    setError(
                      "Check policy ID, effective dates, rule IDs, actions, duties and selector definitions.",
                    );
                  }
                }}
              >
                Use edited rules
              </button>
              <button
                onClick={() => {
                  restoreRuleReturn.current = true;
                  setAdvanced(null);
                  setError("");
                }}
              >
                Discard rule text edits
              </button>
            </>
          )}
          <button
            className="primary"
            disabled={!proposed("save")}
            onClick={() => void submit("save")}
          >
            Save draft
          </button>
          <button
            onClick={() => {
              setDraft(null);
              setAdvanced(null);
              setReview(null);
              setError("");
            }}
          >
            Discard draft edits
          </button>
        </fieldset>
      )}
      {review && (
        <section
          className="metadata-changeset-review"
          aria-label="Policy change"
        >
          <h3>
            {review.action === "activate"
              ? "Activate policy"
              : "Deactivate policy"}{" "}
            · {review.policyId}
          </h3>
          <p>
            {review.action === "activate"
              ? "These saved rules will govern cube writes when activated."
              : "Deactivation removes this policy’s restrictions on cube writes. Other access controls still apply."}
          </p>
          {review.action === "deactivate" && selected?.pendingDraft && (
            <p>The pending draft will remain available as a saved policy.</p>
          )}
          {selected && (
            <PolicySummary
              title={
                review.action === "activate"
                  ? "Policy to activate"
                  : "Policy to deactivate"
              }
              policy={
                review.action === "activate" && selected.pendingDraft
                  ? selected.pendingDraft
                  : selected
              }
            />
          )}
          <details>
            <summary>Operation details</summary>
            <pre>{JSON.stringify(review.args, null, 2)}</pre>
          </details>
          <button disabled={busy} onClick={() => void submit()}>
            {review.action === "activate"
              ? "Activate policy"
              : "Deactivate policy"}
          </button>
          <button disabled={busy} onClick={() => setReview(null)}>
            Back to policy
          </button>
        </section>
      )}
    </section>
  );
}
