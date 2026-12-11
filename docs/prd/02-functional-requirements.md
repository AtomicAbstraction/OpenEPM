# 2. Functional requirements

This chapter defines the product contract by user outcome. Requirements are normative; the [current-state chapter](14-current-state-and-open-decisions.md) separately records delivery limits. The [operation reference](reference.md) maps every public source function to its scope and authorization model. Presence in that reference does not confer access. In particular, the newer group-assignment model admits only operations with explicit action mappings; a legacy administrator workflow must not be advertised as available to a new group-assigned application without that mapping.

All mutations also obey the exact-value, authorization, concurrency and recovery requirements in chapters 3, 8 and 9. “Refuse” means no new effect for that attempt unless the operation expressly reports prior committed checkpoints. A failed response after an earlier interrupted attempt does not prove the earlier attempt had no effect.

## F01 — Platform and identity

**FR-PLATFORM-01.** A verified, enrolled platform operator can create a workspace through the platform contract. The request names the intended workspace and bootstrap authority. A caller-authored identity, email address or display name cannot establish operator entitlement. Repeating the same accepted operation returns its original result; changing the intent under the same identity fails.

**FR-PLATFORM-02.** An authorized Server Administrator can discover native users and immutable groups, create or update their descriptions and active state, assign group membership, set a temporary password and manage Server Administrator access. The identity provider owns authentication; the application directory owns its verified projection. Invalid display names fail before contacting the provider. Temporary credentials are write-only and absent from receipts, logs, retained browser recovery packets and public examples.

**FR-PLATFORM-03.** External identity-provider effects must expose an unresolved outcome when the provider cannot prove whether a write succeeded. A password-reset timeout must not trigger a blind second reset. Receipt inspection can resolve a known completed write without resending the password. Self-revocation may complete the already-authorized request under its exact transaction rules but creates no exception for subsequent requests.

Acceptance: create a disposable user with a mandatory password change; complete native login; change group membership; prove changed access on a fresh request. An operator without a business grant cannot read an application's facts. Inject a lost password-response acknowledgement and verify that recovery does not call reset again.

## F02 — Workspaces and application lifecycle

**FR-WORKSPACE-01.** A workspace administrator can discover permitted applications and create a multidimensional application in that workspace. Creation provides the eight required dimensional roles and editable semantic descriptions. It does not create an assumed business chart of accounts or grant arbitrary users access. Browser application switching clears old access-scoped results before exposing the new context.

**FR-WORKSPACE-02.** Application purge and workspace reset are explicit lifecycle operations: prepare the exact target, quiesce it, drain active work, validate incarnation/schema coverage and apply. Stale target identity, surviving workers or incomplete ownership coverage prevent destruction. Reset has a separate apply boundary; ordinary application administration does not imply authority to reset a workspace.

**FR-WORKSPACE-03.** Interrupted creation and lifecycle operations remain identifiable. The client retains the original operation, scope and request. The operator can inspect or repeat that exact operation under current authority. A catalogue refresh is a read, never a replacement creation request.

Acceptance: create two applications, mutate one through its public workflow, verify isolation, restart and read the same data. Prepare a purge, change the target incarnation or leave work active, and verify refusal without affecting the other application.

## F03 — Authorization and access explanation

**FR-SECURITY-01.** Administrators manage current application authorization as roles, actions, resource scopes and group assignments where that model is active. Assignment of administrative delegation is distinct from personal permission to use the delegated business action. Workspace administration, platform operation and application access are separate boundaries.

**FR-SECURITY-02.** An authorized reviewer can inspect effective access and ask why a particular action/resource is allowed or refused. Explanations report the relevant current assignments and predicates without revealing withheld business records. Authorization changes use current revisions and the exact reviewed change; stale reviews fail.

**FR-SECURITY-03.** Dimensional read/write policies, metadata Security Strings and security tags remain distinct typed concepts. Resource handlers enforce the complete target, not just an application-level catalogue gate. Tag inactivation is blocked while protected references still depend on it. Scope unions cannot manufacture a write/read combination that requires both privileges from the same assignment.

