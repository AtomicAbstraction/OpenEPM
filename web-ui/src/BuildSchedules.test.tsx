import { useState } from "react";
import { ViewMemoryProvider } from "./view-memory";
import {
  discardUnsavedWork,
  usePreservedDraft,
  unsavedWorkSnapshot,
  setDraftIdentity,
} from "./unsaved-work";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  BuildSchedules,
  exactApplicationSchedule,
  exactScheduleAuthority,
  scheduleAuthorityStatus,
  exactScheduleOccurrences,
  scheduleListBody,
  scheduleMutationBody,
  scheduleReadBody,
} from "./BuildSchedules";
import { operationAdmissionResponse } from "./test-setup";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Application",
  status: "Active",
};
const catalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      ...["save", "activate", "deactivate", "read", "list"].map(
        (suffix) => `schedule.${suffix}`,
      ),
      "application.rule.read",
      "execution.delegation.read",
    ].map((name) => [name, {}]),
  ),
  revisions: {
    metadata: 7,
    data: 8,
    policy: 9,
    security: 10,
    commit: 11,
    schemaEpoch: 224,
  },
};

const scheduleDefinition = (scheduleId: string) => ({
  format: "openepm-application-schedule-v1",
  scheduleId,
  target: {
    kind: "ApplicationRule",
    ruleId: "margin.calculate",
    stateToken: "c".repeat(64),
    programDigest: "d".repeat(64),
  },
  bindings: {},
  pov: [],
  recurrence: {
    kind: "FixedInterval",
    intervalSeconds: 86400,
    firstDueAt: "2026-12-01T09:00:00Z",
    catchUpPolicy: "latest",
    maxCatchUp: 1,
  },
  retryPolicy: {
    maxAttempts: 3,
    backoffSeconds: 60,
    needsInspectionAfter: true,
  },
  cancellationPolicy: "PreserveCommittedStopFuture",
  delegation: {
    delegationId: "schedule.authority",
    stateToken: "e".repeat(64),
  },
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  discardUnsavedWork();
});

const authority = {
  delegation_id: "schedule.authority",
  state_token: "e".repeat(64),
  status: "Active" as const,
  issuer: "https://identity.example.test",
  subject_id: "scheduled-operator",
  operation_scope: ["application.rule.run"],
  valid_from: "2020-01-01T00:00:00Z",
  valid_until: "2099-01-01T00:00:00Z",
  schedule_id: null,
};

it.each([
  [{ status: "Revoked" as const }, "Revoked"],
  [{ valid_until: "2021-01-01T00:00:00Z" }, "Expired"],
  [{ valid_from: "2090-01-01T00:00:00Z" }, "Not yet valid"],
  [{ schedule_id: "another" }, "Bound to another schedule"],
  [{ operation_scope: [] }, "Rule execution is not permitted"],
  [{ state_token: "f".repeat(64) }, "Bound authority changed"],
] as const)(
  "explains the native bound-authority condition %j",
  (change, status) => {
    const current = exactScheduleAuthority(
      { defined: true, delegation: { ...authority, ...change } },
      authority.delegation_id,
    );
    expect(
      scheduleAuthorityStatus(
        current,
        "draft",
        authority.state_token,
        Date.parse("2026-11-17T00:00:00Z"),
      ),
    ).toBe(status);
  },
);

