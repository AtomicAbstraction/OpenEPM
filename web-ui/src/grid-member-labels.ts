import type { ApplicationSummary } from "./types";
import type { CubeSelection } from "./member-selection/selection-types";
import { selectorMemberReferences } from "./member-selection/selection-summary";
import { readProgram } from "./api";
import type { ApplicationCatalog } from "./types";

export function supportsMemberIdFilter(catalog: ApplicationCatalog) {
  const contract = catalog.functions["metadata.member.list"] as
    | {
        programSchema?: {
          properties?: { arguments?: { properties?: { memberIds?: unknown } } };
        };
      }
    | undefined;
  return Boolean(
    contract?.programSchema?.properties?.arguments?.properties?.memberIds,
  );
}

export type GridMemberNames = Record<string, Record<string, string>>;

/** Read display references, never a dimension's complete picker catalogue. */
export async function readGridMemberNames(
  app: ApplicationSummary,
  metadataRevision: number,
  selection: CubeSelection,
  coordinates: readonly { members: Record<string, string> }[],
  signal: AbortSignal,
  expectedReadContext?: string,
): Promise<GridMemberNames> {
  const references = new Map<string, Set<string>>();
  const add = (dimension: string, ids: readonly string[]) => {
    const members = references.get(dimension) ?? new Set<string>();
    ids.forEach((id) => members.add(id));
    references.set(dimension, members);
  };
  for (const dimension of selection.dimensions) {
    add(dimension.dimensionId, selectorMemberReferences(dimension.include));
    if (dimension.exclude)
      add(dimension.dimensionId, selectorMemberReferences(dimension.exclude));
  }
  for (const coordinate of coordinates)
    for (const [dimension, member] of Object.entries(coordinate.members))
      add(dimension, [member]);

  const batches: Array<{ dimension: string; ids: string[] }> = [];
  for (const [dimension, members] of references) {
    const ids = [...members];
    for (let offset = 0; offset < ids.length; offset += 100)
      batches.push({ dimension, ids: ids.slice(offset, offset + 100) });
  }

  const names: GridMemberNames = Object.create(null);
  let readContext = expectedReadContext;
  // Every directory read checks current authority. Stage all labels until the
  // results agree with the catalogue's exact revision and read context.
  for (const { dimension, ids } of batches) {
    signal.throwIfAborted();
    const result = await readProgram<{
      dimensionId: string;
      metadataRevision: number;
      readContext: string;
      rows: Array<{ member_id: string; name: string; status: string }>;
      hasMore: boolean;
      nextAfterMemberId: string | null;
    }>(
      app,
      "metadata.member.list",
      {
        dimension,
        memberIds: ids,
        limit: 100,
        expectedMetadataRevision: metadataRevision,
      },
      signal,
    );
    if (
      result.dimensionId !== dimension ||
      result.metadataRevision !== metadataRevision ||
      !/^[a-f0-9]{64}$/.test(result.readContext) ||
      (readContext !== undefined && result.readContext !== readContext)
    )
      throw new Error(
        "The model or access changed while reading member names.",
      );
    const requested = new Set(ids);
    const returned = new Set<string>();
    if (
      !Array.isArray(result.rows) ||
      result.hasMore !== false ||
      result.nextAfterMemberId !== null ||
      result.rows.some((row) => {
        if (
          !row ||
          !requested.has(row.member_id) ||
          returned.has(row.member_id) ||
          typeof row.name !== "string" ||
          !["Active", "Inactive"].includes(row.status)
        )
          return true;
        returned.add(row.member_id);
        return false;
      })
    )
      throw new Error("The member names do not match this view.");
    readContext = result.readContext;
    names[dimension] = {
      ...names[dimension],
      ...Object.fromEntries(
        result.rows.map((row) => [row.member_id, row.name]),
      ),
    };
  }
  signal.throwIfAborted();
  return names;
}
