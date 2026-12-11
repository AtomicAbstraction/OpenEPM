# Contributing to Open EPM

Read the [PRD](docs/prd/README.md) and its [current implementation boundaries](docs/prd/14-current-state-and-open-decisions.md) before changing behavior. Submit focused pull requests with the concrete problem, resulting behavior and relevant executed checks. Discuss changes to accounting semantics, security boundaries or destructive lifecycle behavior before implementation.

## Developer setup

Use Python 3.14 and Node.js 24 for the repository checks. Install the Python development requirements in your normal user-managed development environment:

```sh
python3 -m pip install -r requirements-dev.txt
cd web-ui
npm ci
npm run build
cd ..
```

The npm dependencies are application build dependencies governed by `web-ui/package-lock.json`. A built `web-ui/dist` is required by the browser HTTP boundary source check; it is generated locally and not committed.

## Checks available in the public repository

```sh
python3 scripts/run_public_source_checks.py
python3 -m scripts.export_prd_contract_reference --check
python3 -m ruff check .
python3 -m mypy
cd web-ui
npm run check
npm test
npm run format:check
```

The source-check runner names its modules and required fixtures in `deploy/release/public-tests.manifest.json`. It clears inherited `EPM_TEST_*` settings before importing tests, so the source check does not attach to an ambient database. Native PostgreSQL tests are opt-in and report skipped in this mode. Process and Unix-socket fixtures still need ordinary local process/socket permissions. A sandbox permission refusal is not a product assertion failure.

To exercise the compiled Rules workspace, install the qualification browser tools at user/global level and run:

```sh
npm install --global playwright@1.58.2
playwright install chromium
cd web-ui
npm run browser:rules
```

On Linux, Playwright may also require the documented host libraries (`playwright install --with-deps chromium`). Do not install or change system libraries on a shared production host to run development checks.

CI also audits the pinned Python runtime dependencies and checks deterministic public-source export. Some deployment/host qualification scripts reference private historical evidence or require signed artifacts; invoking every script is not the public contributor workflow. Published source checks are explicitly bounded, not a claim of complete native acceptance.

## Implementation and evidence

Preserve exact arithmetic, current authorization, scope, idempotency and recovery. Keep one owner for each contract. Add a regression check when a change repairs a real failure mode; do not add tests that merely repeat implementation details. For user-interface changes, explain the user task and check the relevant complete interaction as well as component behavior. Identify checks that were not run and known limitations.

Run native integration only in an isolated disposable installation, with its matching source, schema, images and configuration. Never point qualification at a shared application or use direct SQL to perform business actions. Clean up owned containers, temporary credentials, volumes and build artifacts after recording the evidence needed for that run.

Do not commit secrets, business data, generated runtimes, private correspondence or website source. Preserve license notices for reused material. Contributions intentionally submitted for inclusion are under the repository's MIT license unless explicitly stated otherwise; the project owner decides inclusion and release acceptance.