it("inspects the bound actor and changed pin without silently rebinding the schedule", async () => {
  const effects: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "execution.delegation.read")
        return new Response(
          JSON.stringify({
            result: {
              defined: true,
              delegation: { ...authority, state_token: "f".repeat(64) },
            },
          }),
        );
      if (
        !["schedule.list", "schedule.read", "application.rule.read"].includes(
          body.program.function,
        )
      )
        effects.push(body);
      return new Response(
        JSON.stringify({
          result:
            body.program.function === "schedule.list"
              ? { schedules: [savedSchedule], nextAfterScheduleId: null }
              : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Inspect bound authority" }),
  );
  expect(await screen.findByText("Bound authority changed")).toBeVisible();
  expect(screen.getByText("scheduled-operator")).toBeVisible();
  expect(screen.getByText("https://identity.example.test")).toBeVisible();
  expect(screen.getByRole("button", { name: "Activate" })).toBeEnabled();
  // Inspection is not a browser authorization gate; the core validates the exact saved binding.
  expect(effects).toEqual([]);
});

it("withdraws a prior execution authority while checking again and keeps denial details out of the schedule", async () => {
  let reads = 0;
  let finishRead!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "execution.delegation.read") {
        if (++reads > 1)
          return new Promise<Response>((resolve) => (finishRead = resolve));
        return new Response(
          JSON.stringify({ result: { defined: true, delegation: authority } }),
        );
      }
      return new Response(
        JSON.stringify({
          result:
            program.function === "schedule.list"
              ? { schedules: [savedSchedule], nextAfterScheduleId: null }
              : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  const inspect = await screen.findByRole("button", {
    name: "Inspect bound authority",
  });
  fireEvent.click(inspect);
  expect(await screen.findByText("scheduled-operator")).toBeVisible();

  fireEvent.click(inspect);
  expect(screen.queryByText("scheduled-operator")).not.toBeInTheDocument();
  expect(inspect).toBeDisabled();
  await act(async () =>
    finishRead(
      new Response(
        JSON.stringify({
          code: "APPLICATION_GRANT_REQUIRED",
          message: "private identity directory response",
        }),
        { status: 403 },
      ),
    ),
  );
  expect(
    screen.getByText("The execution authority could not be verified."),
  ).toBeVisible();
  expect(screen.queryByText("scheduled-operator")).not.toBeInTheDocument();
  expect(
    screen.queryByText(/private identity directory response/),
  ).not.toBeInTheDocument();
  expect(inspect).toBeEnabled();
});

it("keeps a late inspection result hidden after the catalogue removes support", async () => {
  let finishRead!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const fetch = vi.fn(async (_url, init) => {
    const { program } = JSON.parse(String(init?.body));
    if (program.function === "execution.delegation.read") {
      signal = init?.signal as AbortSignal;
      return new Promise<Response>((resolve) => (finishRead = resolve));
    }
    return new Response(
      JSON.stringify({
        result:
          program.function === "schedule.list"
            ? { schedules: [savedSchedule], nextAfterScheduleId: null }
            : { defined: true, schedule: savedSchedule },
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  const inspect = await screen.findByRole("button", {
    name: "Inspect bound authority",
  });
  fireEvent.click(inspect);
  await waitFor(() => expect(signal).toBeDefined());
  const functions = { ...catalog.functions };
  delete functions["execution.delegation.read"];
  rerender(<BuildSchedules app={app} catalog={{ ...catalog, functions }} />);
  expect(signal?.aborted).toBe(true);
  expect(
    screen.getByText(
      /Authority inspection is unavailable through the current application catalogue/,
    ),
  ).toBeVisible();
  expect(inspect).toBeDisabled();
  await act(async () =>
    finishRead(
      new Response(
        JSON.stringify({ result: { defined: true, delegation: authority } }),
      ),
    ),
  );
  expect(screen.queryByText("scheduled-operator")).not.toBeInTheDocument();
  rerender(<BuildSchedules app={app} catalog={catalog} />);
  expect(inspect).toBeEnabled();
  expect(screen.queryByText("scheduled-operator")).not.toBeInTheDocument();
});

const occurrenceItem = (sequence: number) => ({
  occurrenceId: `occ-${sequence}`,
  taskId: `task-${sequence}`,
  sequence,
  dueAt: "2026-11-17T09:00:00Z",
  nativeStatus: "published",
  status: "Succeeded",
  scheduleStateToken: "b".repeat(64),
  currentPin: true,
  workflowId: null,
});

it("reads three native descending occurrence pages and exposes only exact task references", async () => {
  const cursors: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const query = body.program.arguments.occurrences;
      if (query) {
        cursors.push(query.afterSequence);
        expect(query.expectedStateToken).toBe(savedSchedule.stateToken);
        const sequence =
          query.afterSequence === undefined
            ? 90
            : query.afterSequence === 90
              ? 60
              : 30;
        return new Response(
          JSON.stringify({
            result: {
              defined: true,
              schedule: savedSchedule,
              occurrences: {
                scheduleStateToken: savedSchedule.stateToken,
                items: [
                  {
                    ...occurrenceItem(sequence),
                    ...(sequence === 30
                      ? {
                          scheduleStateToken: "c".repeat(64),
                          currentPin: false,
                        }
                      : {}),
                  },
                ],
                hasMore: sequence !== 30,
                nextAfterSequence: sequence === 30 ? null : sequence,
              },
            },
          }),
        );
      }
      return new Response(
        JSON.stringify({
          result:
            body.program.function === "schedule.list"
              ? { schedules: [savedSchedule], nextAfterScheduleId: null }
              : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Scheduled runs" }));
  expect(await screen.findByText(/1 visible occurrences loaded/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show older runs" }));
  expect(await screen.findByText(/2 visible occurrences loaded/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show older runs" }));
  expect(
    await screen.findByText("3 visible occurrences loaded."),
  ).toBeVisible();
  expect(screen.getByText("Earlier settings")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Show older runs" })).toBeNull();
  expect(cursors).toEqual([undefined, 90, 60]);
  expect(
    screen
      .getAllByRole("link", { name: "Inspect task" })[0]
      .getAttribute("href"),
  ).toContain("task-90");
});

it("rejects mixed schedule versions and non-descending or repeated occurrence references", () => {
  const page = {
    scheduleStateToken: savedSchedule.stateToken,
    items: [occurrenceItem(40)],
    hasMore: true,
    nextAfterSequence: 40,
  };
  expect(() =>
    exactScheduleOccurrences(
      { ...page, scheduleStateToken: "f".repeat(64) },
      savedSchedule.stateToken,
    ),
  ).toThrow("does not match");
  expect(() =>
    exactScheduleOccurrences(page, savedSchedule.stateToken, [], 30),
  ).toThrow("invalid or repeated");
  expect(() =>
    exactScheduleOccurrences(
      page,
      savedSchedule.stateToken,
      [occurrenceItem(40)],
      50,
    ),
  ).toThrow("invalid or repeated");
  expect(() =>
    exactScheduleOccurrences(
      { ...page, nextAfterSequence: 41 },
      savedSchedule.stateToken,
    ),
  ).toThrow("did not advance");
  expect(() =>
    exactScheduleOccurrences(
      { ...page, items: [{ ...occurrenceItem(40), currentPin: false }] },
      savedSchedule.stateToken,
    ),
  ).toThrow("invalid or repeated");
});

it("preserves the exact browser schedule contracts", () => {
  expect(scheduleListBody({ workspaceId: "ws", applicationId: "app" })).toEqual(
    {
      workspaceId: "ws",
      applicationId: "app",
      program: {
        languageVersion: 2,
        function: "schedule.list",
        arguments: { limit: 100 },
      },
    },
  );
  expect(
    scheduleReadBody({ workspaceId: "ws", applicationId: "app" }, "nightly")
      .program.arguments,
  ).toEqual({ scheduleId: "nightly" });
  expect(
    scheduleMutationBody(
      app,
      catalog,
      "schedule.activate",
      {
        scheduleId: "nightly",
        expectedStateToken: "b".repeat(64),
      },
      "schedule-key-1",
    ),
  ).toMatchObject({
    confirmed: true,
    idempotencyKey: "schedule-key-1",
    program: {
      function: "schedule.activate",
      arguments: {
        scheduleId: "nightly",
        expectedStateToken: "b".repeat(64),
        expectedMetadataRevision: 7,
        expectedPolicyRevision: 9,
        expectedSchemaEpoch: 224,
      },
    },
  });
});

it("reads and opens authoritative current generic schedules", async () => {
  const definition = scheduleDefinition("nightly");
  const row = {
    scheduleId: "nightly",
    stateToken: "b".repeat(64),
    definition,
    definitionDigest: "a".repeat(64),
    status: "Active" as const,
    targetStatus: "Current" as const,
    effectiveStatus: "Active" as const,
    reasonCode: null,
    updatedAt: "2026-11-02T00:00:00Z",
  };
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ url, body });
      const fn = (body.program as { function: string }).function;
      return new Response(
        JSON.stringify(
          fn.endsWith(".list")
            ? { result: { schedules: [row], nextAfterScheduleId: null } }
            : { result: { defined: true, schedule: row } },
        ),
        { status: 200 },
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  await screen.findByText("nightly");
  expect(screen.getByText("margin.calculate")).toBeInTheDocument();
  expect(screen.getByText("Every 1 day")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Schedule name")).toHaveValue("nightly"),
  );
  expect(screen.getByLabelText("Rule name")).toHaveValue("margin.calculate");
  expect(
    screen.queryByText(/stateToken|programDigest/),
  ).not.toBeInTheDocument();
  expect(calls.map((call) => call.url)).toEqual([
    "/api/application-schedule",
    "/api/application-schedule",
    "/api/read",
  ]);
  expect((calls[2].body.program as { function: string }).function).toBe(
    "application.rule.read",
  );
  expect(screen.getByRole("tab", { name: "Schedule" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

it("does not render when generic schedule discovery is absent", () => {
  const hidden = { ...catalog, functions: {} };
  const { container } = render(<BuildSchedules app={app} catalog={hidden} />);
  expect(container).toBeEmptyDOMElement();
});

it("binds a workflow target to the exact published schedule", async () => {
  const digest = "d".repeat(64);
  const definition = scheduleDefinition("nightly");
  const result = {
    defined: true,
    schedule: {
      scheduleId: "nightly",
      stateToken: "b".repeat(64),
      definition,
      definitionDigest: digest,
      status: "Active",
      targetStatus: "Current",
      effectiveStatus: "Active",
      reasonCode: null,
      updatedAt: "2026-11-02T00:00:00Z",
    },
  };
  expect(() =>
    exactApplicationSchedule(
      {
        ...result,
        schedule: { ...result.schedule, stateToken: "c".repeat(64) },
      },
      { scheduleId: "nightly", stateToken: "b".repeat(64), digest },
    ),
  ).toThrow("INVALID_APPLICATION_SCHEDULE_RESPONSE");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.program.arguments).toEqual({ scheduleId: "nightly" });
      return new Response(JSON.stringify({ result }));
    }),
  );
  render(
    <BuildSchedules
      app={app}
      catalog={catalog}
      target={{ scheduleId: "nightly", stateToken: "b".repeat(64), digest }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Schedule name")).toHaveValue("nightly"),
  );
});

const savedSchedule = {
  scheduleId: "draft",
  stateToken: "b".repeat(64),
  definition: scheduleDefinition("draft"),
  definitionDigest: "a".repeat(64),
  status: "Saved" as const,
  targetStatus: "Current" as const,
  effectiveStatus: "Saved" as const,
  reasonCode: null,
  updatedAt: "2026-11-07T00:00:00Z",
};

const blockedSchedule = {
  ...savedSchedule,
  scheduleId: "blocked",
  definition: { ...savedSchedule.definition, scheduleId: "blocked" },
  status: "Active" as const,
  targetStatus: "Stale" as const,
  effectiveStatus: "Blocked" as const,
  reasonCode: "APPLICATION_SCHEDULE_TARGET_STALE" as const,
};

it("keeps Active workflow targets strict while allowing the server's Saved inspection contract", () => {
  const target = {
    scheduleId: "draft",
    stateToken: "b".repeat(64),
    digest: "a".repeat(64),
  };
  const response = { defined: true, schedule: savedSchedule };
  expect(() => exactApplicationSchedule(response, target)).toThrow(
    "INVALID_APPLICATION_SCHEDULE_RESPONSE",
  );
  expect(exactApplicationSchedule(response, target, false)).toEqual(
    savedSchedule,
  );
  expect(() =>
    exactApplicationSchedule(
      response,
      { ...target, stateToken: "c".repeat(64) },
      false,
    ),
  ).toThrow("INVALID_APPLICATION_SCHEDULE_RESPONSE");
});

it("opens a Saved schedule and prevents activation of a visibly changed definition", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          result: body.program.function.endsWith(".list")
            ? { schedules: [savedSchedule], nextAfterScheduleId: null }
            : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  expect(screen.queryByLabelText("Schedule name")).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  expect(await screen.findByRole("button", { name: "Activate" })).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Repeat every (minutes)"), {
    target: { value: "60" },
  });
  expect(screen.getByRole("button", { name: "Activate" })).toBeDisabled();
});

it("shows a stale target as blocked and refuses to activate or bind it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          result: body.program.function.endsWith(".list")
            ? { schedules: [blockedSchedule], nextAfterScheduleId: null }
            : { defined: true, schedule: blockedSchedule },
        }),
      );
    }),
  );
  const target = {
    scheduleId: blockedSchedule.scheduleId,
    stateToken: blockedSchedule.stateToken,
    digest: blockedSchedule.definitionDigest,
  };
  expect(() =>
    exactApplicationSchedule(
      { defined: true, schedule: blockedSchedule },
      target,
    ),
  ).toThrow("INVALID_APPLICATION_SCHEDULE_RESPONSE");
  render(<BuildSchedules app={app} catalog={catalog} />);
  expect(await screen.findByText("Blocked")).toBeVisible();
  expect(screen.getByText(/Target changed; rebind/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByText(/target rule changed/i)).toBeVisible();
  expect(screen.getByRole("button", { name: "Activate" })).toBeDisabled();
});

it("preserves a new schedule until its close transition is accepted", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: { schedules: [], nextAfterScheduleId: null },
          }),
        ),
    ),
  );
  let accept: (() => void) | undefined;
  const transition = vi.fn((action: () => void) => {
    accept = action;
  });
  render(
    <BuildSchedules
      app={app}
      catalog={catalog}
      onRequestTransition={transition}
    />,
  );
  const newSchedule = screen.getByRole("button", { name: "New schedule" });
  await waitFor(() => expect(newSchedule).toBeEnabled());
  fireEvent.click(newSchedule);
  fireEvent.change(screen.getByLabelText("Schedule name"), {
    target: { value: "draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "All schedules" }));
  expect(transition).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Schedule name")).toHaveValue("draft");
  act(() => {
    discardUnsavedWork();
    accept?.();
  });
  expect(screen.queryByLabelText("Schedule name")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "New schedule" }));
  expect(screen.getByLabelText("Schedule name")).toHaveValue("");
});

it("builds a governed schedule through business fields without exposing version keys", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (String(url) === "/api/read")
        return new Response(
          JSON.stringify({
            result: {
              defined: true,
              ruleId: "margin.calculate",
              stateToken: "c".repeat(64),
              programDigest: "d".repeat(64),
              status: "Active",
              program: {
                arguments: {
                  parameters: [
                    {
                      name: "Comment",
                      type: "String",
                    },
                    {
                      name: "Scenario",
                      type: "Member",
                      dimensionId: "Scenario",
                      required: false,
                    },
                  ],
                },
              },
            },
          }),
        );
      if (String(url) === "/api/execution-delegation")
        return new Response(
          JSON.stringify({
            result: {
              defined: true,
              delegation: {
                delegation_id: "schedule.authority",
                state_token: "e".repeat(64),
                status: "Active",
                issuer: "https://identity.example.test",
                subject_id: "scheduled-operator",
                operation_scope: ["application.rule.run"],
                valid_from: "2020-01-01T00:00:00Z",
                valid_until: "2099-01-01T00:00:00Z",
                schedule_id: null,
              },
            },
          }),
        );
      expect(body.program.function).toBe("schedule.list");
      return new Response(
        JSON.stringify({
          result: { schedules: [], nextAfterScheduleId: null },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  const create = screen.getByRole("button", { name: "New schedule" });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  expect(
    screen.queryByRole("region", { name: "Exact member scope" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Add POV member" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/POV 1 member/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Schedule name"), {
    target: { value: "nightly.margin" },
  });
  fireEvent.change(screen.getByLabelText("Rule name"), {
    target: { value: "margin.calculate" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Use latest rule version" }),
  );
  const comment = await screen.findByLabelText("Comment");
  expect(
    screen.getByRole("region", { name: "Exact member scope" }),
  ).toBeVisible();
  expect(screen.queryByLabelText("Scenario")).not.toBeInTheDocument();
  fireEvent.change(comment, { target: { value: "Nightly margin" } });
  fireEvent.change(screen.getByLabelText("First run (UTC)"), {
    target: { value: "2026-12-01T09:00" },
  });
  fireEvent.change(screen.getByLabelText("Authority name"), {
    target: { value: "schedule.authority" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Use latest authority version" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled(),
  );
  expect(screen.queryByText("c".repeat(64))).not.toBeInTheDocument();
  expect(screen.queryByText("d".repeat(64))).not.toBeInTheDocument();
  expect(screen.queryByText("e".repeat(64))).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("Schedule definition JSON"),
  ).not.toBeInTheDocument();
});

it("uses one signed admission for an exact schedule retry", async () => {
  const submissions: Record<string, unknown>[] = [];
  let admissions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission") {
        admissions += 1;
        return operationAdmissionResponse("4");
      }
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "schedule.save") {
        submissions.push(body);
        if (submissions.length === 1) throw new TypeError("Response lost");
        return new Response(
          JSON.stringify({
            result: {
              status: "Saved",
              operationId: body.idempotencyKey,
              scheduleId: "draft",
            },
          }),
        );
      }
      return new Response(
        JSON.stringify({
          result: body.program.function.endsWith(".list")
            ? { schedules: [savedSchedule], nextAfterScheduleId: null }
            : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  const open = await screen.findByRole("button", { name: "Open" });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  await screen.findByLabelText("Repeat every (minutes)");
  fireEvent.change(screen.getByLabelText("Repeat every (minutes)"), {
    target: { value: "60" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Response lost");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getByLabelText("Repeat every (minutes)")).toBeDisabled();
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.now() + 60 * 60 * 1000);
  fireEvent.click(
    screen.getByRole("button", { name: "Reconcile original schedule action" }),
  );
  expect(await screen.findByText("Schedule Saved recorded.")).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled(),
  );
  expect(
    screen.queryByRole("heading", { name: "Create a rule schedule" }),
  ).not.toBeInTheDocument();
  clock.mockRestore();
  expect(admissions).toBe(1);
  expect(submissions).toHaveLength(2);
  expect(submissions[1]).toEqual(submissions[0]);
  expect(submissions[0].idempotencyKey).toMatch(/^oa1_/);
});

it("keeps an admitted schedule action across catalogue refresh and ignores its canceled acknowledgement", async () => {
  const submissions: Array<{
    body: { idempotencyKey: string };
    signal: AbortSignal | null | undefined;
  }> = [];
  let answerOriginal: ((response: Response) => void) | undefined;
  let admissions = 0;
  const confirmation = (operationId: string) =>
    new Response(
      JSON.stringify({
        result: { status: "Saved", operationId, scheduleId: "draft" },
      }),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission") {
        admissions += 1;
        return operationAdmissionResponse("6");
      }
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "schedule.save") {
        submissions.push({ body, signal: init?.signal });
        if (submissions.length === 1)
          return new Promise<Response>((resolve) => (answerOriginal = resolve));
        if (submissions.length === 2)
          return new Response(
            JSON.stringify({ error: "APPLICATION_SCHEDULE_STALE_CONTEXT" }),
            { status: 409 },
          );
        return confirmation(body.idempotencyKey);
      }
      return new Response(
        JSON.stringify({
          result:
            body.program.function === "schedule.list"
              ? { schedules: [savedSchedule], nextAfterScheduleId: null }
              : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  const view = render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.change(await screen.findByLabelText("Repeat every (minutes)"), {
    target: { value: "61" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(submissions).toHaveLength(1));
  const reader = {
    ...catalog,
    applicationAccess: { ...catalog.applicationAccess, role: "Reader" },
    functions: Object.fromEntries(
      Object.entries(catalog.functions).filter(
        ([name]) =>
          ![
            "schedule.save",
            "schedule.activate",
            "schedule.deactivate",
          ].includes(name),
      ),
    ),
    revisions: {
      ...catalog.revisions,
      security: catalog.revisions.security + 1,
    },
  };
  view.rerender(<BuildSchedules app={app} catalog={reader} />);
  expect(submissions[0].signal?.aborted).toBe(true);
  expect(
    screen.getByRole("button", { name: "Reconcile original schedule action" }),
  ).toBeDisabled();
  expect(
    screen.getByText(
      "Reconciliation is unavailable with the current schedule capabilities.",
    ),
  ).toBeVisible();
  await act(async () =>
    answerOriginal?.(confirmation(submissions[0].body.idempotencyKey)),
  );
  expect(
    screen.queryByText("Schedule Saved recorded."),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Original schedule action" }),
  ).toBeVisible();
  expect(screen.getByLabelText("Repeat every (minutes)")).toHaveValue(61);

  // When the projection is absent, no original schedule data is displayed.
  view.rerender(<BuildSchedules app={app} catalog={null} />);
  expect(
    screen.queryByRole("region", { name: "Original schedule action" }),
  ).not.toBeInTheDocument();
  view.unmount();
  const restored = render(<BuildSchedules app={app} catalog={null} />);
  await act(async () => {});
  restored.rerender(<BuildSchedules app={app} catalog={catalog} />);
  await screen.findByRole("region", { name: "Original schedule action" });
  restored.rerender(
    <BuildSchedules
      app={{ ...app, applicationId: "sibling" }}
      catalog={catalog}
    />,
  );
  await screen.findByRole("button", { name: "Open" });
  expect(
    screen.queryByRole("region", { name: "Original schedule action" }),
  ).not.toBeInTheDocument();
  restored.rerender(<BuildSchedules app={app} catalog={catalog} />);
  const reconcile = await screen.findByRole("button", {
    name: "Reconcile original schedule action",
  });
  await waitFor(() => expect(reconcile).toBeEnabled());
  fireEvent.click(reconcile);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "APPLICATION_SCHEDULE_STALE_CONTEXT",
  );
  expect(
    screen.queryByText("Schedule Saved recorded."),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("Repeat every (minutes)")).toHaveValue(61);
  await waitFor(() => expect(reconcile).toBeEnabled());
  fireEvent.click(reconcile);
  expect(await screen.findByText("Schedule Saved recorded.")).toBeVisible();
  expect(admissions).toBe(1);
  expect(submissions.map(({ body }) => body)).toEqual([
    submissions[0].body,
    submissions[0].body,
    submissions[0].body,
  ]);
});

it("keeps the new exact schedule visible when a canceled earlier target returns late", async () => {
  const pending: Array<{
    arguments: { scheduleId: string };
    resolve: (response: Response) => void;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "schedule.list")
        return Promise.resolve(
          new Response(
            JSON.stringify({
              result: { schedules: [], nextAfterScheduleId: null },
            }),
          ),
        );
      return new Promise<Response>((resolve) => {
        pending.push({
          arguments: body.program.arguments,
          resolve,
        });
      });
    }),
  );
  const target = {
    scheduleId: "first",
    stateToken: "b".repeat(64),
    digest: "a".repeat(64),
  };
  const { rerender } = render(
    <BuildSchedules app={app} catalog={catalog} target={target} />,
  );
  await waitFor(() => expect(pending).toHaveLength(1));
  rerender(
    <BuildSchedules
      app={app}
      catalog={catalog}
      target={{ ...target, scheduleId: "second" }}
    />,
  );
  await waitFor(() => expect(pending).toHaveLength(2));
  const response = (id: string) =>
    new Response(
      JSON.stringify({
        result: {
          defined: true,
          schedule: {
            ...savedSchedule,
            scheduleId: id,
            definition: { ...savedSchedule.definition, scheduleId: id },
            status: "Active",
            effectiveStatus: "Active",
          },
        },
      }),
    );
  await act(async () => pending[1].resolve(response("second")));
  expect(screen.getByLabelText("Schedule name")).toHaveValue("second");
  await act(async () => pending[0].resolve(response("first")));
  expect(screen.getByLabelText("Schedule name")).toHaveValue("second");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("refuses schedule save before dispatch when recovery capacity is fully pinned", async () => {
  const effects: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("5");
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "schedule.save")
        effects.push(body.idempotencyKey);
      return new Response(
        JSON.stringify({
          result: body.program.function.endsWith(".list")
            ? { schedules: [savedSchedule], nextAfterScheduleId: null }
            : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  const open = await screen.findByRole("button", { name: "Open" });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  await screen.findByLabelText("Repeat every (minutes)");
  fireEvent.change(screen.getByLabelText("Repeat every (minutes)"), {
    target: { value: "60" },
  });
  for (let index = 0; index < 24; index += 1) {
    const pin = renderHook(() =>
      usePreservedDraft(
        "ws",
        "app",
        `pending-${index}`,
        "Unconfirmed operation",
        false,
        { packet: "" },
        () => undefined,
      ),
    );
    act(() => {
      pin.result.current.retain({ packet: `original-${index}` });
    });
    pin.unmount();
  }
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "cannot retain another recovery record",
  );
  expect(effects).toEqual([]);
  expect(
    unsavedWorkSnapshot().filter(
      (item) => item.label === "Unconfirmed operation",
    ),
  ).toHaveLength(24);
});

it("never stores the old actor's schedule proposal or packet under a replacement identity", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("6");
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "schedule.save")
        throw new TypeError("Response lost");
      return new Response(
        JSON.stringify({
          result: body.program.function.endsWith(".list")
            ? { schedules: [savedSchedule], nextAfterScheduleId: null }
            : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  const forActor = (subjectId: string) => ({
    ...catalog,
    applicationAccess: {
      ...catalog.applicationAccess,
      issuer: "issuer",
      subjectId,
    },
  });
  setDraftIdentity("actor-one");
  const view = render(<BuildSchedules app={app} catalog={forActor("one")} />);
  const open = await screen.findByRole("button", { name: "Open" });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  fireEvent.change(await screen.findByLabelText("Repeat every (minutes)"), {
    target: { value: "61" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Response lost");
  setDraftIdentity("actor-two");
  view.rerender(<BuildSchedules app={app} catalog={forActor("two")} />);
  await screen.findByRole("button", { name: "Open" });
  expect(
    screen.queryByRole("region", { name: "Original schedule action" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("Repeat every (minutes)"),
  ).not.toBeInTheDocument();
  expect(
    unsavedWorkSnapshot().some((item) => item.id.startsWith("actor-two:")),
  ).toBe(false);
  view.unmount();
  const remount = render(
    <BuildSchedules app={app} catalog={forActor("two")} />,
  );
  await screen.findByRole("button", { name: "Open" });
  expect(
    screen.queryByRole("region", { name: "Original schedule action" }),
  ).not.toBeInTheDocument();
  remount.unmount();
  setDraftIdentity("actor-one");
  render(<BuildSchedules app={app} catalog={forActor("one")} />);
  await screen.findByRole("region", { name: "Original schedule action" });
  expect(screen.getByLabelText("Repeat every (minutes)")).toHaveValue(61);
});

it("describes a missing schedule read as unavailable without inventing a denial", () => {
  render(
    <BuildSchedules
      app={app}
      catalog={{ ...catalog, functions: {} }}
      target={{
        scheduleId: "draft",
        stateToken: "a".repeat(64),
        digest: "b".repeat(64),
      }}
    />,
  );
  expect(
    screen.getByText(
      "Schedule inspection is unavailable in the current application context.",
    ),
  ).toBeVisible();
  expect(screen.queryByText(/not authorized/)).not.toBeInTheDocument();
});

const savedRuleResponse = (change: Record<string, unknown> = {}) => ({
  defined: true,
  ruleId: "margin.calculate",
  stateToken: "c".repeat(64),
  programDigest: "d".repeat(64),
  status: "Active",
  program: {
    arguments: {
      parameters: [{ name: "Comment", type: "String", required: false }],
    },
  },
  ...change,
});

it("reads matching saved parameters automatically, retains draft inputs across views, and never silently rebinds a changed rule", async () => {
  let changed = true;
  const calls: string[] = [];
  const row = {
    ...savedSchedule,
    definition: {
      ...savedSchedule.definition,
      bindings: { Comment: "Saved note" },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      calls.push(program.function);
      const result =
        program.function === "application.rule.read"
          ? savedRuleResponse(changed ? { stateToken: "f".repeat(64) } : {})
          : program.function === "schedule.list"
            ? { schedules: [row], nextAfterScheduleId: null }
            : { defined: true, schedule: row };
      return new Response(JSON.stringify({ result }));
    }),
  );
  const transition = vi.fn();
  render(
    <BuildSchedules
      app={app}
      catalog={catalog}
      onRequestTransition={transition}
    />,
  );
  const opener = await screen.findByRole("button", { name: "Open" });
  opener.focus();
  fireEvent.click(opener);
  expect(
    await screen.findByText(/The published rule has changed/),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Activate" })).toBeEnabled();
  expect(screen.queryByText(/Unsaved changes/)).not.toBeInTheDocument();
  changed = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry parameter read" }));
  const input = await screen.findByLabelText("Comment");
  expect(input).toHaveValue("Saved note");
  fireEvent.change(input, { target: { value: "Draft note" } });
  fireEvent.click(screen.getByRole("tab", { name: "Scheduled runs" }));
  expect(
    screen.getByText(/Occurrence inspection uses the saved definition/),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
  expect(screen.getByLabelText("Comment")).toHaveValue("Draft note");
  fireEvent.click(screen.getByRole("button", { name: "All schedules" }));
  expect(transition).toHaveBeenCalledOnce();
  expect(
    calls.every((fn) =>
      ["schedule.list", "schedule.read", "application.rule.read"].includes(fn),
    ),
  ).toBe(true);
  expect(calls.filter((fn) => fn === "application.rule.read")).toHaveLength(2);
});

it("cancels automatic occurrence and parameter reads across applications and keeps the new application's rows", async () => {
  const pending: Array<{
    app: string;
    kind: string;
    signal: AbortSignal;
    resolve: (response: Response) => void;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "application.rule.read" ||
        body.program.arguments.occurrences
      ) {
        return new Promise<Response>((resolve) =>
          pending.push({
            app: body.applicationId,
            kind: body.program.function,
            signal: init.signal,
            resolve,
          }),
        );
      }
      expect(["schedule.list", "schedule.read"]).toContain(
        body.program.function,
      );
      return new Response(
        JSON.stringify({
          result:
            body.program.function === "schedule.list"
              ? { schedules: [savedSchedule], nextAfterScheduleId: null }
              : { defined: true, schedule: savedSchedule },
        }),
      );
    }),
  );
  const view = render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Scheduled runs" }));
  await waitFor(() => expect(pending).toHaveLength(2));
  expect(screen.getByRole("button", { name: "All schedules" })).toBeEnabled();
  view.rerender(
    <BuildSchedules
      app={{ ...app, applicationId: "another-app" }}
      catalog={catalog}
    />,
  );
  await waitFor(() =>
    expect(pending.every((read) => read.signal.aborted)).toBe(true),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Scheduled runs" }));
  await waitFor(() => expect(pending).toHaveLength(4));
  const response = (read: (typeof pending)[number], label: string) =>
    new Response(
      JSON.stringify({
        result:
          read.kind === "application.rule.read"
            ? savedRuleResponse({
                program: {
                  arguments: {
                    parameters: [
                      { name: label, type: "String", required: false },
                    ],
                  },
                },
              })
            : {
                defined: true,
                schedule: savedSchedule,
                occurrences: {
                  scheduleStateToken: savedSchedule.stateToken,
                  items: [{ ...occurrenceItem(10), status: label }],
                  hasMore: false,
                  nextAfterSequence: null,
                },
              },
      }),
    );
  await act(async () => {
    for (const read of pending.filter((read) => read.app === "another-app"))
      read.resolve(response(read, "Second application"));
  });
  expect(
    await screen.findByRole("cell", { name: "Second application" }),
  ).toBeVisible();
  await act(async () => {
    for (const read of pending.filter((read) => read.app === "app"))
      read.resolve(response(read, "Old application"));
  });
  expect(screen.queryByText("Old application")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Schedule" }));
  expect(screen.getByLabelText("Second application")).toBeVisible();
  expect(screen.queryByLabelText("Old application")).not.toBeInTheDocument();
});

it.each([undefined, null])(
  "distinguishes omitted rule parameters from malformed parameters (%s)",
  async (parameters) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            result:
              program.function === "application.rule.read"
                ? savedRuleResponse({
                    program: {
                      arguments: parameters === undefined ? {} : { parameters },
                    },
                  })
                : program.function === "schedule.list"
                  ? { schedules: [savedSchedule], nextAfterScheduleId: null }
                  : { defined: true, schedule: savedSchedule },
          }),
        );
      }),
    );
    render(<BuildSchedules app={app} catalog={catalog} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    if (parameters === undefined) {
      expect(
        await screen.findByText("No parameters are required."),
      ).toBeVisible();
      expect(
        screen.queryByRole("group", { name: "Point of view" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Retry parameter read" }),
      ).not.toBeInTheDocument();
    } else {
      expect(
        await screen.findByText(
          "The current rule does not expose valid named parameters.",
        ),
      ).toBeVisible();
    }
    expect(screen.queryByText(/Unsaved changes/)).not.toBeInTheDocument();
  },
);

function scheduleRevisionServer(initiallyDefined = true) {
  let defined = initiallyDefined;
  let policy = catalog.revisions.policy;
  let current = {
    ...structuredClone(savedSchedule),
    status: "Saved" as "Saved" | "Active",
    effectiveStatus: "Saved" as "Saved" | "Active",
  };
  const effects: { function: string; policy: number }[] = [];
  const admissions: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const fn = body.program.function;
      if (String(url) === "/api/operation-admission") {
        admissions.push(fn);
        return operationAdmissionResponse(String(admissions.length));
      }
      if (["schedule.save", "schedule.activate"].includes(fn)) {
        effects.push({
          function: fn,
          policy: body.program.arguments.expectedPolicyRevision,
        });
        if (body.program.arguments.expectedPolicyRevision !== policy)
          return new Response(
            JSON.stringify({ code: "APPLICATION_SCHEDULE_STALE_CONTEXT" }),
            { status: 400 },
          );
        policy++;
        defined = true;
        current = {
          ...current,
          status: fn === "schedule.activate" ? "Active" : "Saved",
          effectiveStatus: fn === "schedule.activate" ? "Active" : "Saved",
        };
        return new Response(
          JSON.stringify({
            result: {
              operationId: body.idempotencyKey,
              scheduleId: current.scheduleId,
              status: current.status,
              policyRevision: policy,
            },
          }),
        );
      }
      if (fn === "application.rule.read")
        return new Response(
          JSON.stringify({
            result: {
              defined: true,
              ruleId: "margin.calculate",
              stateToken: "c".repeat(64),
              programDigest: "d".repeat(64),
              status: "Active",
              program: { arguments: { parameters: [] } },
            },
          }),
        );
      if (fn === "execution.delegation.read")
        return new Response(
          JSON.stringify({ result: { defined: true, delegation: authority } }),
        );
      return new Response(
        JSON.stringify({
          result:
            fn === "schedule.list"
              ? {
                  schedules: defined ? [current] : [],
                  nextAfterScheduleId: null,
                }
              : { defined: true, schedule: current },
        }),
      );
    }),
  );
  return {
    effects,
    admissions,
    catalog: () => ({
      ...catalog,
      revisions: { ...catalog.revisions, policy },
    }),
  };
}

it.each(["Open", "New schedule"])(
  "returns to the schedule library during the confirmed-save refresh (%s)",
  async (origin) => {
    const server = scheduleRevisionServer(origin === "Open");
    let release: ((value: typeof catalog) => void) | undefined;
    const refreshed = vi.fn(
      () =>
        new Promise<typeof catalog>((resolve) => {
          release = resolve;
        }),
    );
    render(
      <BuildSchedules
        app={app}
        catalog={catalog}
        onRefreshCatalog={refreshed}
        headingActions={<button>Another action</button>}
      />,
    );
    const trigger = await screen.findByRole("button", { name: origin });
    await waitFor(() => expect(trigger).toBeEnabled());
    trigger.focus();
    fireEvent.click(trigger);
    const all = await screen.findByRole("button", { name: "All schedules" });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    if (origin === "New schedule") {
      for (const [label, value] of [
        ["Schedule name", "draft"],
        ["Rule name", "margin.calculate"],
        ["First run (UTC)", "2026-12-01T09:00"],
        ["Authority name", "schedule.authority"],
      ])
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.click(
        screen.getByRole("button", { name: "Use latest rule version" }),
      );
      const bind = screen.getByRole("button", {
        name: "Use latest authority version",
      });
      await waitFor(() => expect(bind).toBeEnabled());
      fireEvent.click(bind);
    }
    const save = await screen.findByRole("button", { name: "Save" });
    await waitFor(() => expect(save).toBeEnabled());
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    try {
      expect(screen.getByText("Schedule Saved recorded.")).toBeVisible();
      expect(trigger).toBeDisabled();
      expect(
        screen.getByRole("heading", { name: "Rule schedules" }),
      ).toHaveFocus();
      const continuation = screen.getByRole("button", {
        name: "Another action",
      });
      continuation.focus();
      await act(async () => release?.(server.catalog()));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: origin })).toBeEnabled(),
      );
      expect(continuation).toHaveFocus();
      expect(server.effects).toEqual([
        { function: "schedule.save", policy: 9 },
      ]);
      expect(server.admissions).toEqual(["schedule.save"]);
    } finally {
      await act(async () => release?.(server.catalog()));
    }
  },
);

it.each(["unchanged", "moved", "other application"])(
  "keeps schedule return pending while the application is inert (moved=%s)",
  async (destination) => {
    const moved = destination === "moved";
    const server = scheduleRevisionServer();
    let release: ((value: typeof catalog) => void) | undefined;
    const refreshed = vi.fn();
    function Fixture({ selectedApp = app }: { selectedApp?: typeof app }) {
      const [current, setCurrent] = useState(catalog);
      const [covered, setCovered] = useState(false);
      return (
        <>
          <button>Different workflow</button>
          <div inert={covered || undefined}>
            <BuildSchedules
              app={selectedApp}
              catalog={current}
              onRefreshCatalog={async () => {
                refreshed();
                setCovered(true);
                const next = await new Promise<typeof catalog>((resolve) => {
                  release = resolve;
                });
                setCurrent(next);
                setCovered(false);
                return next;
              }}
            />
          </div>
        </>
      );
    }
    const view = render(<Fixture />);
    const trigger = await screen.findByRole("button", { name: "Open" });
    await waitFor(() => expect(trigger).toBeEnabled());
    const heading = screen.getByRole("heading", { name: "Rule schedules" });
    const focus = vi.spyOn(heading, "focus");
    trigger.focus();
    fireEvent.click(trigger);
    const save = await screen.findByRole("button", { name: "Save" });
    await waitFor(() => expect(save).toBeEnabled());
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(refreshed).toHaveBeenCalledOnce());
    // jsdom does not implement native focus loss under an inert ancestor.
    (document.activeElement as HTMLElement).blur();
    try {
      expect(heading.closest("[inert]")).not.toBeNull();
      expect(focus).not.toHaveBeenCalled();
      const other = screen.getByRole("button", { name: "Different workflow" });
      if (moved) other.focus();
      if (destination === "other application")
        view.rerender(
          <Fixture selectedApp={{ ...app, applicationId: "peer" }} />,
        );
      await act(async () => release?.(server.catalog()));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Open" })).toBeEnabled(),
      );
      if (destination === "other application")
        expect(document.body).toHaveFocus();
      else expect(moved ? other : heading).toHaveFocus();
      expect(focus).toHaveBeenCalledTimes(destination === "unchanged" ? 1 : 0);
      expect(server.effects).toEqual([
        { function: "schedule.save", policy: 9 },
      ]);
      expect(server.admissions).toEqual(["schedule.save"]);
    } finally {
      await act(async () => release?.(server.catalog()));
      focus.mockRestore();
    }
  },
);

it("refreshes shared revision pins after saving before activating the saved schedule", async () => {
  const server = scheduleRevisionServer();
  const refreshed = vi.fn();
  function Fixture() {
    const [current, setCurrent] = useState(catalog);
    return (
      <BuildSchedules
        app={app}
        catalog={current}
        onRefreshCatalog={async () => {
          refreshed();
          const next = server.catalog();
          setCurrent(next);
          return next;
        }}
      />
    );
  }
  render(<Fixture />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Schedule Saved recorded.")).toBeVisible();
  const open = await screen.findByRole("button", { name: "Open" });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  fireEvent.click(await screen.findByRole("button", { name: "Activate" }));
  expect(await screen.findByText("Schedule Active recorded.")).toBeVisible();
  expect(server.effects).toEqual([
    { function: "schedule.save", policy: 9 },
    { function: "schedule.activate", policy: 10 },
  ]);
  expect(server.admissions).toEqual(["schedule.save", "schedule.activate"]);
});

it("keeps a confirmed save and retries only the failed catalogue read", async () => {
  const server = scheduleRevisionServer();
  const refreshed = vi
    .fn()
    .mockRejectedValueOnce(new Error("Read unavailable"))
    .mockImplementation(async () => server.catalog());
  render(
    <BuildSchedules app={app} catalog={catalog} onRefreshCatalog={refreshed} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  const retry = await screen.findByRole("button", {
    name: "Retry application refresh",
  });
  expect(screen.getByText("Schedule Saved recorded.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Open" })).toBeDisabled();
  expect(
    screen.queryByRole("button", {
      name: "Reconcile original schedule action",
    }),
  ).not.toBeInTheDocument();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open" })).toBeEnabled(),
  );
  expect(refreshed).toHaveBeenCalledTimes(2);
  expect(server.effects).toEqual([{ function: "schedule.save", policy: 9 }]);
  expect(server.admissions).toEqual(["schedule.save"]);
});

it("discards a late confirmed-change catalogue refresh after leaving the application", async () => {
  const server = scheduleRevisionServer();
  let release: ((value: typeof catalog) => void) | undefined;
  let signal: AbortSignal | undefined;
  const refreshed = vi.fn((given?: AbortSignal) => {
    signal = given;
    return new Promise<typeof catalog>((resolve) => {
      release = resolve;
    });
  });
  const view = render(
    <BuildSchedules app={app} catalog={catalog} onRefreshCatalog={refreshed} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
  view.rerender(
    <BuildSchedules
      app={{ ...app, applicationId: "peer" }}
      catalog={catalog}
      onRefreshCatalog={refreshed}
    />,
  );
  expect(signal?.aborted).toBe(true);
  await act(async () => release?.(server.catalog()));
  expect(
    screen.queryByText("Schedule Saved recorded."),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Updating application context…"),
  ).not.toBeInTheDocument();
  expect(server.effects).toHaveLength(1);
});

it.each([true, false])(
  "shows accurate empty member-input guidance (required=%s)",
  async (required) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            result:
              program.function === "application.rule.read"
                ? savedRuleResponse({
                    program: {
                      arguments: {
                        parameters: [
                          {
                            name: "Scenario",
                            type: "Member",
                            dimensionId: "Scenario",
                            required,
                          },
                        ],
                      },
                    },
                  })
                : program.function === "schedule.list"
                  ? { schedules: [savedSchedule], nextAfterScheduleId: null }
                  : { defined: true, schedule: savedSchedule },
          }),
        );
      }),
    );
    render(<BuildSchedules app={app} catalog={catalog} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open" }));
    await screen.findByText(
      required
        ? "Choose members for the required rule inputs."
        : "No member overrides selected. These rule inputs are optional.",
    );
    expect(
      screen.queryByText("No separate point-of-view members are required."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/choose the whole application/),
    ).not.toBeInTheDocument();
  },
);
it("retains removable saved member inputs when the current rule no longer declares them", async () => {
  const saved = {
    ...savedSchedule,
    definition: {
      ...savedSchedule.definition,
      pov: [
        { dimensionId: "Scenario", memberId: "Plan", parameter: "Scenario" },
      ],
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          result:
            program.function === "application.rule.read"
              ? savedRuleResponse({
                  program: { arguments: { parameters: [] } },
                })
              : program.function === "schedule.list"
                ? { schedules: [saved], nextAfterScheduleId: null }
                : { defined: true, schedule: saved },
        }),
      );
    }),
  );
  render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  await screen.findByText("No parameters are required.");
  const remove = screen.getByRole("button", {
    name: "Remove selected dimension from scope",
  });
  expect(remove).toBeEnabled();
  fireEvent.click(remove);
  expect(
    screen.queryByRole("group", { name: "Point of view" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/Unsaved changes/)).toBeVisible();
});
it("opens the runs view of a freshly read inactive schedule on task return", async () => {
  const saved = { ...savedSchedule, status: "Saved", effectiveStatus: "Saved" };
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      calls.push(program.function);
      return new Response(
        JSON.stringify({
          result:
            program.function === "application.rule.read"
              ? savedRuleResponse()
              : program.function === "schedule.list"
                ? { schedules: [saved], nextAfterScheduleId: null }
                : {
                    defined: true,
                    schedule: saved,
                    ...(program.arguments.occurrences
                      ? {
                          occurrences: {
                            scheduleStateToken: saved.stateToken,
                            items: [],
                            hasMore: false,
                            nextAfterSequence: null,
                          },
                        }
                      : {}),
                  },
        }),
      );
    }),
  );
  render(
    <BuildSchedules
      app={app}
      catalog={catalog}
      target={{
        scheduleId: saved.scheduleId,
        stateToken: saved.stateToken,
        digest: saved.definitionDigest,
        view: "runs",
      }}
    />,
  );
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: "Scheduled runs" })).toHaveAttribute(
      "aria-selected",
      "true",
    ),
  );
  await screen.findByText(
    "No visible occurrence was returned for this schedule.",
  );
  expect(
    calls.every((name) => name.endsWith(".read") || name === "schedule.list"),
  ).toBe(true);
});

