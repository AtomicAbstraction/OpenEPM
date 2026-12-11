import type { Scope } from "./types";

const SCHEDULE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const DIGEST = /^[0-9a-f]{64}$/;

export type ScheduleSummary = {
  scheduleId: string;
  stateToken: string;
  definition: Record<string, unknown>;
  definitionDigest: string;
  status: "Saved" | "Active";
  targetStatus: "Current" | "Stale";
  effectiveStatus: "Saved" | "Active" | "Blocked";
  reasonCode: null | "APPLICATION_SCHEDULE_TARGET_STALE";
  updatedAt: string;
};
export type ScheduleTarget = {
  scheduleId: string;
  stateToken: string;
  digest: string;
  view?: "runs";
};

export function exactApplicationSchedule(
  value: unknown,
  target: ScheduleTarget,
  requirePublished = true,
): ScheduleSummary {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("INVALID_APPLICATION_SCHEDULE_RESPONSE");
  const envelope = value as Record<string, unknown>;
  const schedule = envelope.schedule as Record<string, unknown> | null;
  const definition = schedule?.definition as
    | Record<string, unknown>
    | undefined;
  if (
    envelope.defined !== true ||
    !schedule ||
    schedule.scheduleId !== target.scheduleId ||
    schedule.stateToken !== target.stateToken ||
    schedule.definitionDigest !== target.digest ||
    !["Current", "Stale"].includes(String(schedule.targetStatus)) ||
    !["Saved", "Active", "Blocked"].includes(
      String(schedule.effectiveStatus),
    ) ||
    (schedule.targetStatus === "Current"
      ? schedule.reasonCode !== null ||
        schedule.effectiveStatus !== schedule.status
      : schedule.reasonCode !== "APPLICATION_SCHEDULE_TARGET_STALE" ||
        schedule.effectiveStatus !== "Blocked") ||
    (requirePublished
      ? schedule.status !== "Active" || schedule.effectiveStatus !== "Active"
      : !["Saved", "Active"].includes(String(schedule.status))) ||
    !SCHEDULE_ID.test(target.scheduleId) ||
    !DIGEST.test(target.digest) ||
    !definition ||
    definition.format !== "openepm-application-schedule-v1" ||
    definition.scheduleId !== target.scheduleId ||
    !DIGEST.test(String(schedule.stateToken)) ||
    typeof schedule.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(schedule.updatedAt))
  )
    throw new Error("INVALID_APPLICATION_SCHEDULE_RESPONSE");
  return schedule as ScheduleSummary;
}

export const scheduleReadBody = (scope: Scope, scheduleId: string) => ({
  ...scope,
  program: {
    languageVersion: 2,
    function: "schedule.read",
    arguments: { scheduleId },
  },
});

/** Resolve presentation navigation with the current owner response, never cached pins. */
export function currentApplicationSchedule(value: unknown, scheduleId: string) {
  const schedule = (value as { schedule?: Partial<ScheduleSummary> } | null)
    ?.schedule;
  return exactApplicationSchedule(
    value,
    {
      scheduleId,
      stateToken: schedule?.stateToken ?? "",
      digest: schedule?.definitionDigest ?? "",
    },
    false,
  );
}
