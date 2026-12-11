import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PythonProgramTest } from "./PythonProgramTest";
import { installOperationAdmissionFixture } from "./test-setup";
import { canPreserveUnsavedWork, unsavedWorkSnapshot } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Forecast",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Reader", workspaceAdministrator: false },
  functions: {
    "python.program.read": {},
    "python.program.build": {},
    "python.program.run": {},
  },
  enabledCapabilities: [],
  revisions: {
    metadata: 1,
    policy: 1,
    security: 1,
    data: 0,
    commit: 0,
    schemaEpoch: 414,
  },
};
const program = {
  programId: "forecast",
  status: "Active",
  sourceToken: "c".repeat(64),
  sourceDigest: "a".repeat(64),
  sourceText: "def build(context, parameters):\n    return Program()",
  parameterSchema: {
    type: "object",
    properties: { amount: { type: "string" } },
  },
};
const failed = {
  buildId: "1".repeat(32),
  purpose: "ImpactTest" as const,
  status: "failed",
  current: true,
};
function Inputs({
  test = false,
  latestImpactTest,
}: {
  test?: boolean;
  latestImpactTest?: typeof failed;
}) {
  const [parameters, setParameters] = useState("{}");
  return (
    <PythonProgramTest
      app={app}
      catalog={
        test
          ? {
              ...catalog,
              functions: { ...catalog.functions, "python.program.test": {} },
            }
          : catalog
      }
      program={{ ...program, latestImpactTest }}
      parameters={parameters}
      onParametersChange={setParameters}
      inputsUsedForRun
    />
  );
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("edits and retains exact Run inputs without offering or sending a private test", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const first = render(<Inputs />);
  const input = await screen.findByRole("textbox", { name: "amount" });
  fireEvent.change(input, { target: { value: "9007199254740993.12345678" } });
  expect(
    screen.queryByRole("button", { name: "Test source" }),
  ).not.toBeInTheDocument();
  await waitFor(() => expect(canPreserveUnsavedWork()).toBe(true));
  first.unmount();
  render(<Inputs />);
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "amount" })).toHaveValue(
      "9007199254740993.12345678",
    ),
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
});

it("retains general-program inputs after a failed private test and a same-source remount", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.action).not.toBe("artifact");
      return Response.json({
        result: {
          ...failed,
          status: body.action === "request" ? "accepted" : "failed",
        },
      });
    }),
  );
  installOperationAdmissionFixture("4");
  const first = render(<Inputs test />);
  fireEvent.change(screen.getByRole("textbox", { name: "amount" }), {
    target: { value: "reject" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByText("Test: failed");
  first.unmount();
  render(<Inputs test latestImpactTest={failed} />);
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "amount" })).toHaveValue(
      "reject",
    ),
  );
});

it("keeps Run inputs editable when Test permission disappears and ignores the abandoned artifact", async () => {
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const fetch = vi.fn((_path, init) => {
    signal = init?.signal;
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  vi.stubGlobal("fetch", fetch);
  const sealed = { ...failed, status: "sealed" };
  const view = render(<Inputs test latestImpactTest={sealed} />);
  await screen.findByText("Loading test results…");
  view.rerender(<Inputs latestImpactTest={sealed} />);
  const input = screen.getByRole("textbox", { name: "amount" });
  expect(input).toBeEnabled();
  fireEvent.change(input, { target: { value: "314.15926535" } });
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    finish(
      Response.json({
        result: { chunkBase64: btoa("late artifact"), nextCursor: null },
      }),
    ),
  );
  expect(input).toHaveValue("314.15926535");
  expect(
    screen.queryByRole("button", { name: "Test source" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Python test impact" }),
  ).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
});