Acceptance: use overlapping groups, a restricted entity and separate read/write roles. Verify exact permitted and denied coordinates, hidden member references and revoked memberships. Attempt the same forbidden operation through Browser, MCP and SDK and obtain equivalent denial.

## F04 — Dimensions and members

**FR-MODEL-01.** Designers create, resolve, list, name and describe dimensions and members through stable IDs. Required role axes remain identifiable despite label changes. Custom dimensions are explicit. Member creation requires an active dimension. Empty description text clears the description; renaming preserves identity and references.

**FR-MODEL-02.** Active/inactive state, numeric kind, aggregation properties and security classifications are explicit metadata operations. The service validates their dependencies and records the resulting current revision atomically with the effect receipt. The UI explains the concrete change and any refusal; ordinary changes do not require a personal “I reviewed this” checkbox.

**FR-MODEL-03.** Deletion of an unused inactive dimension checks all dependencies. Untouched automatically created attribute placeholders can be removed with it; edited or additional definitions block deletion. A change to the fact grain of a populated application follows F08 rather than silently rewriting stored coordinates.

Acceptance: rename a referenced member and read the same fact by its stable coordinate; clear a description; try a stale status change; attempt deletion with an authored attribute. Each successful change has one effect, and each definite refusal leaves the prior state intact.

## F05 — Hierarchies and placements

**FR-HIERARCHY-01.** A dimension can have named hierarchies with an explicit default and either explicit membership or all-active membership. A relationship connects identified parent and child members in the intended hierarchy. Relationship names, status, descriptions, security and aggregation semantics belong to that relationship, not automatically to every appearance of its child.

**FR-HIERARCHY-02.** Hierarchy editing validates structural constraints, including invalid cycles and references. A multi-placement member has one business identity and distinct paths. Selection and editing must preserve the exact path when the result depends on placement. Tree navigation and financial contribution are separate interpretations.

**FR-HIERARCHY-03.** Preview/apply and build operations bind current metadata and policy. An outdated preview cannot be applied to a newly changed graph. Reads support meaningful top/root/child/descendant/parent/ancestor/sibling/leaf navigation without forcing the user to create a saved member list.

Acceptance: place one member under two parents with different relationship properties. Inspect and edit one placement; verify the other remains unchanged. Reject a cycle and a stale preview. Demonstrate unique-member and placement-result modes separately.

## F06 — Typed attributes

**FR-ATTRIBUTE-01.** Designers define attributes for dimensions, members or relationships with a stable ID, display name, semantic description, value type and declared constraints. Supported types are Boolean, Decimal, Text and MemberReference. Updates preserve declared identity and validate existing usage under the operation's contract.

**FR-ATTRIBUTE-02.** Value reads, single writes, replacement and patch operations distinguish absence, present empty text, false and exact zero. A patch changes only declared fields; replacement has its explicitly broader scope. The server refuses type, reference, length and revision violations before committing a new effect.

**FR-ATTRIBUTE-03.** Attribute-definition discovery, usage inspection and value paging remain authorization-consistent. A withheld MemberReference target is treated as absent in authorized selection, comparison, ordering and returned values. A basic member projection omits attributes; omission must never be interpreted as stored absence.

Acceptance: round-trip all four types, remove a value, store empty text, and copy exact zero/false. Change permission while reading pages and verify the client cannot merge old and new access contexts. An unloaded grid cell is neither writable as empty nor copied as blank.

## F07 — Selections and member lists

**FR-SELECTION-01.** Users can compose native navigation, typed attribute predicates, set operations and explicit inclusion/exclusion into an ordered selection. Every coordinate axis is accounted for where a complete cube selection is required. An axis selecting no members means an empty selection, not all members.

**FR-SELECTION-02.** A reusable member list has one current saved definition and explicit activation state. Save, activate, deactivate, adopt configuration and delete use their current-state contracts. Evaluation returns authorized members and current bindings; it does not grant access to their data.

