import { expect, it } from "vitest";
import { recordedTimestampLabel } from "./workflow-display";

it("shows the same recorded instant identically across offset representations", () => {
  const utc = "2026-11-12T14:05:06.123456Z";
  const offset = "2026-11-12T15:05:06.123456+01:00";
  expect(recordedTimestampLabel(utc)).toBe(recordedTimestampLabel(offset));
  expect(recordedTimestampLabel(utc)).toContain("2026");
});

it("distinguishes the two recorded instants in the autumn repeated hour", () => {
  expect(recordedTimestampLabel("2026-10-25T02:30:00+02:00")).not.toBe(
    recordedTimestampLabel("2026-10-25T02:30:00+01:00"),
  );
});

it("does not invent a recorded time for missing or unreadable input", () => {
  expect(recordedTimestampLabel()).toBeUndefined();
  expect(recordedTimestampLabel("")).toBeUndefined();
  expect(recordedTimestampLabel("unavailable")).toBeUndefined();
});