it("leaves a referenced schedule in the library after current context refresh", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      calls.push(program.function);
      return new Response(
        JSON.stringify({
          result:
            program.function === "application.rule.read"
              ? savedRuleResponse()
              : program.function === "schedule.list"
                ? { schedules: [savedSchedule], nextAfterScheduleId: null }
                : {
                    defined: true,
                    schedule: savedSchedule,
                    occurrences: {
                      scheduleStateToken: savedSchedule.stateToken,
                      items: [],
                      hasMore: false,
                      nextAfterSequence: null,
                    },
                  },
        }),
      );
    }),
  );
  function Workspace({ current = catalog }) {
    const [referenced, setReferenced] = useState(true);
    return (
      <BuildSchedules
        app={app}
        catalog={current}
        target={
          referenced
            ? {
                scheduleId: savedSchedule.scheduleId,
                stateToken: savedSchedule.stateToken,
                digest: savedSchedule.definitionDigest,
                view: "runs",
              }
            : undefined
        }
        onReturnToLibrary={() => setReferenced(false)}
      />
    );
  }
  const view = render(<Workspace />);
  const all = await screen.findByRole("button", { name: "All schedules" });
  await waitFor(() => expect(all).toBeEnabled());
  fireEvent.click(all);
  expect(await screen.findByRole("button", { name: "Open" })).toBeEnabled();
  const readsAfterLeaving = calls.filter((fn) => fn === "schedule.read").length;
  view.rerender(
    <Workspace
      current={{ ...catalog, revisions: { ...catalog.revisions, policy: 10 } }}
    />,
  );
  expect(await screen.findByRole("button", { name: "Open" })).toBeEnabled();
  expect(
    screen.queryByRole("heading", { name: savedSchedule.scheduleId }),
  ).not.toBeInTheDocument();
  expect(calls.filter((fn) => fn === "schedule.read")).toHaveLength(
    readsAfterLeaving,
  );
  expect(screen.getByRole("button", { name: "New schedule" })).toBeEnabled();
});

