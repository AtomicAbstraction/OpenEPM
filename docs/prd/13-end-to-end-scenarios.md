# 13. End-to-end acceptance scenarios

These are executable acceptance designs, not claims that every case has passed against the current public tree. Use disposable identities, applications and infrastructure. Record the authorization model and discovered contracts for each run; skip-by-permission is a capability limitation, not a passed functional test. The coverage map associates scenarios with all functional domains.

## SC-01 — First operator, application and denied outsider

Actor: verified platform operator, workspace administrator and a separate ungranted user. Start with an isolated configured deployment and real OIDC provider.

1. Enroll the operator through supported bootstrap, sign in and discover current identity.
2. Create one workspace and two applications through their scoped public contracts.
3. Read the required dimensional roles and grant intended application access through its actual authorization model.
4. Sign in as the outsider and attempt catalogue and direct object reads.
5. Restart services/provider, reauthenticate and rediscover the original permitted application.

Expected: stable workspace/application identities, eight required roles, no invented business members, denied outsider and persistence across restart. Operator status alone yields no facts. Repeat an interrupted creation with the original identity and verify one application. Clean up owned applications and identities through their lifecycle.

## SC-02 — Model, hierarchy and exact placement

Actor: model designer with the required discovered functions. Create a Custom Location dimension, members North, South and Central, and two named hierarchies. Place Central under two distinct parents with identified relationships.

Browse unique members and placements separately. Rename Central, edit the description of one relationship and return from its inspector to the same model row. Attempt a cycle and a stale relationship preview. Mark an unused test axis inactive and exercise deletion with untouched versus authored attribute definitions.

Expected: rename preserves stable references, only the selected relationship changes, both placements remain understandable, cycle/stale/used-definition operations refuse atomically. The UI does not require a generic personal-review checkbox. Record desktop, narrow and zoomed navigation behavior.

## SC-03 — Typed attributes, large text and paged edits

Actor: permitted metadata editor. Populate more than one 50-row page with long IDs/names, Boolean, Decimal, Text and MemberReference attributes, including false, zero, absent and present empty values.

Open Members, search globally, navigate pages and inspect a long value by keyboard. Copy valid loaded cells and attempt copy/edit of a still-unloaded detail cell. Prepare a change spanning 51 members so review must fetch off-page baselines. Enter invalid decimal syntax, navigate to Activity and return to the same draft. Change one source value concurrently before publication. Revoke a referenced target during a paged read.

Expected: no blank substitution for unloaded data; exact typed clipboard behavior; complete proposal baselines; retained invalid draft/focus; stale write refusal; withheld reference cannot leak through sorting or predicates. No partial effect from an invalid atomic metadata change.

## SC-04 — Reusable member list and dependency retirement

Actor: selection designer. Build a list from hierarchy navigation and typed predicates with an explicit exclusion. Save, evaluate and activate it. Bind a saved view and an eligible rule/workflow consumer.

Page the list and consumer review to completion; include long rows that hit byte limits before row limits. Attempt deletion while consumers remain. Rebind each consumer through its normal current save/activation path, compare ordered member/access outcomes, then retry deletion with fresh state.

Expected: exclusions remain effective, continuation is followed despite short pages, deletion refuses current references and succeeds only after valid retirement. An interrupted list effect recovers its original receipt and does not create a second definition.

## SC-05 — Data view, exact values and submission policy

Actors: planner and reviewer with different duties. Define a saved raw data view over complete coordinates and an applicable input policy. Store `17.25000000`, explicit zero, empty text and an absent cell through their supported typed operations. Add supporting detail and verify its exact total.

Reopen the view, copy/paste permitted values, attempt a stale cell/detail replacement and submit the intended scope. Try a prohibited write after submission. Approve/reopen through eligible roles. Race two reviewed transitions against one current state.

Expected: exact readback and presence, complete coordinate context, atomic detail/total, policy-consistent editability and one winning transition. Changed-intent replay conflicts; original replay has no duplicate effect. Calculated/read-only cells remain unwritable through copied requests.

## SC-06 — Author, test, activate and run a calculation

Actor: calculation author with an approved environment. Define synthetic Revenue = Quantity × Price with explicit units, source/destination scope, missing-input rule and eight-decimal amount publication. Save/reopen the authored code, validate, inspect a private test, activate the exact source and run it.

Change source after testing and attempt stale activation. Supply a known invalid denominator to an appropriate parameterized rule. Change a relevant input after a successful publication, inspect currentness/impact and request authorized recalculation. Attempt sandbox file/network/database access using a disposable test program.

Expected: private test does not publish; exact activated source produces the known result; stale activation and known invalid input refuse; currentness reflects input change; recalculation publishes only intended scope; sandbox escape has no business effect. Retire the source and verify owned executable artifacts disappear without deleting independent facts.

## SC-07 — Assigned preparation, stale evidence and rework

Actors: administrator, contributor and reviewer in an authorization model that exposes workflow operations. Create assignments and a prepare/review workflow bound to an exact saved view and receipt condition requiring current evidence.

