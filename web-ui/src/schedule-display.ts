export function scheduleIntervalLabel(seconds: number) {
  if (!Number.isInteger(seconds) || seconds <= 0) return "Unavailable";
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
    ["second", 1],
  ] as const) {
    if (seconds % size === 0) {
      const count = seconds / size;
      return `Every ${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return "Unavailable";
}
