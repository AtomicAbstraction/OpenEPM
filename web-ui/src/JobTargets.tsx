export type TargetDimension = {
  dimensionId: string;
  memberCount: number;
  memberIds: string[];
};
export type JobTargets = {
  dimensionCount: number;
  dimensions: TargetDimension[];
};

const identifier = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

// Both job reads use the fixed core's bounded projection. Missing summaries
// retain the legacy response; malformed summaries must not imply a target.
export function readJobTargets(value: unknown): JobTargets | undefined {
  if (value === undefined) return undefined;
  const invalid = () => new Error("The data change targets could not be read.");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid();
  const summary = value as JobTargets;
  if (
    !Number.isSafeInteger(summary.dimensionCount) ||
    summary.dimensionCount < 1 ||
    !Array.isArray(summary.dimensions) ||
    summary.dimensions.length !== Math.min(16, summary.dimensionCount)
  )
    throw invalid();
  let previous = "";
  for (const axis of summary.dimensions) {
    if (
      !axis ||
      typeof axis.dimensionId !== "string" ||
      !identifier.test(axis.dimensionId) ||
      axis.dimensionId <= previous ||
      !Number.isSafeInteger(axis.memberCount) ||
      axis.memberCount < 1 ||
      axis.memberCount > 500 ||
      !Array.isArray(axis.memberIds) ||
      axis.memberIds.length !== Math.min(3, axis.memberCount)
    )
      throw invalid();
    let member = "";
    for (const id of axis.memberIds) {
      if (typeof id !== "string" || !identifier.test(id) || id <= member)
        throw invalid();
      member = id;
    }
    previous = axis.dimensionId;
  }
  return summary;
}

const familiarAxes = [
  "Account",
  "Entity",
  "Period",
  "Year",
  "Scenario",
  "View",
  "Value",
  "DataType",
];
function axisOrder(a: string, b: string) {
  const priority = (id: string) => {
    const index = familiarAxes.indexOf(id);
    return index < 0 ? familiarAxes.length : index;
  };
  return priority(a) - priority(b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function compareJobTargets(rows: { target_summary?: JobTargets }[]) {
  const axes = [
    ...new Set(
      rows.flatMap(
        (row) =>
          row.target_summary?.dimensions.map((axis) => axis.dimensionId) || [],
      ),
    ),
  ].sort(axisOrder);
  const shared: TargetDimension[] = [];
  const varying: string[] = [];
  for (const id of axes) {
    const first = rows[0]?.target_summary?.dimensions.find(
      (axis) => axis.dimensionId === id,
    );
    if (
      rows.length > 1 &&
      first?.memberCount === 1 &&
      rows.every((row) => {
        const axis = row.target_summary?.dimensions.find(
          (item) => item.dimensionId === id,
        );
        return (
          axis?.memberCount === 1 && axis.memberIds[0] === first.memberIds[0]
        );
      })
    )
      shared.push(first);
    else varying.push(id);
  }
  return { shared, columns: varying.slice(0, 3), varyingCount: varying.length };
}

export function targetMembers(axis?: TargetDimension) {
  if (!axis) return "—";
  const remaining = axis.memberCount - axis.memberIds.length;
  return `${axis.memberIds.join(", ")}${remaining ? ` · +${remaining} more` : ""}`;
}

export function JobTargetDetails({ targets }: { targets: JobTargets }) {
  const omitted = targets.dimensionCount - targets.dimensions.length;
  return (
    <section className="job-targets" aria-label="Requested targets">
      <h3>Requested targets</h3>
      <dl>
        {targets.dimensions.map((axis) => (
          <div key={axis.dimensionId}>
            <dt>{axis.dimensionId}</dt>
            <dd>{targetMembers(axis)}</dd>
          </div>
        ))}
      </dl>
      {omitted > 0 && (
        <p>
          {omitted} additional{" "}
          {omitted === 1 ? "dimension is" : "dimensions are"} not shown.
        </p>
      )}
      {targets.dimensions.some((axis) => axis.memberCount > 1) && (
        <p>
          Members included in the request; not every combination is a requested
          cell.
        </p>
      )}
    </section>
  );
}
