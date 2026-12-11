import { collectAllContinuations } from "./continuation";
import { ApiError } from "./api";

export function memberListReadInvalidatesCatalogue(reason: unknown): boolean {
  return (
    reason instanceof ApiError &&
    (reason.kind === "authentication" ||
      reason.kind === "authorization" ||
      [
        "BROWSER_IDENTITY_CHANGED",
        "MEMBER_LIST_AUTHORIZATION_STALE",
        "MEMBER_LIST_LIST_STALE",
        "MEMBER_LIST_NOT_FOUND",
        "MEMBER_LIST_READ_STALE",
      ].includes(reason.code))
  );
}

export type MemberListSummary = {
  listId: string;
  stateToken: string;
  dimensionId: string;
  name: string;
  definition: Record<string, unknown> | null;
  canonicalDigest: string | null;
  status: string;
  active?: boolean;
  valid?: boolean;
  executable?: boolean;
  sourceCurrent?: boolean;
  reason?: string | null;
  source?: import("./PythonDefinitionEditor").PythonSourceBinding | null;
  currentMetadataRevision?: number;
  policyRevision?: number;
};

/** Current-ID reads and exact row reads share identity and context checks. */
export function checkedMemberListDetail(
  value: unknown,
  expected: string | MemberListSummary,
  revisions: { metadata: number; policy: number },
): MemberListSummary {
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const listId = typeof expected === "string" ? expected : expected.listId;
  if (
    !record ||
    record.listId !== listId ||
    (typeof expected !== "string" &&
      (record.stateToken !== expected.stateToken ||
        record.canonicalDigest !== expected.canonicalDigest))
  )
    throw new Error("The selected member list changed while it was opening.");
  if (
    typeof record.stateToken !== "string" ||
    !/^[0-9a-f]{64}$/.test(record.stateToken) ||
    !(
      record.canonicalDigest === null ||
      (typeof record.canonicalDigest === "string" &&
        /^[0-9a-f]{64}$/.test(record.canonicalDigest))
    ) ||
    typeof record.dimensionId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(record.dimensionId) ||
    typeof record.name !== "string" ||
    !record.name.trim() ||
    typeof record.status !== "string" ||
    !["Active", "Inactive", "Unavailable"].includes(record.status) ||
    !["active", "valid", "executable", "sourceCurrent"].every(
      (key) => record[key] === undefined || typeof record[key] === "boolean",
    ) ||
    !(
      record.definition === null ||
      (typeof record.definition === "object" &&
        !Array.isArray(record.definition))
    )
  )
    throw new Error("The member-list response is invalid.");
  if (
    record.currentMetadataRevision !== revisions.metadata ||
    record.policyRevision !== revisions.policy
  )
    throw new Error(
      "The application changed while opening this selection. Refresh the application and try again.",
    );
  return record as MemberListSummary;
}

export type MemberListPage = {
  memberLists: MemberListSummary[];
  nextAfterListId: string | null;
  collectionToken: string;
};

export function memberListArguments(
  afterListId?: string | null,
  expectedCollectionToken?: string,
) {
  return afterListId
    ? {
        limit: 100,
        afterListId,
        expectedCollectionToken,
      }
    : { limit: 100 };
}

export function collectMemberLists(
  readPage: (
    arguments_: ReturnType<typeof memberListArguments>,
  ) => Promise<MemberListPage>,
) {
  let token: string | undefined;
  return collectAllContinuations<MemberListPage, MemberListSummary>({
    label: "Member lists",
    readPage: async (cursor) => {
      const page = await readPage(memberListArguments(cursor, token));
      token = page.collectionToken;
      return page;
    },
    rows: (page) => page.memberLists,
    nextCursor: (page) => page.nextAfterListId,
    rowIdentity: (item) => item.listId,
    consistencyIdentity: (page) => page.collectionToken,
  });
}

export function memberListParameters(item: MemberListSummary): unknown[] {
  const definition = item.definition;
  return definition && Array.isArray(definition.parameters)
    ? definition.parameters
    : [];
}
