import { readProgram } from "./api";
import type { ApplicationSummary } from "./types";

export type MemberDetails = {
  dimension_id: string;
  member_id: string;
  name: string;
  status: "Active";
  short_description: string;
  detailed_description: string;
  numeric_value_kind: "amount" | "ratio" | null;
};

export async function readMemberDetails(
  app: ApplicationSummary,
  dimensionId: string,
  reference: string,
  signal: AbortSignal,
  byName = false,
): Promise<MemberDetails> {
  const value = await readProgram<unknown>(
    app,
    "metadata.member.resolve",
    {
      dimension: dimensionId,
      reference,
    },
    signal,
  );
  const member = value as Partial<MemberDetails> | null;
  if (
    !member ||
    member.dimension_id !== dimensionId ||
    typeof member.member_id !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(member.member_id) ||
    member.status !== "Active" ||
    typeof member.name !== "string" ||
    !member.name ||
    (member.member_id !== reference &&
      (!byName || member.name.toLowerCase() !== reference.toLowerCase())) ||
    typeof member.short_description !== "string" ||
    typeof member.detailed_description !== "string" ||
    (member.numeric_value_kind !== null &&
      member.numeric_value_kind !== "amount" &&
      member.numeric_value_kind !== "ratio")
  )
    throw new Error("The member details do not match the requested member.");
  return member as MemberDetails;
}
