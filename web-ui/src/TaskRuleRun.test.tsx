import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ViewMemoryProvider } from "./view-memory";
import { TaskRuleRun } from "./TaskRuleRun";
import { ruleValueDigest } from "./application-rule-run";
import type { ApplicationCatalog } from "./types";

const scope = { workspaceId: "ws", applicationId: "app" };
const workflowId = "a".repeat(32);
const taskId = `u:${workflowId}`;
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  functions: { "application.rule.run.read": {}, "application.rule.read": {} },
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const reply = (result: unknown) => new Response(JSON.stringify({ result }));
async function waitForRender(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {});
    assertion();
  });
}
async function result() {
  return {
    workflowId,
    ruleId: "forecast-profit",
    stateToken: "b".repeat(64),
    planDigest: "c".repeat(64),
    status: "failed",
    unitCount: 2,
    committedUnits: 0,
    remainingUnits: 2,
    checkpoints: [],
    bindings: { Rate: "0.12345678901234567890" },
    bindingDigest: await ruleValueDigest({ Rate: "0.12345678901234567890" }),
    argumentsDigest: "e".repeat(64),
    sealedPlanDigest: "c".repeat(64),
    publishedRule: {
      ruleId: "forecast-profit",
      stateToken: "b".repeat(64),
      programDigest: "d".repeat(64),
    },
    freshness: { current: false, staleReasons: ["publication"] },
    lineageComplete: false,
    lineage: [
      {
        ordinal: 1,
        unitName: "Calculate-margin",
        function: "facts.numeric.batch",
        jobId: "child",
        jobStatus: "failed",
        committed: false,
        receiptId: null,
        receiptRevision: null,
        errorCode: "CALCULATION_FAILED",
      },
      {
        ordinal: 2,
        unitName: "Publish-summary",
        function: "facts.numeric.batch",
        jobId: null,
        jobStatus: "not_admitted",
        committed: false,
        receiptId: null,
        receiptRevision: null,
        errorCode: null,
      },
    ],
  };
}
it("reads only the selected run and opens the freshly read current rule with task return", async () => {
  const value = await result();
  const calls: unknown[] = [];
  const open = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      expect(url).toBe("/api/read");
      const body = JSON.parse(init.body);
      calls.push(body);
      if (body.program.function === "application.rule.run.read") {
        expect(body.program.arguments).toEqual({ workflowId });
        return reply(value);
      }
      expect(body.program.function).toBe("application.rule.read");
      expect(body.program.arguments).toEqual({ ruleId: value.ruleId });
      return reply({
        defined: true,
        ruleId: value.ruleId,
        stateToken: "f".repeat(64),
        programDigest: "9".repeat(64),
      });
    }),
  );
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
      onOpenReference={open}
    />,
  );
  expect(await screen.findByText("forecast-profit")).toBeVisible();
  expect(screen.getByText("0 of 2 steps published")).toBeVisible();
  expect(screen.getByText("Not started")).toBeVisible();
  expect(screen.getByRole("region", { name: "Inputs used" })).toBeVisible();
  expect(screen.getByText("0.12345678901234567890")).toBeVisible();
  expect(calls).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Open current rule" }));
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(open.mock.calls[0][0]).toMatchObject({
    scope,
    target: {
      kind: "definition",
      artifactKind: "ApplicationRule",
      artifactId: "forecast-profit",
    },
    returnTo: { kind: "task", taskId },
    observed: { stateToken: "f".repeat(64), definitionDigest: "9".repeat(64) },
    pendingOperation: null,
  });
  expect(calls).toHaveLength(2);
});
it("never turns a denied source read into guessed rule details", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({ code: "APPLICATION_RULE_WORKFLOW_UNAVAILABLE" }),
          { status: 403 },
        ),
    ),
  );
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  expect(
    await screen.findByText(
      "Rule details are unavailable. The task status remains above.",
    ),
  ).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
});
it("identifies the exact step rejected before submission and retains its cause", async () => {
  const value = await result();
  const rejected = {
    ...value.lineage[0],
    jobId: null,
    jobStatus: "not_admitted",
    errorCode: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      reply({
        ...value,
        errorCode: rejected.errorCode,
        lineage: [rejected, value.lineage[1]],
      }),
    ),
  );
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  expect(await screen.findByText("Stopped before starting")).toBeVisible();
  expect(screen.getByText("A calculation divided by zero.")).toBeVisible();
  expect(screen.getAllByText("A calculation divided by zero.")).toHaveLength(1);
  expect(screen.getByText("Not started")).toBeVisible();
  expect(
    screen.getByText("NUMERIC_SEQUENCE_DIVISION_BY_ZERO"),
  ).not.toBeVisible();
  fireEvent.click(screen.getByText("Error code"));
  expect(screen.getByText("NUMERIC_SEQUENCE_DIVISION_BY_ZERO")).toBeVisible();
});

