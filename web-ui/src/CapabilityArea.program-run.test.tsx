import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CapabilityArea } from "./CapabilityArea";
import { installOperationAdmissionFixture } from "./test-setup";
import type { ApplicationCatalog } from "./types";

vi.mock("./PythonRuleEditor", () => ({
  PythonRuleEditor: ({
    value,
    ariaLabel,
  }: {
    value: string;
    ariaLabel: string;
  }) => <textarea aria-label={ariaLabel} value={value} readOnly />,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Forecast",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    issuer: "fixture",
    subjectId: "planner",
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "python.program.list",
      "python.program.read",
      "python.program.test",
      "python.program.build",
      "python.program.run",
      "execution.delegation.list",
      "execution.delegation.read",
    ].map((name) => [name, {}]),
  ),
  revisions: {
    metadata: 1,
    policy: 1,
    data: 0,
    security: 1,
    commit: 0,
    schemaEpoch: 414,
  },
};
const source = {
  programId: "forecast",
  defined: true,
  stateToken: "b".repeat(64),
  sourceToken: "c".repeat(64),
  status: "Active",
  sourceDigest: "a".repeat(64),
  sourceText: "def build(context, parameters):\n    return Program()",
  entryPoint: "build",
  environmentId: "approved",
  environmentStateToken: "d".repeat(64),
  declaredOutput: null,
  parameterSchema: {
    type: "object",
    properties: { amount: { type: "string" } },
  },
};
const authority = {
  delegation_id: "forecast-runner",
  state_token: "e".repeat(64),
  status: "Active",
  schedule_id: null,
  issuer: "fixture",
  subject_id: "planner",
  operation_scope: ["python.program.build", "python.program.run"],
  valid_from: "2020-01-01T00:00:00Z",
  valid_until: "2099-01-01T00:00:00Z",
};

it("selects and reads an eligible authority in the program, then runs the shared inputs under that exact token", async () => {
  const calls: { path: string; body: any }[] = [];
  let finishRead!: (response: Response) => void;
  const exactRead = new Promise<Response>((resolve) => {
    finishRead = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ path, body });
      const fn = body.program?.function;
      if (fn === "execution.delegation.read") return exactRead;
      const result =
        fn === "python.program.list"
          ? {
              programs: [{ ...source, defined: undefined }],
              nextAfterProgramId: null,
            }
          : fn === "python.program.read"
            ? source
            : fn === "execution.delegation.list"
              ? {
                  delegations: [
                    authority,
                    {
                      ...authority,
                      delegation_id: "other-user",
                      subject_id: "someone-else",
                    },
                    {
                      ...authority,
                      delegation_id: "other-issuer",
                      issuer: "another",
                    },
                    {
                      ...authority,
                      delegation_id: "scheduled",
                      schedule_id: "nightly",
                    },
                    {
                      ...authority,
                      delegation_id: "revoked",
                      status: "Revoked",
                    },
                    {
                      ...authority,
                      delegation_id: "expired",
                      valid_until: "2020-01-02T00:00:00Z",
                    },
                    {
                      ...authority,
                      delegation_id: "future",
                      valid_from: "2098-01-01T00:00:00Z",
                    },
                    {
                      ...authority,
                      delegation_id: "build-only",
                      operation_scope: ["python.program.build"],
                    },
                  ],
                  nextAfterDelegationId: null,
                }
              : path === "/api/python-build"
                ? {
                    buildId: "1".repeat(32),
                    purpose: "Plan",
                    status: "failed",
                    errorCode: "FIXTURE_PLAN_FAILURE",
                  }
                : null;
      if (!result) throw new Error(`Unexpected ${path}: ${fn}`);
      return Response.json({ result });
    }),
  );
  installOperationAdmissionFixture("8");
  render(
    <CapabilityArea
      area="rules"
      section="python"
      index={0}
      app={app}
      catalog={catalog}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "View code for Forecast" }),
  );
  const picker = await screen.findByRole("combobox", {
    name: "Execution authority for this run",
  });
  expect(
    within(picker)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["Choose an execution authority", "forecast-runner"]);
  const run = screen.getByRole("button", { name: "Run current saved source" });
  expect(run).toBeDisabled();
  expect(picker).toHaveValue("");
  fireEvent.change(picker, { target: { value: "forecast-runner" } });
  await waitFor(() =>
    expect(
      calls.some(
        ({ body }) => body.program?.function === "execution.delegation.read",
      ),
    ).toBe(true),
  );
  expect(run).toBeDisabled();
  expect(calls.some(({ path }) => path === "/api/python-build")).toBe(false);
  finishRead(
    Response.json({
      result: {
        defined: true,
        delegation: { ...authority, state_token: "f".repeat(64) },
      },
    }),
  );
  await waitFor(() => expect(run).toBeEnabled());
  fireEvent.change(
    within(screen.getByRole("group", { name: "Program parameters" })).getByRole(
      "textbox",
      { name: "amount" },
    ),
    { target: { value: "314.15926535" } },
  );
  fireEvent.click(run);
  await screen.findByText("FIXTURE_PLAN_FAILURE");
  expect(
    screen.getByText("FIXTURE_PLAN_FAILURE").closest("details"),
  ).not.toHaveAttribute("open");
  expect(
    screen.queryByRole("button", { name: "Activate source" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Deactivate source" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("Saved source actions")).not.toBeInTheDocument();
  expect(
    calls.find(({ path }) => path === "/api/python-build")?.body,
  ).toMatchObject({
    program: {
      function: "python.program.build",
      arguments: {
        parameters: { amount: "314.15926535" },
        delegationId: "forecast-runner",
        delegationStateToken: "f".repeat(64),
        scheduleId: null,
        scheduleStateToken: null,
        programSourceToken: source.sourceToken,
      },
    },
  });
  expect(calls.some(({ path }) => path === "/api/python-run")).toBe(false);
});

it.each(["Revoked", "different principal", "schedule bound"])(
  "keeps Run disabled when the exact authority read is %s",
  async (change) => {
    const current = {
      ...authority,
      ...(change === "Revoked"
        ? { status: "Revoked" }
        : change === "different principal"
          ? { subject_id: "someone-else" }
          : { schedule_id: "nightly" }),
    };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path, init) => {
        const fn = JSON.parse(String(init?.body)).program.function;
        calls.push(fn);
        const result =
          fn === "python.program.list"
            ? {
                programs: [{ ...source, defined: undefined }],
                nextAfterProgramId: null,
              }
            : fn === "python.program.read"
              ? source
              : fn === "execution.delegation.list"
                ? { delegations: [authority], nextAfterDelegationId: null }
                : fn === "execution.delegation.read"
                  ? { defined: true, delegation: current }
                  : null;
        if (!result) throw new Error(`Unexpected ${fn}`);
        return Response.json({ result });
      }),
    );
    render(
      <CapabilityArea
        area="rules"
        section="python"
        index={0}
        app={app}
        catalog={catalog}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "View code for Forecast" }),
    );
    fireEvent.change(
      await screen.findByRole("combobox", {
        name: "Execution authority for this run",
      }),
      { target: { value: "forecast-runner" } },
    );
    await waitFor(() => expect(calls).toContain("execution.delegation.read"));
    await waitFor(() =>
      expect(
        screen.queryByText("Checking selected authority…"),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("button", { name: "Run current saved source" }),
    ).toBeDisabled();
    expect(calls).not.toContain("python.program.build");
  },
);