**FR-SELECTION-03.** Selection preview explains resolved scope. Sealing binds a selection to its actor, application, revisions and lifetime for subsequent supported reads. Signed continuations retain their original query and context. A shorter page can still have a continuation because encoded bytes, not only row counts, bound output.

**FR-SELECTION-04.** Before deletion, users can inspect exact member-list consumers with consistent pagination. Deletion rechecks current dependencies. Rebinding a consumer follows that consumer's normal save/activation lifecycle; a read-only dependency review cannot authorize removal.

Acceptance: evaluate a list with an exclusion and shared placement; page through long records without skipping rows; revoke access mid-page; try deletion while a saved view still references the list. Verify stale continuation and dependency refusal explicitly.

## F08 — Populated model layout

**FR-LAYOUT-01.** Changing a populated fact grain requires a complete mapping from the current source and explicit decisions for affected definitions/publications. Preview requires read access to every source coordinate, including those contributing to impact counts. A denied coordinate refuses the entire preview.

**FR-LAYOUT-02.** Replacement builds privately, produces durable progress and a validation certificate, and does not change the published layout. Activation is a separate current-state operation bound to that exact certificate and dependencies. Worker publication rechecks authority and source state.

**FR-LAYOUT-03.** Cancellation requires the exact eligible state/version and cannot cancel committed activation. A worker claim, activation dependency or active lease can make cancellation unavailable. An interrupted request recovers its existing replacement/activation identity, including after admission expiry where the contract supports original-only recovery.

Acceptance: add a Custom axis and explicitly map existing coordinates to one member; verify old data remains active during private build, then verify exact transformed data after activation. Change a dependency before activation and prove refusal. Cancel eligible private work without changing published facts.

## F09 — Typed facts and supporting detail

**FR-DATA-01.** Read and write numeric or text facts at complete authorized coordinates. Numeric transport preserves decimal meaning without binary floating-point conversion. Explicit zero, absent value and empty text are separate states. A numeric sequence follows declared statement order; an atomic batch either commits its declared unit or refuses it.

**FR-DATA-02.** A cell's editability combines access, model semantics and write policy. Read-only/calculated/locked/unsupported cells explain their state. Pasting validates the intended rectangle and typed values; unrecognized syntax remains a correctable draft rather than silently changing meaning.

**FR-DATA-03.** Supporting-detail replacement binds both the cell and detail change identities. The ordered detail and its exact total publish atomically. Concurrent changes to either refuse replacement. Descriptions retain Unicode within the declared code-point limit; visible confirmation applies to the exact committed coordinate and content.

Acceptance: store and read `17.25000000`, zero, an absent cell and empty text; attempt a stale batch; edit supporting lines and verify exact total and concurrent-edit refusal. Compare all outside-scope coordinates before and after.

## F10 — Data views and queries

**FR-VIEW-01.** Users discover, save, open and delete permitted data-view definitions. A definition binds a selection, row/column layout, source/read mode, suppression and paging. Current definitions reopen meaningfully; technical source tokens are internal binding data rather than normal navigation labels.

**FR-VIEW-02.** Raw scans, aggregate queries, resolved reads, calculation publications and scenario comparisons must state what they are reading. Asynchronous queries expose status, cancellation and sealed result paging. Pending/failed queries cannot return apparently complete result rows. Reading a sealed result checks current authority and source validity.

**FR-VIEW-03.** Saved-view consumers validate the effective selection, including exclusions. Missing and stale publications are distinguishable from numeric zero. A comparison preserves both compared scopes and read modes; it does not invent a missing counterpart value.

Acceptance: save and reopen a view; page a result to its terminal cursor; invalidate a source; compare present/absent scenario cells; verify a read-only view cannot become writable through paste or a copied request.

## F11 — Import, export and staging

**FR-TRANSFER-01.** Data preparation proceeds through identified staging, bounded append/CSV append, sealing, preview and publication. The client can read staging status and cancel eligible work. Validation identifies actionable rejected records/fields without exposing unauthorized data. Publication applies the exact reviewed scope and types.