it.each([false, true])(
  "focuses a referenced schedule only while the initiating focus is unchanged (moved=%s)",
  async (moved) => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        if (program.function === "schedule.read")
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        return new Response(
          JSON.stringify({
            result:
              program.function === "schedule.list"
                ? { schedules: [savedSchedule], nextAfterScheduleId: null }
                : savedRuleResponse(),
          }),
        );
      }),
    );
    const origin = document.createElement("button");
    origin.textContent = "Origin";
    document.body.append(origin);
    origin.focus();
    const other = document.createElement("button");
    other.textContent = "Another action";
    document.body.append(other);
    try {
      render(
        <BuildSchedules
          app={app}
          catalog={catalog}
          target={{
            scheduleId: savedSchedule.scheduleId,
            stateToken: savedSchedule.stateToken,
            digest: savedSchedule.definitionDigest,
          }}
        />,
      );
      await waitFor(() => expect(finish).toBeDefined());
      if (moved) other.focus();
      await act(async () =>
        finish(
          new Response(
            JSON.stringify({
              result: {
                defined: true,
                schedule: {
                  ...savedSchedule,
                  status: "Active",
                  effectiveStatus: "Active",
                },
              },
            }),
          ),
        ),
      );
      const heading = await screen.findByRole("heading", {
        name: savedSchedule.scheduleId,
      });
      expect(moved ? other : heading).toHaveFocus();
    } finally {
      origin.remove();
      other.remove();
    }
  },
);

