# 14. Current state and open decisions

Documentation baseline: 11 December 2026. This is a specification of the current development product and its intended behavior. The scoped validation below does not certify every requirement or a production release.

## 14.1 What the specification describes

The source implements a PostgreSQL-backed multidimensional platform, browser workflows, typed MCP/application contracts, a Python SDK and isolated headless Python execution. The current migration chain reaches schema 416. The functional chapters define observable product behavior; the generated reference records 276 application, 16 workspace, one reset and 17 platform functions at this baseline.

Those are source inventories. They do not mean every function is enabled or granted in every application, that every workflow has a browser editor, or that every path is currently qualified. Live discovery resolves the applicable identity, authorization model, capabilities and deployment.

## 14.2 Material implementation boundaries

| Area | Current boundary | Consequence for a contributor or independent implementation |
| --- | --- | --- |
| Authorization models | Existing legacy direct grants and newer group/action assignments coexist under explicit contracts | Declare the application model. Do not bypass missing group action mappings with legacy admin permission. |
| Group-model coverage | Many generic source functions have `unavailable_in_group_model`; current source does not expose every legacy workflow in that model | Use the per-function reference. Complete design/enforcement/migration before claiming full group-model parity. |
| Browser coverage | Supported task workspaces coexist with inspection/client handoffs for other primitives | A public function is not proof of a full browser editor. |
| Current source versus running application | Latest source includes member identity/layout work beyond the last installed qualified package | Exact public-source validation and installed-software validation are separate. |
| Member-editor integration | The signed-in rerun verifies retained invalid drafts, exact correction/save, explicit clear, clipboard refusal and current-value readiness. A later 390 × 844 review-editor visibility check fails: the textarea bottom is 845.22 pixels after layout settles | The complete journey remains unqualified. This roughly 1.22-pixel viewport overrun is recorded separately from the passing edit/recovery behavior; it is not a claim of data loss. |
| Runtime environment | ARM64 source-build path and native OIDC are the current reference | Native AMD64/clean-Linux release claims require separate qualification. |
| Distribution | Public source development snapshot; signed binary release gates remain separate | Do not present source publication as production release approval. |
| Capacity | Scoped synthetic/native checks exist, but no current general enterprise throughput claim follows | Publish workload-specific measurements only. |
| Usability | Expert walkthroughs and scoped browser checks are not participant studies | Broad ease-of-use preference and owner experience acceptance remain distinct. |
| Backup/restore commitments | Formal stable-production retention and numerical RPO/RTO are not established by this snapshot | Operators must define and qualify a deployment policy before promising recovery objectives. |

## 14.3 Retired or excluded product ideas

The old research-ingestion catalogue/site, Generic Facts product surface, hosted Jupyter/notebook product, browser-held bearer tokens and user-facing historical object restore/execution are not current product features. Retained negative tests, migration names or bounded audit rows do not revive them.

The platform does not ship a privileged fixed accounting/consolidation engine activated by an application name. Domain-specific business models are compositions of supported primitives. Statistical forecasting templates, a general dataframe rewrite and production analytical acceleration are not established current capabilities merely because an experimental dependency or historical document mentions them.

## 14.4 Decisions that require explicit future work

1. Complete the intended group-assignment coverage for currently unavailable operations with exact target enforcement and migration evidence; do not silently broaden security in this publication task.
2. Establish which historical evidence may be disclosed to each non-administrator role under current access, without reintroducing old executable object versions.
3. Qualify representative workload/host combinations before setting concurrency, latency, capacity or recovery commitments.
4. Define accepted production backup/retention and signed-distribution policies with the required operational/legal evidence.
5. Validate role journeys with actual users when available, and distinguish that acceptance from simulated expert review.

These are current limitations and decision areas, not permission to postpone the source publication, complete PRD or accurate website documentation. An independent implementation can use the normative requirements as its target and should publish its own capability/acceptance matrix.

## 14.5 Source validation at this baseline

The application image and matching Python builder were built from the selected public checkout on ARM64. A fresh disposable PostgreSQL database and real OIDC provider exercised native sign-in, workspace/application creation, metadata creation, exact data entry and saved-view readback. An ungranted identity was denied.

The creator then configured a Python environment through the browser, saved and validated a rule, inspected its private Test without changing business data, activated it and ran it. The saved view showed exactly `131.51250001`. A deliberate source error produced a location-bound diagnostic, was corrected in the editor and validated successfully. After restarting the database, application services and identity provider, a fresh authenticated MCP read returned the same exact `131.51250001`.

The first attempt stopped at an editor geometry assertion made immediately after paste. Waiting for the render to settle, while preserving the same geometry assertion, completed the journey without a product-code change. The separate member-review viewport issue in §14.2 remains unresolved. All run-owned containers and the provider were removed; no shared application was used for this test.

The selected source also passed lint/type checks, portable source checks, SDK transport and export-closure checks. Public CI runs on the published commit; use its actual status for that commit rather than treating these local results as a blanket claim. The PRD contract reference was regenerated from the fixed source catalogue and checked for drift. Requirement IDs, local links, domain coverage and scenario references were checked separately from runtime acceptance.

These results apply to native ARM64 development infrastructure, the stated creator journey and current source/build bindings. They do not establish a clean GCP installation, AMD64 qualification, enterprise load capacity, participant-tested usability or acceptance of every scenario in chapter 13.

## 14.6 Publication and contribution

The canonical entry is [OpenEPM PRD on GitHub](https://github.com/AtomicAbstraction/OpenEPM/blob/main/docs/prd/README.md), with its [website entry](https://openepm.dev/documentation/product-requirements/). Use GitHub's commit permalink when referencing this baseline; the default-branch link follows later revisions. The website installation instructions identify their pinned source commit.

The public repository contains application source, migrations, browser, SDK, deployment/build inputs and the complete specification. It excludes private development records, credentials, business data and separate website source. Read [INSTALL.md](../../INSTALL.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md) to continue development. Runtime limitations above are open product work, not missing PRD chapters.
