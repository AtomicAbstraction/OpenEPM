import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduleReturnBar } from "./ScheduleReturnBar";
const scope = { workspaceId: "w", applicationId: "a" };
const catalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: { "schedule.read": {} },
  revisions: { metadata: 1, policy: 1, security: 1, data: 1, commit: 1 },
};
const current = {
  defined: true,
  schedule: {
    scheduleId: "forecast",
    stateToken: "e".repeat(64),
    definitionDigest: "f".repeat(64),
    definition: {
      format: "openepm-application-schedule-v1",
      scheduleId: "forecast",
    },
    status: "Saved",
    targetStatus: "Current",
    effectiveStatus: "Saved",
    reasonCode: null,
    updatedAt: "2026-12-02T09:00:00Z",
  },
};
afterEach(() => vi.unstubAllGlobals());
it("returns using a fresh current definition even when the schedule is now inactive", async () => {
  const returned = vi.fn();
  const fetch = vi.fn(
    async (_url: unknown, _init?: RequestInit) =>
      new Response(JSON.stringify({ result: current })),
  );
  vi.stubGlobal("fetch", fetch);
  const application = { ...scope, name: "Forecast", status: "Active" };
  render(
    <ScheduleReturnBar
      scope={application}
      catalog={catalog}
      scheduleId="forecast"
      taskId="run-1"
      onReturn={returned}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Return to scheduled runs" }),
  );
  await waitFor(() => expect(returned).toHaveBeenCalledOnce());
  expect(returned.mock.calls[0][0].scope).toEqual(scope);
  expect(returned.mock.calls[0][0]).toMatchObject({
    scope,
    origin: { kind: "task", taskId: "run-1" },
    target: { artifactKind: "ApplicationSchedule", artifactId: "forecast" },
    observed: {
      stateToken: current.schedule.stateToken,
      definitionDigest: current.schedule.definitionDigest,
    },
    pendingOperation: null,
    returnTo: null,
  });
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).program).toEqual({
    languageVersion: 2,
    function: "schedule.read",
    arguments: { scheduleId: "forecast" },
  });
});
it("retries only the read after a failure and refuses a different schedule response", async () => {
  const returned = vi.fn();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "READ_UNAVAILABLE" }), {
        status: 503,
      }),
    )
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            ...current,
            schedule: { ...current.schedule, scheduleId: "different" },
          },
        }),
      ),
    )
    .mockResolvedValue(new Response(JSON.stringify({ result: current })));
  vi.stubGlobal("fetch", fetch);
  render(
    <ScheduleReturnBar
      scope={scope}
      catalog={catalog}
      scheduleId="forecast"
      taskId="run-1"
      onReturn={returned}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Return to scheduled runs" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry return to scheduled runs",
    }),
  );
  await screen.findByText(/INVALID_APPLICATION_SCHEDULE_RESPONSE/);
  expect(returned).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "Retry return to scheduled runs" }),
  );
  await waitFor(() => expect(returned).toHaveBeenCalledOnce());
  expect(
    fetch.mock.calls.every(
      ([url, init]) =>
        url === "/api/application-schedule" &&
        JSON.parse(init.body).program.function === "schedule.read",
    ),
  ).toBe(true);
});
it("does not navigate after its route or authority owner unmounts", async () => {
  let resolve!: (value: Response) => void;
  let signal: AbortSignal | undefined;
  const returned = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, init) => {
      signal = init.signal;
      return new Promise<Response>((done) => {
        resolve = done;
      });
    }),
  );
  const { unmount } = render(
    <ScheduleReturnBar
      scope={scope}
      catalog={catalog}
      scheduleId="forecast"
      taskId="run-1"
      onReturn={returned}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Return to scheduled runs" }),
  );
  await waitFor(() => expect(signal).toBeDefined());
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    resolve(new Response(JSON.stringify({ result: current }))),
  );
  expect(returned).not.toHaveBeenCalled();
});
it("retains the origin label without issuing a read when current access is absent", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(
    <ScheduleReturnBar
      scope={scope}
      catalog={{ ...catalog, functions: {} }}
      scheduleId="forecast"
      taskId="run-1"
      onReturn={vi.fn()}
    />,
  );
  expect(screen.getByText("Schedule access is unavailable.")).toBeVisible();
  expect(screen.getByRole("button")).toBeDisabled();
  expect(fetch).not.toHaveBeenCalled();
});
