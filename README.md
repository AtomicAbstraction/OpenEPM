# Open EPM

Open EPM is a self-hosted, programmable multidimensional application platform for planning, forecasting, operational analysis and consolidation. Application builders define dimensions, data, calculations, access and workflows. People work through a browser; authorized clients use MCP and the Python SDK. Fixed Python and PostgreSQL services authorize, validate and execute every effect.

**This repository is a development source snapshot, not a qualified production release.** It includes the application, migrations, browser, SDK, deployment components and product requirements. The [current-state chapter](docs/prd/14-current-state-and-open-decisions.md) identifies implementation gaps and qualification limits. Publishing source does not establish enterprise capacity or platform certification.

## Start here

- [Product requirements: functional, technical and system specification](docs/prd/README.md)
- [Install and run from source](INSTALL.md)
- [Contribute and run checks](CONTRIBUTING.md)
- [User, administrator and API documentation](https://openepm.dev/documentation/)
- [Exact public operation contracts](docs/prd/reference.md)
- [Security reporting](SECURITY.md) and [MIT license](LICENSE)

## What the platform provides

- Application-scoped metadata, mandatory semantic axes, custom dimensions, member attributes, hierarchies and reusable member lists.
- Exact numeric, text and structured values; explicit zero/empty/absent semantics; scoped grids, supporting detail, import and export.
- Typed expressions and user-authored Python rules with validation, private Test, activation, governed execution and publication receipts.
- Schedules, assignments, workflow occurrences, durable tasks, cancellation and reconciliation of uncertain outcomes.
- OIDC identity, application and dimensional authority, isolated Python execution and server-side enforcement shared by browser and MCP.

Financial policies are authored using these primitives. An application name does not select a hidden accounting engine. The current legacy and group-assignment authorization models have different operation coverage; live discovery and the per-function contracts describe availability.

## Source map

| Path | Responsibility |
| --- | --- |
| `epm_core/` | Fixed application validation, authorization, calculation, persistence and processing |
| `schema/postgres/` | Authoritative schema and migrations |
| `openepm/` | Database-neutral Python SDK and client transport |
| `platform_postgres_*.py` | Scoped MCP and HTTP entry points |
| `web-ui/` | Browser application and component checks |
| `deploy/` | Source builds, identity, proxy, sandbox and release components |
| `scripts/` | Build, validation, deployment and qualification tools |
| `tests/` | Published source-contract checks and their fixtures |
| `docs/prd/` | Product specification, scenarios and generated contracts |

The public repository excludes the development input ledger, private coordination/evidence, credentials, business data, runtime state and the separate website source. Some operator qualification tools require an explicitly configured disposable environment; they are not ordinary source checks. See the contribution guide for the supported public check entry point.

## Development boundary

Use disposable installations and applications for development. Business changes must pass through the authorized browser or MCP/application-language workflow and fixed validation. Do not operate shared applications through direct database scripts. Native AMD64, clean-host signed releases, sustained concurrency and physical 500-GB qualification remain separate, unfulfilled release gates. The product runtime does not require Codex or the author's development environment.