it.each([false, true, "authority"] as const)(
  "rereads the remembered occurrence page and handles an unavailable boundary (%s)",
  async (changed) => {
    const cursors: (number | undefined)[] = [];
    let returning = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        const query = program.arguments.occurrences;
        if (query) {
          cursors.push(query.afterSequence);
          if (returning && changed === true && query.afterSequence === 60)
            return Response.json(
              { code: "APPLICATION_SCHEDULE_OCCURRENCE_CURSOR_INVALID" },
              { status: 400 },
            );
          const sequence =
            query.afterSequence === undefined
              ? 90
              : query.afterSequence === 90
                ? 60
                : 30;
          return Response.json({
            result: {
              defined: true,
              schedule: savedSchedule,
              occurrences: {
                scheduleStateToken: savedSchedule.stateToken,
                items: [
                  {
                    ...occurrenceItem(sequence),
                    status: returning ? "Failed" : "Succeeded",
                  },
                ],
                hasMore: sequence !== 30,
                nextAfterSequence: sequence === 30 ? null : sequence,
              },
            },
          });
        }
        return Response.json({
          result:
            program.function === "schedule.list"
              ? { schedules: [savedSchedule], nextAfterScheduleId: null }
              : { defined: true, schedule: savedSchedule },
        });
      }),
    );
    function Journey() {
      const [shown, setShown] = useState(true);
      return (
        <ViewMemoryProvider identity="schedule-reader">
          {shown ? (
            <BuildSchedules
              app={app}
              catalog={
                returning && changed === "authority"
                  ? {
                      ...catalog,
                      revisions: { ...catalog.revisions, security: 11 },
                    }
                  : catalog
              }
              target={{
                scheduleId: savedSchedule.scheduleId,
                stateToken: savedSchedule.stateToken,
                digest: savedSchedule.definitionDigest,
                view: "runs",
              }}
              onRequestTransition={() => {
                returning = true;
                setShown(false);
              }}
            />
          ) : (
            <button onClick={() => setShown(true)}>Return from task</button>
          )}
        </ViewMemoryProvider>
      );
    }
    render(<Journey />);
    await screen.findByText(/1 visible occurrences loaded/);
    fireEvent.click(screen.getByRole("button", { name: "Show older runs" }));
    await screen.findByText(/2 visible occurrences loaded/);
    fireEvent.click(screen.getByRole("button", { name: "Show older runs" }));
    await screen.findByText(/3 visible occurrences loaded/);
    fireEvent.click(screen.getAllByRole("link", { name: "Inspect task" })[2]);
    fireEvent.click(screen.getByRole("button", { name: "Return from task" }));
    await screen.findByText("Failed");
    const link = screen.getByRole("link", { name: "Inspect task" });
    expect(link.getAttribute("href")).toContain(
      changed ? "task-90" : "task-30",
    );
    expect(screen.queryByText("Succeeded")).toBeNull();
    if (!changed) {
      expect(link).toHaveFocus();
      expect(
        screen.getByText("Returned to your previous run position."),
      ).toBeVisible();
      expect(cursors).toEqual([undefined, 90, 60, 60]);
      fireEvent.click(screen.getByRole("button", { name: "Show latest runs" }));
      await waitFor(() =>
        expect(
          screen
            .getByRole("link", { name: "Inspect task" })
            .getAttribute("href"),
        ).toContain("task-90"),
      );
    } else if (changed === true) {
      expect(
        screen.getByText(/Your previous run position is unavailable/),
      ).toBeVisible();
      expect(cursors).toEqual([undefined, 90, 60, 60, undefined]);
    } else expect(cursors).toEqual([undefined, 90, 60, undefined]);
  },
);

