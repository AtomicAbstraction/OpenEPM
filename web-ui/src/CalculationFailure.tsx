const causes: Record<string, { message: string; guidance: string }> = {
  PYTHON_WORKFLOW_STALE_CONTEXT: {
    message:
      "The execution's expected data or settings do not match the current application.",
    guidance:
      "Review the current data, metadata and schedule inputs before preparing another run.",
  },
  PYTHON_WORKFLOW_AUTHORIZATION_REVOKED: {
    message: "The execution's access is no longer valid.",
    guidance:
      "Review its execution authority and current application access before running again.",
  },
  PYTHON_WORKFLOW_WORKER_FAILED: {
    message: "The execution worker could not finish this run.",
    guidance: "Inspect any recorded step outcomes before starting another run.",
  },
  PYTHON_WORKFLOW_INFRASTRUCTURE_FAILURE: {
    message: "A service failure interrupted the execution.",
    guidance:
      "Inspect the original run and its recorded outcomes before starting another run.",
  },
  STALE_CELL_CHANGE_ID: {
    message: "A target cell does not match the version expected by this step.",
    guidance:
      "Read the current cell value and review the expected version before running again.",
  },
  NUMERIC_SEQUENCE_DIVISION_BY_ZERO: {
    message: "A calculation divided by zero.",
    guidance:
      "Correct the denominator in the rule or its input data before running it again.",
  },
  NUMERIC_SEQUENCE_REFERENCED_VALUE_MISSING: {
    message: "A required numeric value is missing.",
    guidance:
      "Check the rule's inputs and provide the missing value before running it again.",
  },
  NUMERIC_SEQUENCE_AMOUNT_OUT_OF_RANGE: {
    message: "A calculated value is outside the supported numeric range.",
    guidance: "Check the formula and input values before running it again.",
  },
};

/** Explanation of a recorded cause; it never infers an operation's outcome. */
export function CalculationFailure({ code }: { code: string }) {
  const cause = Object.hasOwn(causes, code) ? causes[code] : undefined;
  if (!cause) return <code>{code}</code>;
  return (
    <div>
      <p>
        <strong>{cause.message}</strong> {cause.guidance}
      </p>
      <details>
        <summary>Error code</summary>
        <code>{code}</code>
      </details>
    </div>
  );
}