it("aborts the selected run read on context withdrawal", async () => {
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    }),
  );
  const view = render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  await waitFor(() => expect(signal).toBeDefined());
  view.unmount();
  expect(signal?.aborted).toBe(true);
});

it.each([
  {
    defined: false,
    ruleId: "forecast-profit",
    stateToken: "f".repeat(64),
    programDigest: "9".repeat(64),
  },
  {
    defined: true,
    ruleId: "different-rule",
    stateToken: "f".repeat(64),
    programDigest: "9".repeat(64),
  },
  {
    defined: true,
    ruleId: "forecast-profit",
    stateToken: "invalid",
    programDigest: "9".repeat(64),
  },
])(
  "refuses an unavailable or mismatched current definition %#",
  async (current) => {
    const value = await result(),
      open = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) =>
        reply(
          JSON.parse(init.body).program.function === "application.rule.run.read"
            ? value
            : current,
        ),
      ),
    );
    render(
      <TaskRuleRun
        scope={scope}
        catalog={catalog}
        workflowId={workflowId}
        taskId={taskId}
        onOpenReference={open}
      />,
    );
    await screen.findByText("forecast-profit");
    fireEvent.click(screen.getByRole("button", { name: "Open current rule" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    expect(
      screen.getByRole("table", { name: "Execution steps" }),
    ).toBeVisible();
  },
);

it("remembers a step page across a rule visit only inside the same authorized run", async () => {
  const base = await result();
  const value = {
    ...base,
    unitCount: 25,
    remainingUnits: 25,
    lineage: Array.from({ length: 25 }, (_, index) => ({
      ...base.lineage[1],
      ordinal: index + 1,
      unitName: `Step-${index + 1}`,
    })),
  };
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      reads++;
      return reply(value);
    }),
  );
  const show = (visible: boolean, current = catalog) => (
    <ViewMemoryProvider identity="planner">
      <>
        {visible ? (
          <TaskRuleRun
            scope={scope}
            catalog={current}
            workflowId={workflowId}
            taskId={taskId}
          />
        ) : (
          <p>Current rule</p>
        )}
      </>
    </ViewMemoryProvider>
  );
  const view = render(show(true));
  await screen.findByText("0 of 25 steps published");
  fireEvent.click(screen.getByRole("button", { name: "Next steps" }));
  expect(screen.getByText("Steps 21–25 of 25")).toBeVisible();
  view.rerender(show(false));
  view.rerender(show(true));
  await screen.findByText("0 of 25 steps published");
  expect(screen.getByText("Steps 21–25 of 25")).toBeVisible();
  expect(reads).toBe(2);
  view.rerender(
    show(true, {
      ...catalog,
      accessContext: "changed",
      revisions: { ...catalog.revisions, security: 2 },
    }),
  );
  await waitFor(() => expect(reads).toBe(3));
  await screen.findByText("0 of 25 steps published");
  expect(screen.getByText("Steps 1–20 of 25")).toBeVisible();
});