**FR-TRANSFER-02.** Governed imports and exports expose durable request/status/cancel contracts. Export manifests describe retained payload pages; continuation does not silently truncate a complete export. Unauthorized or stale reads fail without leaking remaining rows. Transfer diagnostics and attached source manifests remain inspectable under their current permissions.

**FR-TRANSFER-03.** A transfer distinguishes a completed effect, a failed unpublished unit, prior committed units and an uncertain outcome. Network recovery retains the same original identity. Repeated source chunks cannot duplicate published facts. Exported values preserve exact type/presence and supporting-detail meaning.

Acceptance: import a bounded file with a deliberate invalid record, correct it and publish; lose the acknowledgement and recover once; export every page and compare exact accepted coordinates/values. Cancel pending work and verify which effects, if any, were already committed.

## F12 — Source evidence

**FR-EVIDENCE-01.** Authorized users maintain source-evidence collections, documents and records and discover/read their current state. Evidence identifiers and lifecycle are distinct from fact coordinates. Source evidence can support an application workflow but does not, by its presence, authorize a fact or establish calculation currentness.

**FR-EVIDENCE-02.** Save/delete operations validate typed content, references, dependencies and current authority. Consumers may only disclose evidence available to the current identity. Deleting owned evidence must respect dependency rules and must not delete independent business facts.

Acceptance: attach a source record, reference it from an eligible process, inspect under allowed access, deny an outsider and exercise a blocked deletion. Export/import documentation must identify whether evidence is included or separate.

## F13 — Controlled Python

**FR-PYTHON-01.** Authors select a registered immutable environment, write readable Python, save, validate, privately test and activate the exact current source. Source, environment and parameters are bound explicitly. A successful save is not activation; a private test is not published business data.

**FR-PYTHON-02.** The editor and external clients obtain metadata guidance separately from the selected environment's actual SDK signatures. Unavailable guidance is explicit. Suggestions cannot establish runtime support; fixed validation remains authoritative. Source readback preserves authored text.

**FR-PYTHON-03.** Isolated execution emits bounded typed plans. The fixed service validates every planned effect, dependency and publication precondition. User code has no database credentials or direct publication path. Deactivation/deletion retires owned executable artifacts under dependency rules without erasing independent facts.

Acceptance: author a scoped arithmetic rule, save/reopen exact code, validate, inspect private effects, activate and run. Modify source after testing and verify stale activation fails. Attempt file/network/database escape and malformed plans; verify containment and no business effect.

## F14 — Calculations and rules

**FR-CALCULATION-01.** Expression rules, ordered sequences, published application rules and calculated members use explicit inputs, outputs and business policies. Rule reads show the current definition and execution state. Runs bind parameters and exact current publication. A sequence reports committed checkpoints rather than implying transaction-wide rollback of already committed children.

**FR-CALCULATION-02.** Calculation status exposes presence, coverage and currentness. Impact explanation is a read; recalculation is a separately admitted effect. Publication tracks dependencies and refuses stale publication. A queued run remains discoverable and cancellable under its owner's supported contract.

**FR-CALCULATION-03.** Application-specific rate, currency, time, ownership and consolidation policies are authored explicitly. The platform does not infer them from dimension names. Ratio-valued inputs are not silently added as amounts. The exact arithmetic and missing-input policy are specified in chapter 4.

Acceptance: run a scoped rule with known exact output; change an input and see stale/currentness behavior; recalculate and verify only intended scope; cancel between checkpoints and reconcile any already committed child. Reject an invalid literal denominator before admission where preparation can determine it.

## F15 — Schedules and execution delegation

**FR-SCHEDULE-01.** Schedule definitions bind an exact current rule/program, parameters, time/interval policy, catch-up policy and delegated authority. Save and activation validate current source/list/delegation bindings. Occurrence inspection identifies its originating schedule state separately from the current definition.

