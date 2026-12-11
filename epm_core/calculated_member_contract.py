"""Generic calculated-member definition independent of business domain."""

from __future__ import annotations

from hashlib import sha256
import json
import re
from typing import Any, Iterable

from .postgres_expression import _expression
from .selection_contract import canonical_selection


FORMAT = "openepm-calculated-member-v1"
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$")
_RESULT_KEY = re.compile(r"^[A-Za-z0-9._-]{8,128}$")

_PUBLICATION_REPAIRS = {
    "CALCULATED_MEMBER_TARGET_ALREADY_PUBLISHED": (
        "Another active calculated member already uses this target.",
        "Choose a different target member, or edit the existing calculation."),
    "CALCULATED_MEMBER_DEPENDENCY_UNAVAILABLE": (
        "A required calculated member is unavailable or not active for the current model.",
        "Check the dependency and current application metadata, then validate and test again."),
    "CALCULATED_MEMBER_DEPENDENCY_CYCLE": (
        "The calculated-member dependencies contain a cycle.",
        "Remove the circular dependency, then test again."),
    "CALCULATED_MEMBER_DEPENDENCY_DEPTH_LIMIT": (
        "The calculated-member dependency chain exceeds the supported depth.",
        "Shorten the dependency chain, then test again."),
    "CALCULATED_MEMBER_GRAPH_COST_LIMIT": (
        "The combined source-cell limits of this calculation and its dependencies exceed the supported budget.",
        "Reduce the declared source-cell limits or simplify the dependencies, then test again."),
}


class CalculatedMemberPublicationError(ValueError):
    """Fixed author-repair classification; no names, source or private values."""

    def __init__(self, code: str):
        if type(code) is not str or code not in _PUBLICATION_REPAIRS:
            raise ValueError("CALCULATED_MEMBER_PUBLICATION_ERROR_INVALID")
        self.code = code
        super().__init__(code)


def calculated_member_publication_failure(error: Exception):
    if type(error) is not CalculatedMemberPublicationError:
        return None
    code = error.code
    if type(code) is str and code in _PUBLICATION_REPAIRS:
        return (code, *_PUBLICATION_REPAIRS[code])
    return None


def _id(value: object, code: str) -> str:
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise ValueError(code)
    return value


def canonical_calculated_member(
    value: object, *, active_dimensions: Iterable[str]
) -> dict[str, Any]:
    required = {
        "format", "definitionId", "name", "target", "evaluation",
        "sourceSelection", "expression", "dependencies", "resultUnit",
        "resultKey", "maxSourceCells", "maxOutputCells",
    }
    if not isinstance(value, dict) or set(value) != required:
        raise ValueError("CALCULATED_MEMBER_INVALID")
    if value["format"] != FORMAT:
        raise ValueError("CALCULATED_MEMBER_FORMAT_UNSUPPORTED")
    definition_id = _id(value["definitionId"], "CALCULATED_MEMBER_ID_INVALID")
    if not isinstance(value["name"], str) or not 1 <= len(value["name"].strip()) <= 200:
        raise ValueError("CALCULATED_MEMBER_NAME_INVALID")
    target = value["target"]
    if not isinstance(target, dict) or set(target) != {"dimensionId", "memberId"}:
        raise ValueError("CALCULATED_MEMBER_TARGET_INVALID")
    target = {
        "dimensionId": _id(target["dimensionId"], "CALCULATED_MEMBER_TARGET_INVALID"),
        "memberId": _id(target["memberId"], "CALCULATED_MEMBER_TARGET_INVALID"),
    }
    dimensions = list(active_dimensions)
    if target["dimensionId"] not in dimensions:
        raise ValueError("CALCULATED_MEMBER_TARGET_INVALID")
    selection = canonical_selection(value["sourceSelection"], active_dimensions=dimensions)
    try:
        expression, expression_type = _expression(value["expression"])
    except ValueError as error:
        raise ValueError("CALCULATED_MEMBER_EXPRESSION_INVALID") from error
    if expression_type not in {"amount", "ratio"}:
        raise ValueError("CALCULATED_MEMBER_RESULT_TYPE_INVALID")
    if value["resultUnit"] != expression_type:
        raise ValueError("CALCULATED_MEMBER_RESULT_TYPE_INVALID")
    dependencies = value["dependencies"]
    if not isinstance(dependencies, list) or len(dependencies) > 100:
        raise ValueError("CALCULATED_MEMBER_DEPENDENCIES_INVALID")
    normalized_dependencies = []
    seen = set()
    for dependency in dependencies:
        if not isinstance(dependency, dict) or set(dependency) != {"definitionId"}:
            raise ValueError("CALCULATED_MEMBER_DEPENDENCIES_INVALID")
        dependency_id = _id(
            dependency["definitionId"], "CALCULATED_MEMBER_DEPENDENCIES_INVALID"
        )
        if dependency_id in seen or dependency_id == definition_id:
            raise ValueError("CALCULATED_MEMBER_DEPENDENCIES_INVALID")
        seen.add(dependency_id)
        normalized_dependencies.append({"definitionId": dependency_id})
    normalized_dependencies.sort(key=lambda item: item["definitionId"])
    if value["evaluation"] not in {"dynamic", "materialized"}:
        raise ValueError("CALCULATED_MEMBER_EVALUATION_INVALID")
    result_key = value["resultKey"]
    if value["evaluation"] == "dynamic":
        if result_key is not None:
            raise ValueError("CALCULATED_MEMBER_RESULT_KEY_INVALID")
    elif not isinstance(result_key, str) or not _RESULT_KEY.fullmatch(result_key):
        raise ValueError("CALCULATED_MEMBER_RESULT_KEY_INVALID")
    for key, maximum in (("maxSourceCells", 1_000_000), ("maxOutputCells", 100_000)):
        if type(value[key]) is not int or not 1 <= value[key] <= maximum:
            raise ValueError("CALCULATED_MEMBER_BUDGET_INVALID")
    return {
        "format": FORMAT,
        "definitionId": definition_id,
        "name": value["name"].strip(),
        "target": target,
        "evaluation": value["evaluation"],
        "sourceSelection": selection,
        "expression": expression,
        "dependencies": normalized_dependencies,
        "resultUnit": expression_type,
        "resultKey": result_key,
        "maxSourceCells": value["maxSourceCells"],
        "maxOutputCells": value["maxOutputCells"],
    }