it("withdraws regressed run identity on refresh and retries against the last exact read", async () => {
  const value = await result();
  let changed = false,
    reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      reads++;
      return reply(
        changed
          ? {
              ...value,
              stateToken: "f".repeat(64),
              publishedRule: {
                ...value.publishedRule,
                stateToken: "f".repeat(64),
              },
            }
          : value,
      );
    }),
  );
  const view = render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  await screen.findByText("0 of 2 steps published");
  changed = true;
  view.rerender(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
      refreshGeneration={1}
    />,
  );
  const retry = await screen.findByRole("button", {
    name: "Retry rule details",
  });
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  changed = false;
  fireEvent.click(retry);
  await screen.findByText("0 of 2 steps published");
  expect(reads).toBe(3);
});

async function longPartialResult() {
  const base = await result();
  return {
    ...base,
    status: "partially_published",
    unitCount: 63,
    committedUnits: 42,
    remainingUnits: 21,
    errorCode: "NUMERIC_SEQUENCE_DIVISION_BY_ZERO",
    checkpoints: Array.from({ length: 42 }, (_, index) => ({
      ordinal: index + 1,
      jobId: `job-${index + 1}`,
      committed: true,
      receiptId: `job-${index + 1}`,
    })),
    lineage: Array.from({ length: 63 }, (_, index) => ({
      ...base.lineage[1],
      ordinal: index + 1,
      unitName: `Forecast-${String(index + 1).padStart(2, "0")}`,
      jobId: index < 42 ? `job-${index + 1}` : null,
      jobStatus: index < 42 ? "published" : "not_admitted",
      committed: index < 42,
      receiptId: index < 42 ? `job-${index + 1}` : null,
      receiptRevision: index < 42 ? index + 8 : null,
      errorCode: index === 42 ? "NUMERIC_SEQUENCE_DIVISION_BY_ZERO" : null,
    })),
  };
}

it("locates a rejected step beyond two pages without treating successors as failures", async () => {
  const value = await longPartialResult();
  const fetch = vi.fn(async () => reply(value));
  vi.stubGlobal("fetch", fetch);
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  await screen.findByText("42 of 63 steps published");
  expect(
    screen.getByText("1 stopped before starting · 20 not started"),
  ).toBeVisible();
  expect(screen.queryByText("Forecast-43")).not.toBeInTheDocument();
  const jump = screen.getByRole("button", { name: "Go to step 43" });
  jump.focus();
  fireEvent.click(jump);
  expect(screen.getByText("Steps 41–60 of 63")).toBeVisible();
  expect(
    screen.getByRole("rowheader", { name: "43. Forecast-43" }),
  ).toHaveFocus();
  expect(screen.getByText("Stopped before starting")).toBeVisible();
  expect(screen.getByText("A calculation divided by zero.")).toBeVisible();
  fireEvent.change(screen.getByRole("combobox", { name: "Show steps" }), {
    target: { value: "attention" },
  });
  expect(screen.getAllByRole("rowheader")).toHaveLength(1);
  expect(
    screen.getByRole("rowheader", { name: "43. Forecast-43" }),
  ).toBeVisible();
  expect(screen.getByText("1 matching step · 63 total")).toBeVisible();
  expect(screen.queryByText("Not started")).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Show steps" }), {
    target: { value: "unstarted" },
  });
  expect(screen.getAllByRole("rowheader")).toHaveLength(20);
  expect(
    screen.getByRole("rowheader", { name: "44. Forecast-44" }),
  ).toBeVisible();
  expect(screen.queryByText("Stopped before starting")).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledOnce();
});