async function scheduleObservationFixture(
  reply: (
    cursor: number | undefined,
    read: number,
    signal: AbortSignal,
  ) => Response | Promise<Response>,
) {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const reads: Array<{ cursor: number | undefined; signal: AbortSignal }> = [];
  const active = {
    ...savedSchedule,
    status: "Active",
    effectiveStatus: "Active",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(String(init?.body));
      const query = program.arguments.occurrences;
      if (query) {
        expect(query.expectedStateToken).toBe(savedSchedule.stateToken);
        reads.push({ cursor: query.afterSequence, signal: init.signal });
        return reply(query.afterSequence, reads.length, init.signal);
      }
      return Response.json({
        result:
          program.function === "schedule.list"
            ? { schedules: [active], nextAfterScheduleId: null }
            : program.function === "application.rule.read"
              ? savedRuleResponse()
              : { defined: true, schedule: active },
      });
    }),
  );
  const view = render(<BuildSchedules app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Scheduled runs" }));
  await screen.findByText(/visible occurrences loaded/);
  return {
    ...view,
    reads,
    start: () => {
      vi.useFakeTimers();
      hidden.mockReturnValue(false);
      fireEvent(document, new Event("visibilitychange"));
    },
  };
}
function occurrenceReply(items = [occurrenceItem(90)], more = false) {
  return Response.json({
    result: {
      defined: true,
      schedule: {
        ...savedSchedule,
        status: "Active",
        effectiveStatus: "Active",
      },
      occurrences: {
        scheduleStateToken: savedSchedule.stateToken,
        items,
        hasMore: more,
        nextAfterSequence: more ? items.at(-1)!.sequence : null,
      },
    },
  });
}
async function waitForScheduleRender(assertion: () => void) {
  await vi.waitFor(async () => {
    await act(async () => {});
    assertion();
  });
}

