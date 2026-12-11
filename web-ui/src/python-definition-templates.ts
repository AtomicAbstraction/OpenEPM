import type { PythonDefinitionKind } from "./PythonDefinitionEditor";

// These use the public typed SDK constructors qualified by
// tests/test_python_definition_sources_postgres.py. Replace metadata placeholders
// before saving; templates never choose business members on the user's behalf.
export const pythonDefinitionTemplates: Record<PythonDefinitionKind, string> = {
  ApplicationRule: `from openepm import ApplicationRule, Ratio

def build(context, parameters):
    # Replace the names and example calculation with your rule.
    app = context.app
    chosen = app.cube.select(app.dimension("dimension-name").member("member-name"))
    return ApplicationRule("rule-id", chosen.set(chosen.value * Ratio("2")))
`,
  MemberList: `from openepm import MemberListDefinition, MemberListExpression

def build(context, parameters):
    # Use authorized dimension and member IDs from this application.
    return MemberListDefinition(
        "list-id", "dimension-id", "Member list",
        MemberListExpression.explicit("member-id"),
    )
`,
  CalculatedMember: `from openepm import CalculatedMember, CubeExpression, CubeSelection, DimensionSelection, MemberListExpression, Ratio

def build(context, parameters):
    # Replace the IDs and example expression with your calculation.
    # Include every cube dimension. Narrow the other selections as needed.
    all_members = MemberListExpression({
        "kind": "navigation", "operation": "all", "scope": "dimension",
        "hierarchyId": None, "anchor": None,
        "includeSelf": False, "allParents": False,
    })
    chosen = CubeSelection(context.metadata_revision, tuple(
        DimensionSelection.member(axis, "source-member-id")
        if axis == "dimension-id" else DimensionSelection.expression(axis, all_members)
        for axis in context.app.cube.dimensions
    ))
    return CalculatedMember(
        definition_id="calculation-id",
        name="Calculation",
        target_dimension_id="dimension-id",
        target_member_id="target-member-id",
        source_selection=chosen,
        expression=CubeExpression.source_amount() * Ratio("2"),
        evaluation="dynamic",
        result_key=None,
        result_unit="amount",
    )
`,
};
