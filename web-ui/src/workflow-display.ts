const recordedTimeFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});

/** Presentation of a recorded instant, never a deadline or planning period. */
export function recordedTimestampLabel(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return undefined;
  return recordedTimeFormatter.format(new Date(value));
}