def calculated_member_digest(value: object, *, active_dimensions: Iterable[str]) -> str:
    canonical = canonical_calculated_member(value, active_dimensions=active_dimensions)
    encoded = json.dumps(
        canonical, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")
    return sha256(encoded).hexdigest()


def validate_calculated_member_graph(
    definitions: Iterable[dict[str, Any]], *, max_depth: int = 16,
    max_total_source_cells: int = 1_000_000,
) -> tuple[str, ...]:
    """Return dependency-first order over the current definition graph."""
    items = list(definitions)
    if not 1 <= len(items) <= 1_000:
        raise ValueError("CALCULATED_MEMBER_GRAPH_SIZE_INVALID")
    by_key: dict[str, dict[str, Any]] = {}
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("CALCULATED_MEMBER_GRAPH_INVALID")
        key = item.get("definitionId")
        if (
            not isinstance(key, str)
            or key in by_key
            or not isinstance(item.get("dependencies"), list)
        ):
            raise ValueError("CALCULATED_MEMBER_GRAPH_INVALID")
        by_key[key] = item
    visiting: set[str] = set()
    visited: set[str] = set()
    heights: dict[str, int] = {}
    order: list[str] = []
    total = 0

    def visit(key: str, depth: int) -> None:
        nonlocal total
        if key in visited:
            # A cached dependency can be deeper under a different parent.
            # Reusing its traversal must not bypass the full-path limit.
            if depth + heights[key] - 1 > max_depth:
                raise CalculatedMemberPublicationError("CALCULATED_MEMBER_DEPENDENCY_DEPTH_LIMIT")
            return
        if key in visiting:
            raise CalculatedMemberPublicationError("CALCULATED_MEMBER_DEPENDENCY_CYCLE")
        if depth > max_depth:
            raise CalculatedMemberPublicationError("CALCULATED_MEMBER_DEPENDENCY_DEPTH_LIMIT")
        item = by_key.get(key)
        if item is None:
            raise CalculatedMemberPublicationError("CALCULATED_MEMBER_DEPENDENCY_UNAVAILABLE")
        visiting.add(key)
        for dependency in item["dependencies"]:
            visit(dependency["definitionId"], depth + 1)
        visiting.remove(key)
        visited.add(key)
        heights[key] = 1 + max((heights[dependency["definitionId"]]
            for dependency in item["dependencies"]), default=0)
        total += item["maxSourceCells"]
        if total > max_total_source_cells:
            raise CalculatedMemberPublicationError("CALCULATED_MEMBER_GRAPH_COST_LIMIT")
        order.append(key)

    for key in sorted(by_key):
        visit(key, 1)
    return tuple(order)