it("searches the whole ordered result by name, exact number and error code without more reads", async () => {
  const value = await longPartialResult();
  const fetch = vi.fn(async () => reply(value));
  vi.stubGlobal("fetch", fetch);
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  const search = await screen.findByRole("searchbox", { name: "Find step" });
  search.focus();
  for (const query of ["forecast-63", "63", "#63"]) {
    fireEvent.change(search, { target: { value: query } });
    expect(screen.getAllByRole("rowheader")).toHaveLength(1);
    expect(
      screen.getByRole("rowheader", { name: "63. Forecast-63" }),
    ).toBeVisible();
    expect(search).toHaveFocus();
  }
  fireEvent.change(search, { target: { value: "division_by_zero" } });
  expect(
    screen.getByRole("rowheader", { name: "43. Forecast-43" }),
  ).toBeVisible();
  fireEvent.change(search, { target: { value: "does-not-exist" } });
  expect(screen.getByText("No steps match these filters.")).toBeVisible();
  expect(screen.getByText("0 matching steps · 63 total")).toBeVisible();
  const clear = screen.getByRole("button", { name: "Clear step filters" });
  clear.focus();
  fireEvent.click(clear);
  expect(search).toHaveFocus();
  expect(search).toHaveValue("");
  expect(screen.getByText("Steps 1–20 of 63")).toBeVisible();
  expect(fetch).toHaveBeenCalledOnce();
});

