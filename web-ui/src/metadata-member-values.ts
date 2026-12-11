import {
  collectCapabilityMembers,
  COMPLETE_METADATA_PAGE_SIZE,
  type MetadataMember,
} from "./metadata-data";

type CollectedPage = Awaited<
  ReturnType<typeof collectCapabilityMembers>
>["finalPage"];
type Page = CollectedPage & { dimensionId: string; view?: "basic" };
type Arguments = Parameters<
  Parameters<typeof collectCapabilityMembers>[1]
>[0] & {
  memberIds: string[];
};
export type LoadedMemberValues = MetadataMember & {
  custom_values: Record<string, unknown>;
};

export class MemberValueReadError extends Error {
  constructor(readonly kind: "context" | "incomplete") {
    super(
      kind === "context"
        ? "The member values do not match the current model. Refresh the model before editing."
        : "The current member values are incomplete. Read them again before editing.",
    );
  }
}

/** Read current complete values for exact known IDs; unloaded never means absent. */
export async function readMemberValuesForIds({
  dimensionId,
  memberIds,
  metadataRevision,
  readContext,
  signal,
  readPage,
}: {
  dimensionId: string;
  memberIds: string[];
  metadataRevision: number;
  readContext?: string;
  signal: AbortSignal;
  readPage: (args: Arguments) => Promise<Page>;
}): Promise<Map<string, LoadedMemberValues>> {
  signal.throwIfAborted();
  if (!memberIds.length) return new Map();
  const ids = [...memberIds];
  const expected = new Set(ids);
  if (ids.length > COMPLETE_METADATA_PAGE_SIZE || expected.size !== ids.length)
    throw new Error(
      `Member value reads require up to ${COMPLETE_METADATA_PAGE_SIZE} unique member IDs.`,
    );
  const result = await collectCapabilityMembers(
    dimensionId,
    async (args) => {
      signal.throwIfAborted();
      const page = await readPage({ ...args, memberIds: ids });
      signal.throwIfAborted();
      if (
        page.metadataRevision !== metadataRevision ||
        page.dimensionId !== dimensionId ||
        (readContext !== undefined && page.readContext !== readContext)
      )
        throw new MemberValueReadError("context");
      if (page.view === "basic") throw new MemberValueReadError("incomplete");
      for (const row of page.rows) {
        if (
          !expected.has(row.member_id) ||
          !Object.hasOwn(row, "custom_values") ||
          typeof row.custom_values !== "object" ||
          row.custom_values === null ||
          Array.isArray(row.custom_values)
        )
          throw new MemberValueReadError("incomplete");
      }
      return page;
    },
    metadataRevision,
    ids.length,
  );
  signal.throwIfAborted();
  if (result.rows.length !== ids.length)
    throw new MemberValueReadError("incomplete");
  return new Map(
    result.rows.map((row) => [row.member_id, row as LoadedMemberValues]),
  );
}
