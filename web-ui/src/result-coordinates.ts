/** Presentation of a complete result, independent of its visible page. */
export function resultCoordinates(
  rows: readonly { members: Record<string, string> }[],
) {
  const names = new Set<string>();
  for (const row of rows)
    for (const dimension of Object.keys(row.members)) names.add(dimension);
  const dimensions = [...names].sort();
  const shared: [string, string][] = [];
  const varying: string[] = [];
  for (const dimension of dimensions) {
    const member = rows[0].members[dimension];
    if (
      rows.every(
        (row) =>
          Object.hasOwn(row.members, dimension) &&
          row.members[dimension] === member,
      )
    ) {
      shared.push([dimension, member]);
    } else {
      varying.push(dimension);
    }
  }
  return { shared, varying };
}