it("retains filtered navigation across refresh, failed read recovery and task return under the same authority", async () => {
  const value = await longPartialResult();
  let denied = false;
  const reads: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      reads.push(body.program);
      return denied
        ? new Response(JSON.stringify({ code: "TASK_RESULT_READ_FAILED" }), {
            status: 500,
          })
        : reply(value);
    }),
  );
  const show = (generation: number, visible = true, current = catalog) => (
    <ViewMemoryProvider identity="planner">
      {visible && (
        <TaskRuleRun
          scope={scope}
          catalog={current}
          workflowId={workflowId}
          taskId={taskId}
          refreshGeneration={generation}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(show(0));
  const search = await screen.findByRole("searchbox", { name: "Find step" });
  fireEvent.change(search, { target: { value: "Forecast" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Show steps" }), {
    target: { value: "recorded" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next steps" }));
  expect(screen.getByText("Matches 21–40 of 42 · 63 total")).toBeVisible();
  search.focus();
  view.rerender(show(1));
  await waitFor(() => expect(reads).toHaveLength(2));
  await waitFor(() =>
    expect(screen.queryByText("Updating rule result…")).toBeNull(),
  );
  expect(search).toHaveFocus();
  expect(screen.getByText("Matches 21–40 of 42 · 63 total")).toBeVisible();
  denied = true;
  view.rerender(show(2));
  const retry = await screen.findByRole("button", {
    name: "Retry rule details",
  });
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  denied = false;
  retry.focus();
  fireEvent.click(retry);
  await screen.findByText("Matches 21–40 of 42 · 63 total");
  expect(screen.getByRole("searchbox", { name: "Find step" })).toHaveValue(
    "Forecast",
  );
  expect(screen.getByRole("combobox", { name: "Show steps" })).toHaveValue(
    "recorded",
  );
  view.rerender(show(2, false));
  view.rerender(show(2));
  await screen.findByText("Matches 21–40 of 42 · 63 total");
  view.rerender(show(2, true, { ...catalog, accessContext: "changed" }));
  await screen.findByText("Steps 1–20 of 63");
  expect(screen.getByRole("searchbox", { name: "Find step" })).toHaveValue("");
  expect(screen.getByRole("combobox", { name: "Show steps" })).toHaveValue(
    "all",
  );
  expect(
    reads.every(
      (program) =>
        JSON.stringify(program) ===
        JSON.stringify({
          languageVersion: 2,
          function: "application.rule.run.read",
          arguments: { workflowId },
        }),
    ),
  ).toBe(true);
});

it("clamps an unstarted page when the current result identifies its stopped step", async () => {
  const stopped = await longPartialResult();
  const running = {
    ...stopped,
    status: "running",
    errorCode: undefined,
    lineage: stopped.lineage.map((step) => ({ ...step, errorCode: null })),
  };
  let value: unknown = running;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reply(value)),
  );
  const show = (refreshGeneration: number) => (
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
      refreshGeneration={refreshGeneration}
    />
  );
  const view = render(show(0));
  await screen.findByRole("searchbox", { name: "Find step" });
  fireEvent.change(screen.getByRole("combobox", { name: "Show steps" }), {
    target: { value: "unstarted" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next steps" }));
  expect(screen.getByText("Matches 21–21 of 21 · 63 total")).toBeVisible();
  value = stopped;
  view.rerender(show(1));
  await screen.findByText("20 matching steps · 63 total");
  expect(
    screen.getByRole("rowheader", { name: "44. Forecast-44" }),
  ).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Show steps" })).toHaveValue(
    "unstarted",
  );
});

it("opens the exact filtered step receipt and withdraws results on application change", async () => {
  const value = await longPartialResult();
  const programs: unknown[] = [];
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      programs.push(body);
      if (body.applicationId !== scope.applicationId)
        return new Promise(() => {});
      if (body.program.function === "application.operation.receipt.read")
        return new Response(JSON.stringify({ code: "RECEIPT_UNAVAILABLE" }), {
          status: 403,
        });
      signal = init.signal;
      return reply(value);
    }),
  );
  const current = {
    ...catalog,
    functions: {
      ...catalog.functions,
      "application.operation.receipt.read": {},
    },
  };
  const view = render(
    <TaskRuleRun
      scope={scope}
      catalog={current}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find step" }),
    { target: { value: "42" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "View result for step 42" }),
  );
  await waitFor(() => expect(programs).toHaveLength(2));
  expect(programs[1]).toMatchObject({
    ...scope,
    program: {
      function: "application.operation.receipt.read",
      arguments: { operationId: "job-42" },
    },
  });
  view.rerender(
    <TaskRuleRun
      scope={{ ...scope, applicationId: "other" }}
      catalog={current}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Step result" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  expect(signal?.aborted).toBe(true);
});

it.each(["failed", "cancelled", "needs_inspection"])(
  "includes an admitted %s step in attention without treating later unstarted steps as problems",
  async (status) => {
    const base = await longPartialResult();
    const value = {
      ...base,
      errorCode: undefined,
      lineage: base.lineage.map((step) =>
        step.ordinal === 43
          ? { ...step, jobStatus: status, jobId: "job-43", errorCode: null }
          : step,
      ),
      checkpoints: [
        ...base.checkpoints,
        { ordinal: 43, jobId: "job-43", committed: false, receiptId: null },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply(value)),
    );
    render(
      <TaskRuleRun
        scope={scope}
        catalog={catalog}
        workflowId={workflowId}
        taskId={taskId}
      />,
    );
    fireEvent.change(
      await screen.findByRole("combobox", { name: "Show steps" }),
      { target: { value: "attention" } },
    );
    expect(screen.getAllByRole("rowheader")).toHaveLength(1);
    expect(
      screen.getByRole("rowheader", { name: "43. Forecast-43" }),
    ).toBeVisible();
    expect(screen.getByText("1 matching step · 63 total")).toBeVisible();
  },
);

it("keeps rendering bounded while finding a step at the contract's maximum run size", async () => {
  const base = await longPartialResult();
  const value = {
    ...base,
    unitCount: 10_000,
    remainingUnits: 9_958,
    lineage: Array.from({ length: 10_000 }, (_, index) =>
      index < base.lineage.length
        ? base.lineage[index]
        : {
            ...base.lineage[62],
            ordinal: index + 1,
            unitName: `Forecast-${index + 1}`,
          },
    ),
  };
  const fetch = vi.fn(async () => reply(value));
  vi.stubGlobal("fetch", fetch);
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
    />,
  );
  const search = await screen.findByRole("searchbox", { name: "Find step" });
  expect(screen.getAllByRole("rowheader")).toHaveLength(20);
  fireEvent.change(search, { target: { value: "10000" } });
  expect(screen.getAllByRole("rowheader")).toHaveLength(1);
  expect(
    screen.getByRole("rowheader", { name: "10000. Forecast-10000" }),
  ).toBeVisible();
  expect(fetch).toHaveBeenCalledOnce();
});

it("reads a group-owned original without a task and hides unsupported receipt actions", async () => {
  const value = await longPartialResult();
  const open = vi.fn();
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(init.body);
      calls.push(program.function);
      if (program.function === "application.rule.read")
        return reply({
          defined: true,
          ruleId: value.ruleId,
          stateToken: "f".repeat(64),
          programDigest: "9".repeat(64),
        });
      expect(program.function).toBe("application.rule.run.read");
      expect(program.arguments).toEqual({ workflowId });
      return reply(value);
    }),
  );
  render(
    <TaskRuleRun
      scope={scope}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          authorizationModel: "group_assignments",
        },
        functions: {
          ...catalog.functions,
          "application.operation.receipt.read": {},
        },
      }}
      workflowId={workflowId}
      onOpenReference={open}
    />,
  );
  expect(await screen.findByText("42 of 63 steps published")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /View result for step/ }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open current rule" }));
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(open.mock.calls[0][0]).toMatchObject({
    origin: null,
    returnTo: null,
    target: { kind: "definition", artifactId: value.ruleId },
  });
  expect(calls).toEqual(["application.rule.run.read", "application.rule.read"]);
});

