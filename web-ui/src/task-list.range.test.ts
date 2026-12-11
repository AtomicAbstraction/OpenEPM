import { expect, it, vi } from "vitest";
import {
  readTaskListRange,
  taskListRange,
  type TaskListRow,
} from "./task-list";
const task = (sequence: number): TaskListRow => ({
  taskId: `task-${sequence}`,
  sequence,
  function: "python.program.build",
  status: "Succeeded",
  progressState: "succeeded",
});

it("rereads the prior sequence range without including newly created work and keeps continuation intact", async () => {
  const rows = [401, 400, 300, 200, 100, 90].map(task);
  const read = vi.fn(async (cursor: number) => {
    const eligible = rows.filter((row) => row.sequence < cursor);
    const tasks = eligible.slice(0, 2);
    return {
      tasks,
      nextSequence: tasks.at(-1)?.sequence ?? cursor,
      hasMore: eligible.length > tasks.length,
    };
  });
  const result = await readTaskListRange(
    read,
    taskListRange(rows.slice(1, 5))!,
    new AbortController().signal,
  );
  expect(read.mock.calls).toEqual([[401], [300]]);
  expect(result.tasks.map((row) => row.sequence)).toEqual([400, 300, 200, 100]);
  expect(result).toMatchObject({ nextSequence: 100, hasMore: true });
});

it("finishes on current exhaustion when previous rows are no longer visible", async () => {
  const read = vi.fn(async (cursor: number) => ({
    tasks: [],
    nextSequence: cursor,
    hasMore: false,
  }));
  expect(
    await readTaskListRange(
      read,
      { beforeSequence: 401, throughSequence: 100 },
      new AbortController().signal,
    ),
  ).toEqual({ tasks: [], nextSequence: 401, hasMore: false });
  expect(read).toHaveBeenCalledOnce();
});

it("refuses a nonadvancing page instead of repeatedly reading it", async () => {
  const read = vi.fn(async () => ({
    tasks: [task(300)],
    nextSequence: 300,
    hasMore: true,
  }));
  await expect(
    readTaskListRange(
      read,
      { beforeSequence: 401, throughSequence: 100 },
      new AbortController().signal,
    ),
  ).rejects.toThrow(/repeated|out of order/);
  expect(read).toHaveBeenCalledTimes(2);
});

it("does not continue after cancellation, even if a pending response resolves", async () => {
  const controller = new AbortController();
  let release!: (value: {
    tasks: TaskListRow[];
    nextSequence: number;
    hasMore: boolean;
  }) => void;
  const read = vi.fn(
    () =>
      new Promise<{
        tasks: TaskListRow[];
        nextSequence: number;
        hasMore: boolean;
      }>((resolve) => {
        release = resolve;
      }),
  );
  const pending = readTaskListRange(
    read,
    { beforeSequence: 401, throughSequence: 100 },
    controller.signal,
  );
  controller.abort();
  release({ tasks: [task(300)], nextSequence: 300, hasMore: true });
  await expect(pending).rejects.toThrow();
  expect(read).toHaveBeenCalledOnce();
});

it.each([
  { beforeSequence: 100, throughSequence: 200 },
  { beforeSequence: -1, throughSequence: 2 },
  { beforeSequence: 4, throughSequence: 0 },
])("rejects invalid presentation boundaries", async (range) => {
  const read = vi.fn();
  await expect(
    readTaskListRange(read, range, new AbortController().signal),
  ).rejects.toThrow("previous task range");
  expect(read).not.toHaveBeenCalled();
});
