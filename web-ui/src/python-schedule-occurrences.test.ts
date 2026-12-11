import { expect, it } from "vitest";
import {
  exactPythonOccurrence,
  exactPythonOccurrencePage,
} from "./python-schedule-occurrences";
const scope = { workspaceId: "ws", applicationId: "app" };
const row = {
  occurrence_id: "a".repeat(32),
  schedule_id: "nightly-forecast",
  due_at: "2026-12-06T01:00:00+00:00",
  status: "ready",
};
const detail = {
  ...row,
  workspace_id: "ws",
  application_id: "app",
  schedule_state_token: "b".repeat(64),
  build_id: null,
  workflow_id: null,
  error_code: null,
};
it("accepts the native summary without inventing detail authority", () => {
  expect(
    exactPythonOccurrencePage({
      occurrences: [row],
      nextAfterOccurrenceId: null,
    }).occurrences,
  ).toEqual([row]);
  expect(
    exactPythonOccurrence(
      { defined: true, occurrence: detail },
      scope,
      row.occurrence_id,
    ),
  ).toEqual(detail);
});
it.each([
  { occurrences: [row, row], nextAfterOccurrenceId: null },
  { occurrences: [{ ...row, status: "unknown" }], nextAfterOccurrenceId: null },
  { occurrences: [{ ...row, due_at: "invalid" }], nextAfterOccurrenceId: null },
  { occurrences: [row], nextAfterOccurrenceId: "c".repeat(32) },
  { occurrences: [], nextAfterOccurrenceId: row.occurrence_id },
  { occurrences: [row] },
])("rejects an invalid page or continuation: %j", (value) => {
  expect(() => exactPythonOccurrencePage(value as any)).toThrow(
    /could not be verified/,
  );
});
it("rejects a cursor row repeated in its continuation", () => {
  expect(() =>
    exactPythonOccurrencePage(
      { occurrences: [row], nextAfterOccurrenceId: null },
      row.occurrence_id,
    ),
  ).toThrow();
});
it.each([
  { workspace_id: "other" },
  { application_id: "other" },
  { schedule_state_token: undefined },
  { occurrence_id: "c".repeat(32) },
  { build_id: "bad" },
  { workflow_id: "c".repeat(32) },
  { status: "unknown" },
])("rejects unverified detailed identity or links: %j", (change) => {
  expect(() =>
    exactPythonOccurrence(
      { defined: true, occurrence: { ...detail, ...change } as any },
      scope,
      row.occurrence_id,
    ),
  ).toThrow(/could not be verified/);
});