it.each([
  "running",
  "cancel_requested",
  "needs_inspection",
  "partially_published",
])(
  "distinguishes published children awaiting a parent record from completed or unstarted steps during %s",
  async (status) => {
    const base = await longPartialResult();
    const value = {
      ...base,
      status,
      errorCode: undefined,
      lineage: base.lineage.map((step, index) =>
        index === 42
          ? {
              ...step,
              jobId: "unrecorded-child",
              jobStatus: "published",
              receiptRevision: 51,
              errorCode: null,
            }
          : step,
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply(value)),
    );
    render(
      <TaskRuleRun
        scope={scope}
        catalog={catalog}
        workflowId={workflowId}
        taskId={taskId}
      />,
    );
    expect(await screen.findByText("42 of 63 steps published")).toBeVisible();
    expect(
      screen.getByText("1 awaiting workflow record · 20 not started"),
    ).toBeVisible();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find step" }), {
      target: { value: "#43" },
    });
    expect(screen.getByText("Awaiting workflow record")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "View result for step 43" }),
    ).toBeNull();
  },
);

it.each([
  ["failed", "failed"],
  ["cancelled", "cancelled"],
  ["needs_inspection", "needs inspection"],
  ["accepted", "waiting for earlier steps"],
  ["ready", "queued"],
  ["running", "running"],
  ["staged", "awaiting publication"],
  ["future_state", "future state"],
])(
  "summarizes recorded child state %s without guessing that remaining steps failed",
  async (jobStatus, label) => {
    const base = await result();
    const value = {
      ...base,
      status: "needs_inspection",
      lineage: [
        { ...base.lineage[0], jobStatus, errorCode: null },
        base.lineage[1],
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reply(value)),
    );
    render(
      <TaskRuleRun
        scope={scope}
        catalog={catalog}
        workflowId={workflowId}
        taskId={taskId}
      />,
    );
    await screen.findByText("0 of 2 steps published");
    expect(screen.getByText(`1 ${label} · 1 not started`)).toBeVisible();
    expect(screen.queryByText(/Other steps may/)).toBeNull();
  },
);