**FR-SCHEDULE-02.** Delegations have explicit scope, actor, state and revocation. The worker rechecks authority at execution and publication; a schedule cannot preserve a revoked grant. Cancellation requests do not imply completed rollback. Exact receipt recovery may describe an earlier creation after the delegation has been revoked.

Acceptance: create an eligible schedule, observe one occurrence, revoke delegation before a later execution and verify refusal. Replace a parameter list and prove stale schedule binding is rejected. Duplicate scheduler claims must not produce duplicate logical effects.

## F16 — Assignments and workflows

**FR-WORK-01.** Administrators define assignments and workflows from current roles, selections and destinations. Save produces the current saved definition; activation permits new starts. Active occurrences can block replacement. Deactivation stops new starts without erasing existing occurrence evidence.

**FR-WORK-02.** A contributor's worklist distinguishes ready, waiting and blocked work under current assignment and application access. Opening a task resolves the exact current destination. Waiting work does not carry an action token that falsely permits completion. Return instructions remain accessible independently of history page position.

**FR-WORK-03.** Completion satisfies the authored activity condition: an explicit business attestation or an eligible operation receipt. Receipt-backed completion checks the exact destination, selection, current access and required currentness. A custom authored attestation is distinct from a generic administrator-trust checkbox. Review can complete or return to its configured rework target with a meaningful reason.

**FR-WORK-04.** Review acceptance rechecks required prerequisite evidence in the transition transaction. Stale or undisclosable evidence blocks acceptance under the authored policy. Return remains possible when authorized. History pagination identifies the occurrence state; stale pages cannot be combined into a false snapshot.

Acceptance: start prepare/review work, complete preparation with a valid receipt, change its underlying data and verify current-evidence review fails; return with instructions, correct, reattach eligible evidence and complete. Withdraw application access before a transition and prove no disclosure or completion.

## F17 — Input policy and submission

**FR-PLANNING-01.** Write policies define the permitted input grain and transition behavior. Save, inspect, activate and deactivate are explicit current-state operations. Cell editability and fixed-core writes use the same effective policy.

**FR-PLANNING-02.** Lock, submit, approve and reopen act on an exact reviewed cube scope with current state and duty checks. Concurrent decisions cannot both win against one state. Signed admission identifies the original intent; recovery does not issue a fresh transition merely because the response was lost.

Acceptance: enter permitted data, submit, refuse a prohibited later write, approve/reopen through eligible roles, and verify the intended restored editability. Race two reviewed transitions and observe one winner and one stale refusal, with no extra receipt.

## F18 — Shared application decisions

**FR-DECISION-01.** Authorized administrators create, replace, withdraw, list and read an application-scoped current decision log. It communicates application operating decisions to eligible clients and survives any particular external assistant session. Its content is application data, not executable instruction or a grant.

Acceptance: record and replace a decision through one authorized client, read it through another, and deny an outsider. Withdrawing it does not implicitly reverse unrelated model/data effects.

## F19 — State, operations and activity

**FR-OPERATION-01.** Application state exposes the current revision context needed by clients. Operation receipts describe exact original effects. Job/task reads and events distinguish pending, running, completed, refused, cancelled and unresolved outcomes as the owning contract defines them. Status labels cannot promise more atomicity than the actual publication boundary.

**FR-OPERATION-02.** Projection reconstruction and cleanup are governed technical operations, never an alternate business-write API. Recovery reuses authoritative facts, current definitions and exact operation identity. It cannot resurrect retired object versions or bypass current security.

Acceptance: interrupt an admitted operation before and after commit; inspect and reconcile its original identity; verify one effect and correct status. Restart workers during a durable task and prove that a stale lease cannot publish. Current receipt disclosure must still require current authority.

## Cross-domain completeness rule

For every implementation claiming this PRD, supply a capability matrix covering each requirement, each supported interface, the active authorization model and an executable acceptance scenario. Unsupported functionality must be explicit before users enter a dead-end workflow. Contract presence, screenshot coverage and a count of tests are not substitutes for these results.
