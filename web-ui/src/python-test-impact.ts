/** Complete, source-bound private Test document shared by input restoration and rendering. */
export type PythonImpactRow = {
  seriesKey: string;
  members: Record<string, string>;
  before: unknown;
  after: unknown;
  delta: string | null;
  units?: number[];
  storage?: "calculation";
  resultKey?: string;
};
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
export function parsePythonTestImpact(text: string, sourceDigest: string) {
  try {
    const value = object(JSON.parse(text));
    if (
      value?.format !== "openepm-python-impact-v1" ||
      value.status !== "complete" ||
      value.businessDataChanged !== false ||
      value.sourceDigest !== sourceDigest ||
      !Array.isArray(value.rows) ||
      value.rows.length > 10000
    )
      return undefined;
    for (const item of value.rows) {
      const row = object(item);
      if (
        !row ||
        typeof row.seriesKey !== "string" ||
        !object(row.members) ||
        !Object.values(row.members as object).every(
          (member) => typeof member === "string",
        ) ||
        (row.delta !== null && typeof row.delta !== "string") ||
        (row.storage !== undefined && row.storage !== "calculation") ||
        (row.storage === "calculation" &&
          (typeof row.resultKey !== "string" || !row.resultKey)) ||
        (row.storage === undefined && row.resultKey !== undefined)
      )
        return undefined;
    }
    return {
      definitionResult: value.definitionResult,
      counts: value.counts,
      rows: value.rows as PythonImpactRow[],
      parameters: object(value.parameters),
      definitionParameters: object(value.definitionParameters),
      baseline: value.baseline,
    };
  } catch {
    return undefined;
  }
}
export type PythonTestImpact = NonNullable<
  ReturnType<typeof parsePythonTestImpact>
>;
export function savedTestInputs(impact: PythonTestImpact | undefined) {
  const baseline = object(impact?.baseline);
  const dataRevision = baseline?.data_revision;
  if (
    !impact?.parameters ||
    !impact.definitionParameters ||
    !Number.isSafeInteger(dataRevision) ||
    (dataRevision as number) < 0
  )
    return undefined;
  return {
    parameters: impact.parameters,
    definitionParameters: impact.definitionParameters,
    dataRevision: dataRevision as number,
  };
}
