# Open EPM product requirements

**Specification baseline — 11 December 2026.** This functional, technical and system PRD describes the product requirements and current implementation boundaries. The complete package is maintained in the Open EPM repository and linked from openepm.dev. It is a development specification, not production-release certification.

Open EPM is a self-hosted, programmable multidimensional application platform. An application builder defines the model, data, calculations, policies and work that a team needs. People use a browser to perform supported tasks; authorized external clients can use MCP and the Python SDK to inspect and compose the platform's public operations. The application service validates and authorizes every operation and owns persistence and publication.

This PRD defines the behavior another implementation must reproduce to provide a similar product. It also identifies the current Open EPM implementation as a reference. A requirement describes intended behavior; a source reference explains one implementation; qualification evidence establishes only the particular behavior and environment actually exercised. These must remain distinguishable.

## Intended readers

- Product owners and application specialists: understand the users, workflows, business semantics, functional coverage and explicit boundaries.
- Designers: understand navigation, dense data interaction, editing and recovery across complete user journeys.
- Software architects and engineers: understand component responsibilities, data contracts, execution/state transitions, security and failure handling.
- Operators and contributors: obtain the source, understand deployment dependencies and assess current implementation limits.
- Independent implementers: reproduce externally meaningful behavior without requiring this implementation's internal file layout or the author's development environment.

## Product in one example

An application designer creates an operating plan with organizational entities, accounts, time periods and scenarios. A data preparer loads actual values and corrects rejected input. Planners enter assumptions in permitted coordinates. A calculation author publishes a rule expressing the team's chosen business policy. A reviewer receives assigned work, inspects the resulting data and evidence, and completes or returns the work. Administrators manage access and model changes; operators keep the installation available.

The product supplies the generic model, exact values, selections, computation, policies, workflow and execution controls. It does not infer a company's accounting policy from an application name. A forecasting or consolidation solution must express its business rules and mappings explicitly.

## Specification structure

| Chapter | Covers |
| --- | --- |
| [1. Product, people and outcomes](01-product-and-personas.md) | Purpose, eleven task roles, journeys, boundaries and success criteria |
| [2. Functional requirements](02-functional-requirements.md) | Nineteen domains, complete actions, refusal/recovery and acceptance |
| [3. Information and data model](03-information-and-data-model.md) | Scope, identities, grain, hierarchies, types, presence and lifecycle |
| [4. Calculation and business semantics](04-calculation-and-business-semantics.md) | Exact arithmetic, rounding, ratios, time, contribution, publication and currentness |
| [5. Interaction and navigation](05-interaction-and-navigation.md) | Role entry, defaults, dense content, wrapping, contrast, editing, recovery and accessibility |
| [6. Architecture and components](06-architecture-and-components.md) | Component ownership, fixed core, isolation, dependency direction and deployment |
| [7. API and program contracts](07-api-and-program-contracts.md) | Discovery, envelopes, complete examples, admission, paging, errors and compatibility |
| [8. Security and governance](08-security-and-governance.md) | Identity, layered authority, group/legacy models, confidentiality, sandboxing and threats |
| [9. Processing and recovery](09-processing-and-recovery.md) | Atomicity, durable work, concurrency, leases, expiry, unknown outcomes and budgets |
| [10. Integrations and extensibility](10-integrations-and-extensibility.md) | MCP/SDK clients, controlled Python, data exchange and extension acceptance |
| [11. Operations and deployment](11-operations-and-deployment.md) | Reproducible install, configuration, health, migration, recovery and cleanup |
| [12. Quality and acceptance](12-quality-and-acceptance.md) | Evidence standards, exactness, security, performance, usability and publication gates |
| [13. End-to-end scenarios](13-end-to-end-scenarios.md) | Fourteen complete acceptance designs covering users, failures and recovery |
| [14. Current state and open decisions](14-current-state-and-open-decisions.md) | Implemented boundaries, known failure, deferred qualification and publication state |
| [Public operation reference](reference.md) | Generated scoped function schemas, owner examples, routing and processing/replay contracts |

The [requirement index](requirements.json) links stable IDs to their owning sections. The [structured coverage map](coverage.json) connects functional domains to requirements, scenarios and source contracts. It records documentary coverage separately from executed acceptance. The public contract JSON is part of the specification, so an implementer can inspect exact argument/result shapes without a live installation. The prose defines behavior and rationale that schemas alone cannot express.

For a product review, read chapters 1, 2, 5, 13 and 14. For implementation, add chapters 3, 4, 6–10 and the operation reference. For installation/operation, read chapters 8, 9, 11, 12 and [INSTALL.md](../../INSTALL.md).

## Requirement conventions

Requirements have stable identifiers, purpose and observable acceptance conditions. Significant stateful operations also identify their scope, authority, preconditions, atomicity, failure outcome and retry behavior. Shared invariants are defined once and referenced by domain requirements. The generated operation contract resolves the exact per-function schema and recovery detail; it does not supersede a broader normative requirement merely because current implementation coverage is incomplete.

Use the following statuses precisely:

| Status | Meaning |
| --- | --- |
| Required | A governing product behavior; implementation and verification are recorded separately. |
| Implemented | Current source provides the behavior, with an identified contract and owner. |
| Verified in stated scope | Executed evidence covers the specific source, operation and environment named. |
| Implemented, verification pending | Source exists but the relevant current end-to-end evidence is incomplete or failed. |
| Proposed | A design option without adoption as a settled requirement. |
| Deferred | An intended capability or qualification explicitly outside the current delivered scope. |
| Retired | A former capability is excluded from the current product and must not be presented as available. |

A feature is not verified merely because its API exists. A performance target is not measured capacity. A current-state token is not a user-selectable historical object version. An operation receipt describing a prior effect is not a retained executable copy of an old business object.

## Governing invariants

1. Scope is explicit: platform, workspace, application and coordinate access cannot be substituted by a client-provided role or label.
2. Browser, MCP and SDK operations converge on the same server-owned authorization and business semantics.
3. Typed values preserve exact meaning, including numeric zero, absent values and present empty text.
4. A mutation acts on the declared current context. Stale state must lead to an explicit refusal or a documented reconciliation, not silent replacement of the user's intent.
5. Retry and uncertain-outcome recovery preserve the identity of the original operation. Recovery must not manufacture a second effect.
6. User-authored Python proposes bounded plans in an isolated environment. It cannot directly publish to the authoritative database.
7. Work reported as queued is durable. Worker completion cannot bypass current authority, lease ownership or publication preconditions.
8. Application-specific financial and operational policies are authored explicitly using supported primitives.
9. An administrator's ordinary work does not require repetitive personal declarations of trust or accountability. Concrete impact, validation and irreversible-action controls remain where the operation requires them.
10. The deployed product operates independently of the development assistant, its conversation, home-directory files and private source checkouts.

The chapters, operation contracts and scenarios together form the specification. This introductory list alone is not the complete PRD. Chapter 14 records the current-source validation scope and remaining product limitations.