Start an occurrence; inspect ready/waiting work; complete preparation with an eligible numeric/calculation receipt. Change the underlying basis before review. Attempt acceptance, return work with a reason to the configured target, open the current return instructions, correct the basis, attach current evidence and complete review. Page history and inspect original receipts.

Expected: stale review is refused in the same transaction as the decision; return instructions reach the correct activity; assignment does not bypass data access; history pages do not mix occurrence snapshots. Revoke access between admission and completion and prove no transition or disclosure. Existing group-model limitations are recorded explicitly rather than bypassed.

## SC-08 — Effective access and late revocation

Actors: access administrator, delegated administrator and two group members. Define a role with application entry plus scoped reads, another with permitted writes, and a delegated assignment privilege without personal data access. Configure a restricted Entity and a hidden MemberReference target.

Inspect effective access, attempt a cross-scope read/write through Browser and MCP, combine grants that lack a same-assignment prerequisite, and explain the refusal. Queue a supported read/effect, remove membership before execution, then attempt result/receipt disclosure. Change authorization while metadata pages are in flight.

Expected: identical semantic denials across channels, no indirect hidden-value disclosure, no manufactured privilege union, no stale result publication and cleared incompatible client data. Restore access through normal administration, then reconcile the original operation under current authority.

## SC-09 — Correct, publish and completely export a transfer

Actor: data preparer. Stage synthetic CSV containing valid exact values, Unicode text and one invalid field. Read actionable diagnostics, correct the source, seal/preview and publish the intended scope. Interrupt the publication acknowledgement and reconcile the original request.

Request an authorized export; read its manifest and every payload page; compare accepted coordinate/type/presence/detail values. Cancel a separate pending transfer and inspect the retained progress. Change authority before reading another export page.

Expected: invalid input cannot silently coerce; corrected publication occurs once; complete export is proved by its terminal continuation/manifest; cancellation reports actual progress; revoked output is withheld. Remove owned staging and export artifacts under their lifecycle.

## SC-10 — Change a populated fact grain safely

Actor: authorized model administrator with read access to every source coordinate. Start with known facts and dependent views/rules. Propose a Custom axis and explicit mapping. Inspect complete impact/dependency decisions, request private replacement and read progress to a validation certificate.

Verify published reads still use the old layout. Change a dependency and attempt activation with the old review. Refresh/review, then activate an eligible exact replacement. Interrupt the activation acknowledgement and recover the original activation. In a separate run, cancel an eligible unpublished replacement.

Expected: no partial published layout, denied source access refuses the whole preview, stale activation fails, successful activation preserves exact mapped data and dependencies, and replay returns one publication. Cancelled private work leaves current business data unchanged.

## SC-11 — Schedule, delegation and partial rule execution

Actor: administrator with schedule/delegation contracts. Save an eligible exact rule schedule with explicit timing/catch-up and delegation, activate and observe an occurrence. Inspect current versus originating schedule pins. Revoke delegation before a later run.

For a checkpointed rule, interrupt after a child effect commits but before the parent records its checkpoint. Request cancellation and reconcile the original child. Replace a worker lease and allow the old worker to attempt publication.

Expected: no duplicate scheduled effect, revoked authority stops new execution/publication, parent counts distinguish confirmed checkpoints from unresolved children, cancellation does not claim rollback and the stale worker cannot publish.

## SC-12 — Original operation recovery across expiry

Actor: authorized user. For representative metadata, data, policy and workflow owners, inject interruption before acceptance, after acceptance and after commit. Preserve the exact request, signed identity, preview and scope.

Inspect original status/receipt, retry identical content, retry changed content under the same identity, and exercise supported original-only recovery after admission expiry. Separately let an unaccepted request expire and attempt dispatch. Revoke access before receipt disclosure.

Expected: one logical effect, exact original receipt, changed-content conflict, no new work under missing expired admission, current-authority denial and explicit unknown outcome where proof is unavailable. Do not generalize one owner's expiry behavior to another; use discovered replay contracts.

## SC-13 — Shared decisions and source evidence

Actor: application administrator/data preparer with eligible contracts. Create a decision and a synthetic source-evidence collection/document/record. Read them through a second authorized client. Replace the current decision and inspect its current state. Bind source evidence to a supported consumer and attempt forbidden retirement.

Expected: application-scoped persistence independent of the original client, current authorized readback, dependency-aware deletion and no outsider access. Content does not become executable instruction or confer a grant. Withdrawal/deletion cannot reverse independent fact effects implicitly.

## SC-14 — Public source, deployment and cleanup

Actor: independent developer/operator. Obtain the exact public commit/archive and follow its shipped install guide in owned infrastructure. Verify all build inputs, establish real login, complete SC-01 and an exact browser write/read, exercise controlled Python where configured, then restart database/services/provider and read the same data with a new session.

Compare the downloaded source manifest to the reviewed files. Check the GitHub PRD links and live openepm.dev entry. Record actual architecture/runtime and remaining unsupported environments. Stop and remove all run-owned services, databases, credentials, scratch and obsolete images; verify shared services/data remain unchanged.

Expected: a usable public development starting point, accurate documentation and an explicit cleanup receipt. This scenario does not certify production capacity, signed release attestation or human usability acceptance.
