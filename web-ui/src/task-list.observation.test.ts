import { expect, it } from "vitest";
import { mergeTaskObservation, taskObservationIds } from "./task-list";
const task = (
  sequence: number,
  progressState: "inProgress" | "succeeded" = "inProgress",
) => ({
  taskId: String(sequence),
  sequence,
  function: "facts.numeric.batch",
  progressState,
  status: progressState === "inProgress" ? "Running" : "Succeeded",
});
const page = (tasks: ReturnType<typeof task>[]) => ({
  tasks,
  hasMore: false,
  nextSequence: tasks.at(-1)?.sequence ?? 0,
});
it("rotates bounded requests across all loaded pending history", () => {
  const tasks = Array.from({ length: 251 }, (_, i) => task(251 - i));
  const first = taskObservationIds(tasks);
  expect(first).toHaveLength(100);
  const second = taskObservationIds(tasks, Number(first.at(-1)));
  expect(second).toHaveLength(100);
  const third = taskObservationIds(tasks, Number(second.at(-1)));
  expect(third).toHaveLength(51);
  expect([...first, ...second, ...third]).toEqual(tasks.map((t) => t.taskId));
  expect(taskObservationIds(tasks, Number(third.at(-1)))).toEqual(first);
  const done = mergeTaskObservation(
    tasks,
    page(tasks.slice(0, 100).map((t) => task(t.sequence, "succeeded"))),
    first,
  );
  expect(taskObservationIds(done)).toEqual(second);
});
it.each([
  { tasks: [task(3)], hasMore: false, nextSequence: 3 },
  { tasks: [task(1), task(1)], hasMore: false, nextSequence: 1 },
  { tasks: [{ ...task(1), sequence: 3 }], hasMore: false, nextSequence: 3 },
  { tasks: [task(1)], hasMore: true, nextSequence: 1 },
])(
  "rejects unrequested identities, duplicates, changed sequences and truncated selections",
  (p) => {
    expect(() => mergeTaskObservation([task(2), task(1)], p, ["1"])).toThrow();
  },
);
it("preserves unrequested history and excludes newly admitted tasks", () => {
  const before = [task(4, "succeeded"), task(2), task(1)];
  expect(
    mergeTaskObservation(before, page([task(2, "succeeded")]), ["2", "1"]),
  ).toEqual([before[0], task(2, "succeeded")]);
  expect(() => mergeTaskObservation(before, page([task(5)]), ["5"])).toThrow();
});
