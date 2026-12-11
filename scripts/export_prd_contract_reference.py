#!/usr/bin/env python3
"""Export the current public contracts for the repository PRD without a database.

Uses the same catalog projection as the website reference. No deployment,
identity, effective grant or business data is inspected by this command.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.generate_public_mcp_reference import public_catalogs


def render() -> dict[str, str]:
    application, _, workspace, reset, platform, operations = public_catalogs()
    scopes = {"application": application, "workspace": workspace,
              "reset": reset, "platform": platform}
    files = {}
    counts = {scope: len(functions) for scope, functions in scopes.items()}
    digest = hashlib.sha256(json.dumps(scopes, sort_keys=True,
                                      separators=(",", ":")).encode()).hexdigest()
    lines = ["# Public operation reference", "",
             "Generated from the same fixed public catalog projection as the website. "
             "These are source contracts, not the functions granted to a particular user. "
             "Live discovery is authoritative for current scope and authorization.", "",
             f"Contract content SHA-256: `{digest}`.", "",
             "The four JSON files retain complete published function contracts, schemas, "
             "owner examples and transport routes. Examples marked fixture-only require "
             "current authorized identities, objects and revision bindings. Never run "
             "an example mutation against shared data unchanged.", "",
             "The processing reference adds execution, recovery and group-assignment "
             "conditions. `unavailable_in_group_model` describes the newer group-assignment "
             "model, not universal retirement of that function. A legacy application can "
             "have different eligibility. A group action gate still requires target-level checks.", ""]
    for scope, functions in scopes.items():
        payload = {"format": "openepm-prd-function-reference-v1", "scope": scope,
                   "sourceContractDigest": digest, "functions": functions}
        files[f"contracts/{scope}.json"] = json.dumps(
            payload, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
        lines += [f"## {scope.capitalize()} — {len(functions)} functions", "",
                  f"[Complete {scope} contracts](contracts/{scope}.json)", "",
                  "| Function | Mode | Required permission in legacy projection | Group assignment gate |",
                  "| --- | --- | --- | --- |"]
        for name, spec in sorted(functions.items()):
            operation = operations[name]
            gate = operation.get("groupAssignmentAdmission", {})
            if gate.get("status") == "action_gate":
                summary = " AND ".join(" / ".join(c["anyAction"])
                                       for c in gate["allOf"])
            else:
                summary = gate.get("status", "Separate scope authority")
            fields = (name, spec.get("mode", operation.get("mode", "See contract")),
                      spec.get("permission", operation.get("permission", "See contract")), summary)
            lines.append("| " + " | ".join(str(v).replace("|", "\\|") for v in fields) + " |")
        lines.append("")
    # Function JSON already owns the schemas. Avoid a second multi-megabyte
    # copy; retain every other processing field and a precise schema reference.
    processing = {}
    for name, operation in sorted(operations.items()):
        scope = next(s for s, functions in scopes.items() if name in functions)
        processing[name] = {
            k: v for k, v in operation.items() if k != "structuralSchemas"
        }
        processing[name]["functionContract"] = {
            "file": f"{scope}.json", "function": name,
            "structuralSchemaScope": operation.get("structuralSchemas", {}).get("resultSchemaScope")}
    files["contracts/processing.json"] = json.dumps({
        "format": "openepm-prd-processing-reference-v1", "contractCounts": counts,
        "sourceContractDigest": digest, "operations": processing},
        ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    lines += ["## Reading and regenerating the reference", "",
              "[Processing and recovery contracts](contracts/processing.json) are keyed "
              "by exact function name. Follow `functionContract.file` for the full "
              "function schema; `schemaCoverage` distinguishes structural schemas from "
              "descriptive contracts. Do not interpret prose descriptions as JSON Schema.", "",
              "Run `python -m scripts.export_prd_contract_reference` from the repository "
              "root to regenerate, or add `--check` to detect drift. This reads source "
              "registrations only and requires the project's Python dependencies; it "
              "does not connect to a database or identity provider.", ""]
    files["reference.md"] = "\n".join(lines)
    return files


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    output = ROOT / "docs/prd"
    files = render()
    stale = []
    for relative, content in files.items():
        path = output / relative
        if args.check:
            if not path.is_file() or path.read_text(encoding="utf-8") != content:
                stale.append(relative)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8")
    if stale:
        raise SystemExit("PRD contracts differ from source: " + ", ".join(stale))
    print(json.dumps({"status": "current" if args.check else "generated",
                      "files": len(files)}))


if __name__ == "__main__":
    main()