it.each(["published", "partially_published"])(
  "observes %s without resetting filtered steps, focus or the published prefix",
  async (status) => {
    const base = await longPartialResult();
    const terminal = {
      ...base,
      errorCode: base.errorCode as string | undefined,
    };
    const running = {
      ...terminal,
      status: "running",
      errorCode: undefined,
      lineage: terminal.lineage.map((step) => ({ ...step, errorCode: null })),
    };
    if (status === "published") {
      terminal.status = status;
      terminal.errorCode = undefined;
      terminal.committedUnits = 63;
      terminal.remainingUnits = 0;
      terminal.lineageComplete = true;
      terminal.checkpoints = Array.from({ length: 63 }, (_, i) => ({
        ordinal: i + 1,
        jobId: `job-${i + 1}`,
        committed: true,
        receiptId: `job-${i + 1}`,
      }));
      terminal.lineage = terminal.lineage.map((step, i) => ({
        ...step,
        jobId: `job-${i + 1}`,
        jobStatus: "published",
        committed: true,
        receiptId: `job-${i + 1}`,
        receiptRevision: i + 8,
        errorCode: null,
      }));
    }
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    let reads = 0;
    const changed = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        expect(url).toBe("/api/read");
        expect(JSON.parse(String(init.body))).toEqual({
          ...scope,
          program: {
            languageVersion: 2,
            function: "application.rule.run.read",
            arguments: { workflowId },
          },
        });
        return reply(++reads === 1 ? running : terminal);
      }),
    );
    render(
      <TaskRuleRun
        scope={scope}
        catalog={catalog}
        workflowId={workflowId}
        taskId={taskId}
        onChanged={changed}
      />,
    );
    const search = await screen.findByRole("searchbox", { name: "Find step" });
    fireEvent.change(search, { target: { value: "Forecast" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Show steps" }), {
      target: { value: "recorded" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next steps" }));
    search.focus();
    vi.useFakeTimers();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(reads).toBe(2);
    await act(async () => {
      await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    });
    expect(search).toHaveFocus();
    expect(search).toHaveValue("Forecast");
    expect(screen.getByRole("combobox", { name: "Show steps" })).toHaveValue(
      "recorded",
    );
    expect(
      screen.getByText(
        `Matches 21–40 of ${terminal.committedUnits} · 63 total`,
      ),
    ).toBeVisible();
    expect(screen.queryByText("Updating rule result…")).toBeNull();
    const progress = screen.getByText(
      `${terminal.committedUnits} of 63 steps published`,
    ).parentElement;
    expect(progress).toHaveAttribute("role", "status");
    expect(progress).toHaveAttribute("aria-atomic", "true");
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(2);
  },
);

it.each(["unavailable", "authorization", "different-run", "regressed-prefix"])(
  "withdraws an automatic %s result and retries against the last verified run",
  async (failure) => {
    const terminal = await longPartialResult();
    const running = { ...terminal, status: "running" };
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const changed = vi.fn();
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        expect(url).toBe("/api/read");
        expect(JSON.parse(String(init.body)).program.arguments).toEqual({
          workflowId,
        });
        reads++;
        if (reads === 1) return reply(running);
        if (reads !== 2) return reply(terminal);
        if (failure === "different-run")
          return reply({ ...terminal, workflowId: "f".repeat(32) });
        if (failure === "regressed-prefix")
          return reply({
            ...running,
            committedUnits: 41,
            remainingUnits: 22,
            checkpoints: running.checkpoints.slice(0, 41),
          });
        return Response.json(
          {
            code:
              failure === "authorization"
                ? "APPLICATION_RULE_WORKFLOW_UNAVAILABLE"
                : "READ_UNAVAILABLE",
          },
          { status: failure === "authorization" ? 403 : 503 },
        );
      }),
    );
    render(
      <TaskRuleRun
        scope={scope}
        catalog={catalog}
        workflowId={workflowId}
        onChanged={changed}
      />,
    );
    await screen.findByText("42 of 63 steps published");
    vi.useFakeTimers();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    await waitForRender(() =>
      expect(
        screen.getByRole("button", { name: "Retry rule details" }),
      ).toBeVisible(),
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(2);
    const retry = screen.getByRole("button", { name: "Retry rule details" });
    retry.focus();
    fireEvent.click(retry);
    await waitForRender(() =>
      expect(screen.getByText("42 of 63 steps published")).toBeVisible(),
    );
    expect(
      screen.getByRole("heading", { name: "forecast-profit" }),
    ).toHaveFocus();
    expect(changed).toHaveBeenCalledOnce();
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(3);
  },
);

