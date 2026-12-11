# 12. Quality and acceptance

## 12.1 Evidence standard

**QA-01.** A requirement is accepted through observable behavior in a stated environment, with exact source/artifact/configuration identity. A document, generated contract, screenshot, passing test count or large suite is not proof that a product journey works. Test scope and limitations remain explicit.

Evidence progresses from contract/parser checks to isolated native persistence checks, compiled UI behavior, complete authenticated journeys and environment-specific operational qualification. Use the narrowest test that detects a concrete defect, then the end-to-end check necessary to establish the user outcome. Do not repeat broad suites without a source change, new failure or unresolved concern.

## 12.2 Required quality properties

| ID | Property | Acceptance basis |
| --- | --- | --- |
| QA-EXACT | Exactness | Known-answer decimal/presence/ordering tests, boundary values, exact readback after restart |
| QA-AUTH | Authorization | Equivalent channel refusals, cross-scope denial, late revocation, hidden-value non-disclosure |
| QA-ATOMIC | Atomicity | Inject failure around effect/revision/impact/receipt commit; observe all-or-none declared unit |
| QA-REPLAY | Original-only recovery | Interrupt acknowledgements; replay exact intent; prove one effect and changed-intent conflict |
| QA-DURABLE | Durable processing | Restart request/worker/database at declared boundaries; reconcile original accepted work |
| QA-FENCE | Concurrency | Competing stale writes, replaced worker leases and changed dependency publication refuse correctly |
| QA-BOUND | Resource bounds | Worst supported encoded rows, request/response size, expression complexity, lock/time/capacity refusal |
| QA-UX | Usability | Complete populated role tasks with recorded errors, lost context, backtracking and readability |
| QA-A11Y | Accessibility | Keyboard, focus, semantics, contrast, zoom/reflow, text spacing and meaningful announcements |
| QA-INSTALL | Reproducibility | Clean public source build, complete dependencies, real first use and retained data after restart |
| QA-OPERATE | Operational resilience | Health/diagnostics distinguish failure owners; lifecycle recovery and resource cleanup verified |
| QA-MAINTAIN | Maintainability | One semantic owner, generated-reference drift checks, bounded dependencies and retired-path removal |

## 12.3 Test design

**QA-02.** Each acceptance case identifies actor/grants, application model/data, starting state, action, expected visible result, persisted result, denial/failure branch and cleanup. Use synthetic disposable applications. Do not exercise business writes against a shared pilot or modify its database directly to make a scenario pass.

**QA-03.** Negative tests must target realistic boundary failures: stale revisions, wrong type, hidden coordinate, lost membership, duplicate intent, invalid graph, unsupported contract, late lease, failed provider call and incomplete export. A test that repeats an implementation branch without observing the required outcome is weak evidence.

**QA-04.** Exact-replay tests compare the original operation identity, effect count, receipt and data. Merely obtaining a second successful HTTP response does not establish idempotency. Recovery testing includes original admission expiry where supported and proves that a missing expired request cannot start new work.

**QA-05.** Browser checks use compiled assets from the tested package and real public workflows where the claim requires them. Mocked component tests are useful for interaction branches, but cannot certify native authentication, transaction behavior or deployed bytes. User-visible delivery requires verifying the actual local/live application, not a separately built preview.

## 12.4 Performance and data intensity

**QA-06.** Measure performance against a declared workload: members, hierarchy placements, attribute sizes/counts, fact rows, selection complexity, concurrent roles, input/output bytes and host resources. Record latency distribution, failures, queue lag, memory, database work and cleanup, not only one average response.

Distinguish a controlled synthetic result from production capacity. Improvements such as bounded attribute loading can reduce response bytes and renderer heap without proving a 300-session workload. A UI density change is evaluated through readable complete records and task completion; a smaller font or fewer pixels is not sufficient.

Before an enterprise performance claim, establish repeatable representative data, warm/cold behavior, saturation/backpressure, recovery after overload and correctness under the same load. Numerical SLOs remain an explicit product/operator decision until the environment and workload are agreed; this PRD does not invent measured targets.

## 12.5 Usability and role simulation

**QA-07.** Evaluate creators, contributors, analysts, reviewers and administrators separately because their starting questions differ. When real participants are unavailable, use documented expert role walkthroughs based on product/domain evidence. Record them as simulations, with assumptions and observed interface failures. Do not relabel them as interviews or claim measured human preference.

At minimum, inspect metadata, hierarchy, attributes, member lists, rules, data views, transfers, work, security and overall navigation with representative populated content. Include empty, loading, denied, stale, invalid, interrupted and completed states. Accessibility automation is supplemented by keyboard and native zoom inspection.

## 12.6 Release and documentation gates

**QA-08.** Public-source publication requires a complete sanitized tree, valid licenses/notices, working install/development instructions, relevant checks and byte verification against the downloaded remote source. Website publication requires route/anchor checks, source-contract reconciliation and verification of live served content. The GitHub PRD link must resolve before the website points users to it.

**QA-09.** Current-state reporting separates implemented source, current deployed software, exercised evidence, known failures and deferred qualification. A historical passing artifact cannot certify later source edits. Unfinished work remains visible instead of being removed from the status merely to make a release appear complete.

**QA-10.** The final acceptance record includes cleanup. Keep useful failures and corrective lessons concisely, without retaining unnecessary duplicate reports, credentials, test databases or executable superseded images. Owner acceptance of experience or a business policy is separate from an engineering check.
