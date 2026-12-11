PYTHON ?= python3

.PHONY: unit contracts lint type web security

# Build the browser first; its HTTP boundary check reads the packaged index.
unit:
	$(PYTHON) scripts/run_public_source_checks.py

contracts:
	$(PYTHON) -m scripts.export_prd_contract_reference --check

lint:
	$(PYTHON) -m ruff check .

type:
	$(PYTHON) -m mypy

web:
	cd web-ui && npm ci && npm run check && npm test && npm run format:check && npm run build && npm run browser:rules

security:
	$(PYTHON) -m pip_audit -r requirements-postgres.lock