it.each(["explicit-refresh", "authority-change"])(
  "aborts a pending automatic read during %s and ignores its late result",
  async (change) => {
    const terminal = await longPartialResult();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    let finish!: (value: Response) => void;
    let signal!: AbortSignal;
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        if (++reads === 2) {
          signal = init.signal;
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        }
        return reply(
          reads === 1 ? { ...terminal, status: "running" } : terminal,
        );
      }),
    );
    const view = render(
      <TaskRuleRun scope={scope} catalog={catalog} workflowId={workflowId} />,
    );
    await screen.findByText("42 of 63 steps published");
    vi.useFakeTimers();
    hidden.mockReturnValue(false);
    fireEvent(document, new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(reads).toBe(2);
    view.rerender(
      <TaskRuleRun
        scope={scope}
        catalog={
          change === "authority-change"
            ? { ...catalog, accessContext: "changed" }
            : catalog
        }
        workflowId={workflowId}
        refreshGeneration={change === "explicit-refresh" ? 1 : 0}
      />,
    );
    expect(signal.aborted).toBe(true);
    await waitForRender(() =>
      expect(
        screen.queryByText(/Reading rule result|Updating rule result/),
      ).toBeNull(),
    );
    await act(async () => {
      finish(reply({ ...terminal, workflowId: "f".repeat(32) }));
    });
    expect(screen.getByText("42 of 63 steps published")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Retry rule details" }),
    ).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(150000));
    expect(reads).toBe(3);
  },
);

it("follows a long pending selected run past the old observation cutoff and resumes after hidden return", async () => {
  const base = await result();
  const running = {
    ...base,
    status: "running",
    errorCode: undefined,
    lineage: base.lineage.map((step) => ({
      ...step,
      jobId: null,
      jobStatus: "not_admitted",
      errorCode: null,
    })),
  };
  const terminal = {
    ...running,
    status: "published",
    committedUnits: 2,
    remainingUnits: 0,
    lineageComplete: true,
    checkpoints: running.lineage.map((step) => ({
      ordinal: step.ordinal,
      jobId: `job-${step.ordinal}`,
      committed: true,
      receiptId: `job-${step.ordinal}`,
    })),
    lineage: running.lineage.map((step) => ({
      ...step,
      jobId: `job-${step.ordinal}`,
      jobStatus: "published",
      committed: true,
      receiptId: `job-${step.ordinal}`,
      receiptRevision: step.ordinal + 1,
    })),
  };
  let published = false;
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const changed = vi.fn();
  const fetch = vi.fn(async (url, init) => {
    expect(url).toBe("/api/read");
    expect(JSON.parse(String(init.body))).toEqual({
      ...scope,
      program: {
        languageVersion: 2,
        function: "application.rule.run.read",
        arguments: { workflowId },
      },
    });
    return reply(published ? terminal : running);
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <TaskRuleRun
      scope={scope}
      catalog={catalog}
      workflowId={workflowId}
      taskId={taskId}
      onChanged={changed}
      onOpenReference={vi.fn()}
    />,
  );
  await screen.findByText("0 of 2 steps published");
  const open = screen.getByRole("button", { name: "Open current rule" });
  act(() => open.focus());
  const realSetTimeout = globalThis.setTimeout;
  async function tick() {
    await act(() => vi.advanceTimersByTimeAsync(2000));
    // Exact run validation awaits real WebCrypto, even with a virtual clock.
    for (let attempt = 0; attempt < 1000; attempt++) {
      await act(
        () => new Promise<void>((resolve) => realSetTimeout(resolve, 1)),
      );
      if (
        vi.getTimerCount() ||
        screen.queryByText("Automatic status updates paused.") ||
        screen.queryByText("2 of 2 steps published")
      )
        return;
    }
    throw new Error("The selected run read did not settle");
  }
  vi.useFakeTimers();
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  for (let i = 0; i < 75; i++) {
    await tick();
  }
  expect(fetch).toHaveBeenCalledTimes(76);
  expect(changed).not.toHaveBeenCalled();
  expect(open).toHaveFocus();
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  published = true;
  await act(() => vi.advanceTimersByTimeAsync(150000));
  expect(fetch).toHaveBeenCalledTimes(76);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  await tick();
  expect(fetch).toHaveBeenCalledTimes(77);
  expect(screen.getByText("2 of 2 steps published")).toBeVisible();
  expect(changed).toHaveBeenCalledOnce();
  expect(open).toHaveFocus();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(fetch).toHaveBeenCalledTimes(77);
  expect(changed).toHaveBeenCalledOnce();
});