it("observes an empty active schedule and later outcomes without clearing rows or moving focus", async () => {
  const { reads, start } = await scheduleObservationFixture((_cursor, read) =>
    occurrenceReply(
      read === 1
        ? []
        : [
            {
              ...occurrenceItem(90),
              status: read === 2 ? "Running" : "Succeeded",
            },
          ],
    ),
  );
  const tab = screen.getByRole("tab", { name: "Scheduled runs" });
  tab.focus();
  start();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(reads).toHaveLength(2);
  await waitForScheduleRender(() =>
    expect(screen.getByRole("cell", { name: "Running" })).toBeVisible(),
  );
  const link = screen.getByRole("link", { name: "Inspect task" });
  link.focus();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  await waitForScheduleRender(() =>
    expect(screen.getByRole("cell", { name: "Succeeded" })).toBeVisible(),
  );
  expect(link).toBeInTheDocument();
  expect(link).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Reading scheduled runs…" }),
  ).toBeNull();
});

it.each([403, 503, "wrong-pin"] as const)(
  "withdraws occurrence rows and stops on an automatic read failure (%s)",
  async (failure) => {
    const { reads, start } = await scheduleObservationFixture(
      (_cursor, read) => {
        if (read !== 2) return occurrenceReply();
        return failure === "wrong-pin"
          ? Response.json({
              result: {
                defined: true,
                schedule: { ...savedSchedule, stateToken: "f".repeat(64) },
              },
            })
          : Response.json(
              { code: failure === 403 ? "FORBIDDEN" : "UNAVAILABLE" },
              { status: failure },
            );
      },
    );
    start();
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(reads).toHaveLength(2);
    await waitForScheduleRender(() =>
      expect(screen.getByRole("alert")).toBeVisible(),
    );
    expect(screen.queryByRole("link", { name: "Inspect task" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(45000));
    expect(reads).toHaveLength(2);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry scheduled runs" }),
    );
    await waitForScheduleRender(() =>
      expect(screen.getByRole("cell", { name: "Succeeded" })).toBeVisible(),
    );
    expect(reads).toHaveLength(3);
  },
);

it("keeps older history still and resumes latest-run observation only when requested", async () => {
  const { reads, start } = await scheduleObservationFixture((cursor) =>
    occurrenceReply(
      [occurrenceItem(cursor === undefined ? 90 : 60)],
      cursor === undefined,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Show older runs" }));
  await screen.findByText("2 visible occurrences loaded.");
  const older = screen.getAllByRole("link", { name: "Inspect task" })[1];
  older.focus();
  start();
  await act(() => vi.advanceTimersByTimeAsync(45000));
  expect(reads.map((r) => r.cursor)).toEqual([undefined, 90]);
  expect(older).toHaveFocus();
  expect(screen.getByText(/Older runs stay in place/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show latest runs" }));
  await waitForScheduleRender(() =>
    expect(screen.getByText(/1 visible occurrences loaded/)).toBeVisible(),
  );
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(reads.map((r) => r.cursor)).toEqual([
    undefined,
    90,
    undefined,
    undefined,
  ]);
});

it("aborts an in-flight occurrence observation before manual refresh and ignores its late result", async () => {
  let finish!: (response: Response) => void;
  const { reads, start } = await scheduleObservationFixture((_cursor, read) =>
    read === 2
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : occurrenceReply(),
  );
  start();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(reads).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh scheduled runs" }),
  );
  expect(reads[1].signal.aborted).toBe(true);
  await waitForScheduleRender(() => expect(reads).toHaveLength(3));
  await act(async () => {
    finish(occurrenceReply([{ ...occurrenceItem(90), status: "Running" }]));
  });
  await waitForScheduleRender(() =>
    expect(screen.getByRole("cell", { name: "Succeeded" })).toBeVisible(),
  );
  expect(screen.queryByRole("cell", { name: "Running" })).toBeNull();
});

it("withdraws and aborts an observed page when current read authority changes", async () => {
  let finish!: (response: Response) => void;
  const { reads, start, rerender } = await scheduleObservationFixture(
    (_cursor, read) =>
      read === 2
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : occurrenceReply(),
  );
  start();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(reads).toHaveLength(2);
  rerender(
    <BuildSchedules app={app} catalog={{ ...catalog, functions: {} }} />,
  );
  expect(reads[1].signal.aborted).toBe(true);
  await act(async () => {
    finish(occurrenceReply());
  });
  expect(screen.queryByRole("link", { name: "Inspect task" })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(45000));
  expect(reads).toHaveLength(2);
});

it("keeps watching an active schedule beyond the former finite read budget", async () => {
  let dispatched = false;
  const { reads, start } = await scheduleObservationFixture(() =>
    occurrenceReply(dispatched ? [occurrenceItem(90)] : []),
  );
  const tab = screen.getByRole("tab", { name: "Scheduled runs" });
  tab.focus();
  start();
  for (let i = 0; i < 75; i++) {
    await act(() => vi.advanceTimersByTimeAsync(15000));
    await act(async () => {});
  }
  dispatched = true;
  const beforeDispatch = reads.length;
  await act(() => vi.advanceTimersByTimeAsync(15000));
  await waitForScheduleRender(() =>
    expect(reads.length).toBeGreaterThan(beforeDispatch),
  );
  expect(screen.queryByRole("button", { name: "Resume updates" })).toBeNull();
  await waitForScheduleRender(() =>
    expect(screen.getByRole("cell", { name: "Succeeded" })).toBeVisible(),
  );
  expect(tab).toHaveFocus();
});
