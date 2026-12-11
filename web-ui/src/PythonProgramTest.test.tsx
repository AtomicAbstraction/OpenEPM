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
import { pythonSourceDigest } from "./python-editor-contract";
import { authoringContextKey } from "./python-authoring";
import {
  canPreserveUnsavedWork,
  discardUnsavedWork,
  setDraftIdentity,
  unsavedWorkSnapshot,
} from "./unsaved-work";
import {
  installOperationAdmissionFixture,
  operationAdmissionResponse,
} from "./test-setup";
import type { ComponentProps } from "react";
function TestFixture(
  props: Omit<
    ComponentProps<typeof PythonProgramTest>,
    "parameters" | "onParametersChange"
  >,
) {
  const [parameters, setParameters] = useState("{}");
  return (
    <PythonProgramTest
      {...props}
      parameters={parameters}
      onParametersChange={setParameters}
    />
  );
}
import type { ApplicationCatalog, ApplicationSummary } from "./types";

const app: ApplicationSummary = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Editor", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: { "python.program.test": {} },
  revisions: {
    metadata: 4,
    policy: 2,
    schemaEpoch: 1,
    data: 0,
    commit: 0,
    security: 0,
  },
};
const program = {
  programId: "forecast",
  sourceToken: "c".repeat(64),
  sourceDigest: "a".repeat(64),
  sourceText: "def build(context, parameters):\n    return Program()",
};
afterEach(() => vi.unstubAllGlobals());

it("preserves private source and rule inputs across workspace navigation without testing them", async () => {
  const fetch = vi.fn();
  const onSealedTest = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const props = {
    app,
    catalog,
    program,
    definitionKind: "ApplicationRule" as const,
    onSealedTest,
  };
  const first = render(<TestFixture {...props} />);
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: '{"amount":"9007199254740993.12345678"}' },
  });
  fireEvent.change(screen.getByLabelText("Python rule test parameters"), {
    target: { value: '{"factor":"1.05000001"}' },
  });
  await waitFor(() => {
    expect(unsavedWorkSnapshot()).toHaveLength(1);
    expect(canPreserveUnsavedWork()).toBe(true);
  });
  first.unmount();
  const restored = render(<TestFixture {...props} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Python test parameters")).toHaveValue(
      '{"amount":"9007199254740993.12345678"}',
    ),
  );
  expect(screen.getByLabelText("Python rule test parameters")).toHaveValue(
    '{"factor":"1.05000001"}',
  );
  expect(onSealedTest).toHaveBeenLastCalledWith(null);
  expect(fetch).not.toHaveBeenCalled();
  restored.unmount();
  discardUnsavedWork();
  render(<TestFixture {...props} />);
  await waitFor(() => expect(unsavedWorkSnapshot()).toHaveLength(0));
  expect(screen.getByLabelText("Python test parameters")).toHaveValue("{}");
  expect(screen.getByLabelText("Python rule test parameters")).toHaveValue(
    "{}",
  );
});

it.each(["identity", "application", "source", "policy"] as const)(
  "does not restore test inputs into a different %s",
  async (boundary) => {
    vi.stubGlobal("fetch", vi.fn());
    setDraftIdentity("author-one");
    const first = render(
      <TestFixture app={app} catalog={catalog} program={program} />,
    );
    fireEvent.change(screen.getByLabelText("Python test parameters"), {
      target: { value: '{"private":"draft"}' },
    });
    await waitFor(() => expect(unsavedWorkSnapshot()).toHaveLength(1));
    first.unmount();
    if (boundary === "identity") setDraftIdentity("author-two");
    render(
      <TestFixture
        app={
          boundary === "application" ? { ...app, applicationId: "other" } : app
        }
        catalog={
          boundary === "policy"
            ? { ...catalog, revisions: { ...catalog.revisions, policy: 3 } }
            : catalog
        }
        program={
          boundary === "source"
            ? { ...program, sourceToken: "d".repeat(64) }
            : program
        }
      />,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Python test parameters")).toHaveValue("{}"),
    );
  },
);

it("keeps test inputs usable during automatic result loading and discards the read when the author changes them", async () => {
  let finish: (value: Response) => void = () => undefined;
  let signal: AbortSignal | undefined;
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, init) => {
      requests.push(JSON.parse(init.body));
      signal = init.signal;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }),
  );
  render(
    <TestFixture
      app={app}
      catalog={catalog}
      program={{
        ...program,
        latestImpactTest: {
          buildId: "2".repeat(32),
          purpose: "ImpactTest",
          status: "sealed",
          current: true,
        },
      }}
    />,
  );
  await screen.findByText("Loading test results…");
  const input = screen.getByLabelText("Python test parameters");
  expect(input).toBeEnabled();
  input.focus();
  fireEvent.change(input, { target: { value: '{"ratio":"3"}' } });
  expect(signal?.aborted).toBe(true);
  finish(
    Response.json({
      result: { chunkBase64: btoa("late data"), nextCursor: null },
    }),
  );
  await waitFor(() =>
    expect(screen.queryByText("Loading test results…")).not.toBeInTheDocument(),
  );
  expect(input).toHaveFocus();
  expect(input).toHaveValue('{"ratio":"3"}');
  expect(
    screen.queryByRole("region", { name: "Python test impact" }),
  ).not.toBeInTheDocument();
  expect(requests).toEqual([
    {
      workspaceId: "ws",
      applicationId: "app",
      action: "artifact",
      buildId: "2".repeat(32),
      section: "Impact",
      cursor: null,
    },
  ]);
});

it("retains test inputs while a saved-source context refresh prevents a new request", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const props = {
    app,
    catalog,
    program,
    parameters: '{"region":"North"}',
    onParametersChange: vi.fn(),
  };
  const { rerender } = render(<PythonProgramTest {...props} suspended />);
  expect(screen.getByLabelText("Python test parameters")).toHaveValue(
    props.parameters,
  );
  expect(screen.getByLabelText("Python test parameters")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  expect(fetch).not.toHaveBeenCalled();
  rerender(<PythonProgramTest {...props} />);
  expect(screen.getByLabelText("Python test parameters")).toHaveValue(
    props.parameters,
  );
  expect(screen.getByRole("button", { name: "Test source" })).toBeEnabled();
});

it("uses pre-activation validated parameter declarations and sends separate typed source and rule bindings", async () => {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      return new Response(
        JSON.stringify({
          result: {
            buildId: "1".repeat(32),
            status: "failed",
            purpose: "ImpactTest",
          },
        }),
      );
    }),
  );
  installOperationAdmissionFixture("1");
  render(
    <TestFixture
      app={app}
      definitionContextKey={authoringContextKey(app, catalog)}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "application.rule.read": {},
        },
      }}
      program={{
        ...program,
        parameterSchema: {
          type: "object",
          properties: { label: { type: "string" }, note: { type: "string" } },
          required: ["label"],
        },
        validation: {
          buildId: "valid",
          status: "sealed",
          current: true,
          purpose: "Validation",
          definition: {
            kind: "ApplicationRule",
            definitionId: "double",
            parameters: [
              { name: "rate", type: "Ratio" },
              { name: "enabled", type: "Boolean" },
            ],
          },
        },
      }}
    />,
  );
  await screen.findByLabelText("rate");
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  expect(requests).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("label"), {
    target: { value: "Europe" },
  });
  fireEvent.change(screen.getByLabelText("note"), {
    target: { value: "Remove this draft" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Remove note parameter" }),
  );
  fireEvent.change(screen.getByLabelText("rate"), {
    target: { value: "1.123456789012" },
  });
  fireEvent.change(screen.getByLabelText("enabled"), {
    target: { value: "false" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({
    program: {
      arguments: {
        parameters: { label: "Europe" },
        definitionParameters: { rate: "1.123456789012", enabled: false },
        programId: program.programId,
        programSourceToken: program.sourceToken,
      },
    },
  });
  expect(
    (requests[0].program as { arguments: { parameters: unknown } }).arguments
      .parameters,
  ).toEqual({ label: "Europe" });
});

it("tests an exact current source without delegation and reads private impact with UTF-8 paging", async () => {
  const requests: Record<string, unknown>[] = [];
  let pages = 0;
  const content = new TextEncoder().encode(
    JSON.stringify({
      padding: " ".repeat(65520),
      format: "openepm-python-impact-v1",
      status: "complete",
      sourceDigest: program.sourceDigest,
      businessDataChanged: false,
      baseline: {},
      counts: { selected: 1, changed: 1, created: 1, cleared: 0 },
      rows: [
        {
          seriesKey: "one",
          members: { Account: "Narrative" },
          before: { present: false },
          after: { present: true, kind: "text", text: "€" },
          delta: null,
        },
      ],
    }),
  );
  const split = 65536;
  const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      if (body.action === "artifact") {
        pages += 1;
        return new Response(
          JSON.stringify({
            result: {
              buildId: "2".repeat(32),
              section: "Impact",
              encoding: "base64",
              sourceDigest: program.sourceDigest,
              sectionDigest: "b".repeat(64),
              planDigest: "c".repeat(64),
              totalBytes: content.length,
              offset: pages === 1 ? 0 : split,
              ...(pages === 1
                ? {
                    chunkBase64: base64(content.slice(0, split)),
                    nextCursor: "cursor-2",
                  }
                : {
                    chunkBase64: base64(content.slice(split)),
                    nextCursor: null,
                  }),
            },
          }),
        );
      }
      return new Response(
        JSON.stringify({
          result: {
            buildId: "2".repeat(32),
            status: body.action === "read" ? "sealed" : "accepted",
            purpose: "ImpactTest",
          },
        }),
      );
    }),
  );
  installOperationAdmissionFixture("2");
  render(<TestFixture app={app} catalog={catalog} program={program} />);
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: '{"ratio":"2"}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByText("Test: complete");
  expect(requests[0]).toMatchObject({
    workspaceId: "ws",
    applicationId: "app",
    action: "request",
    confirmed: true,
    program: {
      languageVersion: 2,
      function: "python.program.test",
      arguments: {
        programId: "forecast",
        programSourceToken: "c".repeat(64),
        parameters: { ratio: "2" },
        expectedMetadataRevision: 4,
        expectedPolicyRevision: 2,
        expectedSchemaEpoch: 1,
      },
    },
  });
  expect(
    (requests[0].program as { arguments: unknown }).arguments,
  ).not.toHaveProperty("delegationId");
  expect(
    screen.queryByRole("button", { name: "Read test impact" }),
  ).not.toBeInTheDocument();
  expect(await screen.findByText("€")).toBeVisible();
  expect(
    screen.queryByText("Technical impact artifact"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Python impact artifact" }),
  ).not.toBeInTheDocument();
  expect(requests.at(-1)).toMatchObject({
    action: "artifact",
    buildId: "2".repeat(32),
    section: "Impact",
    cursor: "cursor-2",
  });
  expect(screen.queryByRole("button", { name: /Run/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: "{}" },
  });
  expect(screen.queryByText("€")).not.toBeInTheDocument();
});

it("rejects another build purpose and invalid parameters before sending", async () => {
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          result: { buildId: "plan-1", status: "sealed", purpose: "Plan" },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  installOperationAdmissionFixture("3");
  render(<TestFixture app={app} catalog={catalog} program={program} />);
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: "[]" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: "{}" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByText("Test returned a different build purpose.");
  expect(
    screen.queryByRole("button", { name: "Read test impact" }),
  ).not.toBeInTheDocument();
});

it("withholds a late acknowledgement after context change and retains its original lookup", async () => {
  let finish: (value: Response) => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    ),
  );
  installOperationAdmissionFixture("4");
  const { rerender } = render(
    <TestFixture app={app} catalog={catalog} program={program} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByRole("region", { name: "Original Python impact test" });
  rerender(
    <TestFixture
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, policy: 3 } }}
      program={program}
    />,
  );
  finish(
    new Response(
      JSON.stringify({
        result: {
          buildId: "2".repeat(32),
          status: "sealed",
          purpose: "ImpactTest",
        },
      }),
    ),
  );
  expect(screen.getByRole("button", { name: "Test source" })).toBeDisabled();
  expect(screen.queryByText("Test: complete")).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Check original test" }),
  ).toBeEnabled();
});

it.each(
  ["failed", "cancelled", "sealed", "expired"].flatMap((status) =>
    [false, true].map((group) => [status, group] as const),
  ),
)(
  "starts a new deliberate test after %s instead of replaying the completed request (group: %s)",
  async (status, group) => {
    const effects: string[] = [];
    const builds = new Map<string, string>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input, init) => {
        const body = JSON.parse(init.body);
        if (body.action === "artifact")
          return Response.json(
            { code: "PYTHON_BUILD_ARTIFACT_UNAVAILABLE" },
            { status: 400 },
          );
        expect(body.action).toBe("request");
        effects.push(body.idempotencyKey);
        // The fixed core returns the original build for a repeated admission.
        if (!builds.has(body.idempotencyKey))
          builds.set(body.idempotencyKey, String(builds.size + 1).repeat(32));
        return Response.json({
          result: {
            buildId: builds.get(body.idempotencyKey),
            purpose: "ImpactTest",
            status,
          },
        });
      }),
    );
    installOperationAdmissionFixture("4");
    render(
      <TestFixture
        app={app}
        catalog={
          group
            ? {
                ...catalog,
                applicationAccess: {
                  role: "Assigned",
                  roles: ["Testers"],
                  authorizationModel: "group_assignments",
                  workspaceAdministrator: false,
                },
              }
            : catalog
        }
        program={{ ...program, status: "Inactive" }}
      />,
    );
    const test = screen.getByRole("button", { name: "Test source" });
    fireEvent.click(test);
    await waitFor(() => expect(effects).toHaveLength(1));
    await waitFor(() => expect(test).toBeEnabled());
    fireEvent.click(test);
    await waitFor(() => expect(effects).toHaveLength(2));
    expect(effects[1]).not.toBe(effects[0]);
    expect(builds.size).toBe(2);
  },
);

it("allows an expired result to be tested again and keeps that fresh intent stable after response loss", async () => {
  const mutationKeys: string[] = [];
  let first = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input, init) => {
      const body = JSON.parse(init.body);
      if (body.action === "read")
        return Response.json(
          { code: "PYTHON_BUILD_UNAVAILABLE" },
          { status: 400 },
        );
      if (body.action === "artifact")
        return Response.json(
          { code: "PYTHON_BUILD_ARTIFACT_UNAVAILABLE" },
          { status: 400 },
        );
      expect(body.action).toBe("request");
      mutationKeys.push(body.idempotencyKey);
      if (first) {
        first = false;
        throw new TypeError("Response lost");
      }
      return new Response(
        JSON.stringify({
          result: {
            buildId: "3".repeat(32),
            purpose: "ImpactTest",
            status: "sealed",
          },
        }),
      );
    }),
  );
  installOperationAdmissionFixture("5");
  const onSealedTest = vi.fn();
  render(
    <TestFixture
      app={app}
      catalog={catalog}
      program={{
        ...program,
        latestImpactTest: {
          buildId: "expired-test",
          purpose: "ImpactTest",
          status: "expired",
          current: false,
        },
      }}
      onSealedTest={onSealedTest}
    />,
  );
  expect(
    screen.getByText("Test result expired; test again."),
  ).toBeInTheDocument();
  expect(onSealedTest).not.toHaveBeenCalledWith(
    expect.objectContaining({ buildId: "expired-test" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByText("Response lost");
  expect(screen.getByRole("button", { name: "Test source" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Check original test" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry original test" }),
  );
  await screen.findByText("Test: complete");
  expect(mutationKeys).toHaveLength(2);
  expect(mutationKeys[0]).toBe(mutationKeys[1]);
  await waitFor(() =>
    expect(onSealedTest).toHaveBeenCalledWith(
      expect.objectContaining({
        buildId: "3".repeat(32),
        programId: "forecast",
        sourceToken: "c".repeat(64),
      }),
    ),
  );
});

it("recovers a committed test by read under current authority through a same-tab remount", async () => {
  const effects: string[] = [];
  const lookups: Array<Record<string, unknown>> = [];
  const copy = vi.fn(async () => {});
  const onSealedTest = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText: copy } });
  const admission = vi.fn(() => operationAdmissionResponse("a"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (path === "/api/operation-admission") return admission();
      const body = JSON.parse(String(init.body));
      if (body.action === "request") {
        effects.push(String(init.body));
        return Response.json(
          { code: "WEB_OPERATION_OUTCOME_UNKNOWN" },
          { status: 503 },
        );
      }
      lookups.push(body);
      return Response.json({
        result: {
          buildId: "e".repeat(32),
          purpose: "ImpactTest",
          status: "sealed",
        },
      });
    }),
  );
  const editor = {
    ...catalog,
    applicationAccess: {
      ...catalog.applicationAccess,
      issuer: "issuer",
      subjectId: "owner",
    },
    functions: { ...catalog.functions, "python.program.read": {} },
  };
  const { unmount } = render(
    <TestFixture app={app} catalog={editor} program={program} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByText("WEB_OPERATION_OUTCOME_UNKNOWN");
  expect(
    screen.queryByRole("button", { name: "Retry original test" }),
  ).toBeNull();
  unmount();
  const reader = {
    ...editor,
    revisions: { ...editor.revisions, security: 1 },
    applicationAccess: { ...editor.applicationAccess, role: "Reader" },
    functions: { "python.program.read": {} },
  };
  const fixture = (
    target: ApplicationSummary,
    authority: ApplicationCatalog,
  ) => (
    <TestFixture
      app={target}
      catalog={authority}
      program={program}
      onSealedTest={onSealedTest}
    />
  );
  const view = render(fixture({ ...app, applicationId: "other" }, reader));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Check original test" }),
    ).toBeNull(),
  );
  view.rerender(
    fixture(app, {
      ...reader,
      applicationAccess: {
        ...reader.applicationAccess,
        subjectId: "different",
      },
    }),
  );
  expect(
    screen.queryByRole("button", { name: "Check original test" }),
  ).toBeNull();
  view.rerender(fixture(app, reader));
  const check = await screen.findByRole("button", {
    name: "Check original test",
  });
  expect(screen.queryByRole("button", { name: "Test source" })).toBeNull();
  expect(lookups).toHaveLength(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Copy original test lookup for MCP" }),
  );
  await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
  check.focus();
  fireEvent.click(check);
  await screen.findByText("Test: complete · previous test result");
  expect(
    screen.getByRole("heading", { name: "Test this source" }),
  ).toHaveFocus();
  expect(admission).toHaveBeenCalledTimes(1);
  expect(effects).toHaveLength(1);
  const { program: requestProgram, idempotencyKey } = JSON.parse(effects[0]);
  const originalRequest = { program: requestProgram, idempotencyKey };
  expect(lookups).toEqual([
    {
      workspaceId: "ws",
      applicationId: "app",
      action: "read",
      originalRequest,
    },
  ]);
  expect(copy).toHaveBeenCalledWith(
    JSON.stringify({
      tool: "read_v2_python_program_build",
      arguments: {
        workspace_id: "ws",
        application_id: "app",
        original_request: originalRequest,
      },
    }),
  );
  expect(onSealedTest.mock.calls.every(([value]) => value === null)).toBe(true);
});

it("never offers an effect after a denied check and closes only a confirmed missing expired original", async () => {
  const effects: string[] = [];
  let readCount = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const body = JSON.parse(String(init.body));
      if (body.action === "read") {
        readCount += 1;
        return readCount === 1
          ? Response.json({ code: "PYTHON_BUILD_UNAVAILABLE" }, { status: 403 })
          : Response.json(
              { code: "PYTHON_BUILD_UNAVAILABLE" },
              { status: 400 },
            );
      }
      effects.push(String(init.body));
      return effects.length === 1
        ? Response.json(
            { code: "WEB_OPERATION_OUTCOME_UNKNOWN" },
            { status: 503 },
          )
        : Response.json(
            { code: "OPERATION_ADMISSION_EXPIRED" },
            { status: 400 },
          );
    }),
  );
  installOperationAdmissionFixture("b");
  render(<TestFixture app={app} catalog={catalog} program={program} />);
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await screen.findByText("WEB_OPERATION_OUTCOME_UNKNOWN");
  fireEvent.click(screen.getByRole("button", { name: "Check original test" }));
  await screen.findByText("PYTHON_BUILD_UNAVAILABLE");
  expect(
    screen.queryByRole("button", { name: "Retry original test" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check original test" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry original test" }),
  );
  expect(effects).toHaveLength(2);
  expect(effects[0]).toBe(effects[1]);
  const close = await screen.findByRole("button", {
    name: "Close expired request",
  });
  expect(screen.getByRole("button", { name: "Test source" })).toBeDisabled();
  fireEvent.click(close);
  await screen.findByText(
    "Original request closed. Review the current inputs before testing again.",
  );
  expect(screen.getByRole("button", { name: "Test source" })).toBeEnabled();
  expect(effects).toHaveLength(2);
});
it("keeps source and rule parameters separate and binds activation eligibility to the exact tested definition", async () => {
  const calls: any[] = [],
    onSealedTest = vi.fn();
  const definition = {
    kind: "ApplicationRule" as const,
    definitionId: "rule",
    parameters: [{ name: "factor", type: "Amount" }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const result =
        body.program?.function === "python.program.read"
          ? {
              ...program,
              latestImpactTest: {
                buildId: "1".repeat(32),
                purpose: "ImpactTest",
                status: "sealed",
                current: true,
                definition,
              },
            }
          : {
              buildId: "1".repeat(32),
              purpose: "ImpactTest",
              status: "sealed",
            };
      return new Response(JSON.stringify({ result }));
    }),
  );
  installOperationAdmissionFixture("6");
  render(
    <TestFixture
      app={app}
      catalog={catalog}
      program={{
        ...program,
        validation: {
          buildId: "valid",
          purpose: "Validation",
          status: "sealed",
          current: true,
          definition: {
            ...definition,
            parameters: [{ name: "factor", type: "Amount" }],
          },
        },
      }}
      definitionKind="ApplicationRule"
      definitionContextKey={authoringContextKey(app, catalog)}
      onSealedTest={onSealedTest}
    />,
  );
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: '{"definitionVersion":2}' },
  });
  fireEvent.change(screen.getByLabelText("factor"), {
    target: { value: "2.00000001" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  await waitFor(() =>
    expect(onSealedTest).toHaveBeenCalledWith(
      expect.objectContaining({ buildId: "1".repeat(32), definition }),
    ),
  );
  expect(calls[0].program.arguments).toMatchObject({
    parameters: { definitionVersion: 2 },
    definitionParameters: { factor: "2.00000001" },
  });
  fireEvent.change(screen.getByLabelText("factor"), {
    target: { value: "3" },
  });
  await waitFor(() => expect(onSealedTest).toHaveBeenLastCalledWith(null));
});
it.each(["build", "program", "source", "purpose", "status", "current"])(
  "rejects a mismatched or stale %s when reading the displayed test identity",
  async (mismatch) => {
    const onSealedTest = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            result:
              body.program?.function === "python.program.read"
                ? {
                    ...program,
                    ...(mismatch === "program" ? { programId: "other" } : {}),
                    ...(mismatch === "source"
                      ? { sourceToken: "d".repeat(64) }
                      : {}),
                    latestImpactTest: {
                      buildId:
                        mismatch === "build"
                          ? "different-test"
                          : "4".repeat(32),
                      purpose: mismatch === "purpose" ? "Plan" : "ImpactTest",
                      status: mismatch === "status" ? "expired" : "sealed",
                      current: mismatch !== "current",
                      definition: {
                        kind: "MemberList",
                        definitionId: "list",
                      },
                    },
                  }
                : {
                    buildId: "4".repeat(32),
                    purpose: "ImpactTest",
                    status: "sealed",
                  },
          }),
        );
      }),
    );
    installOperationAdmissionFixture("7");
    render(
      <TestFixture
        app={app}
        catalog={catalog}
        program={program}
        definitionKind="MemberList"
        onSealedTest={onSealedTest}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Test source" }));
    await screen.findByText(/The exact tested definition is unavailable/);
    expect(onSealedTest.mock.calls.every(([value]) => value === null)).toBe(
      true,
    );
  },
);

it("uses the exact Test declaration for named inputs without losing fields while editing rule values", async () => {
  const calls: any[] = [];
  const definition = {
    kind: "ApplicationRule",
    definitionId: "forecast",
    parameters: [{ name: "factor", type: "Ratio" }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      return new Response(
        JSON.stringify({
          result:
            body.program?.function === "python.program.read"
              ? {
                  ...program,
                  latestImpactTest: {
                    buildId: "8".repeat(32),
                    purpose: "ImpactTest",
                    status: "sealed",
                    current: true,
                    definition,
                  },
                }
              : {
                  buildId: "8".repeat(32),
                  purpose: "ImpactTest",
                  status: "sealed",
                },
        }),
      );
    }),
  );
  installOperationAdmissionFixture("8");
  const onSealedTest = vi.fn();
  render(
    <TestFixture
      app={app}
      catalog={catalog}
      program={program}
      definitionKind="ApplicationRule"
      onSealedTest={onSealedTest}
    />,
  );
  fireEvent.change(screen.getByLabelText("Python rule test parameters"), {
    target: { value: '{"factor":"2.00000001"}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  const factor = await screen.findByLabelText("factor");
  expect(factor).toHaveValue("2.00000001");
  fireEvent.change(factor, { target: { value: "3.00000002" } });
  expect(screen.getByLabelText("factor")).toBe(factor);
  await waitFor(() => expect(onSealedTest).toHaveBeenLastCalledWith(null));
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: '{"variant":2}' },
  });
  expect(screen.queryByLabelText("factor")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Python rule test parameters")).toHaveValue(
    '{"factor":"3.00000002"}',
  );
  expect(
    calls.filter((body) => body.program?.function === "python.program.test"),
  ).toHaveLength(1);
});

it.each([undefined, []])(
  "keeps missing declarations distinct from explicit empty declarations (%s)",
  async (parameters) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            result:
              body.program?.function === "python.program.read"
                ? {
                    ...program,
                    latestImpactTest: {
                      buildId: "9".repeat(32),
                      purpose: "ImpactTest",
                      status: "sealed",
                      current: true,
                      definition: {
                        kind: "ApplicationRule",
                        definitionId: "forecast",
                        ...(parameters ? { parameters } : {}),
                      },
                    },
                  }
                : {
                    buildId: "9".repeat(32),
                    purpose: "ImpactTest",
                    status: "sealed",
                  },
          }),
        );
      }),
    );
    installOperationAdmissionFixture("9");
    const accepted = vi.fn();
    render(
      <TestFixture
        app={app}
        catalog={catalog}
        program={program}
        definitionKind="ApplicationRule"
        onSealedTest={accepted}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Test source" }));
    await waitFor(() =>
      expect(accepted).toHaveBeenCalledWith(
        expect.objectContaining({ buildId: "9".repeat(32) }),
      ),
    );
    if (parameters) {
      expect(
        screen.getByText("No parameters are required."),
      ).toBeInTheDocument();
      expect(screen.getByText("Full parameter object")).toBeInTheDocument();
    } else {
      expect(
        screen.queryByText("No parameters are required."),
      ).not.toBeInTheDocument();
      expect(
        screen.getByLabelText("Python rule test parameters"),
      ).toBeVisible();
    }
  },
);

it("withdraws activation when rereading an unchanged Test finds it expired", async () => {
  let reads = 0;
  const accepted = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          result:
            body.program?.function === "python.program.read"
              ? {
                  ...program,
                  latestImpactTest: {
                    buildId: "a".repeat(32),
                    purpose: "ImpactTest",
                    status: "sealed",
                    current: ++reads === 1,
                    definition: {
                      kind: "ApplicationRule",
                      definitionId: "forecast",
                      parameters: [{ name: "factor", type: "Ratio" }],
                    },
                  },
                }
              : {
                  buildId: "a".repeat(32),
                  purpose: "ImpactTest",
                  status: "sealed",
                },
        }),
      );
    }),
  );
  installOperationAdmissionFixture("a");
  render(
    <TestFixture
      app={app}
      catalog={catalog}
      program={program}
      definitionKind="ApplicationRule"
      onSealedTest={accepted}
    />,
  );
  fireEvent.change(screen.getByLabelText("Python rule test parameters"), {
    target: { value: '{"factor":"2"}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Test source" }));
  const field = await screen.findByLabelText("factor");
  fireEvent.change(field, { target: { value: "3" } });
  await waitFor(() => expect(accepted).toHaveBeenLastCalledWith(null));
  fireEvent.change(field, { target: { value: "2" } });
  await screen.findByText(/The exact tested definition is unavailable/);
  expect(accepted).toHaveBeenLastCalledWith(null);
  expect(screen.queryByLabelText("factor")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Python rule test parameters")).toHaveValue(
    '{"factor":"2"}',
  );
});

it.each([
  "untouched",
  "edited",
  "foreign source",
  "missing inputs",
  "stale data",
])("reopens saved-Test inputs safely when %s", async (mode) => {
  const definition = {
    kind: "ApplicationRule" as const,
    definitionId: "forecast",
    parameters: [{ name: "alternate", type: "Amount" }],
  };
  const latestImpactTest = {
    buildId: "b".repeat(32),
    purpose: "ImpactTest" as const,
    status: "sealed" as const,
    current: true,
    definition,
  };
  const reopenedCatalog =
    mode === "stale data"
      ? {
          ...catalog,
          applicationAccess: {
            ...catalog.applicationAccess,
            authorizationModel: "group_assignments" as const,
          },
        }
      : catalog;
  const sourceInputs = {
    name: "alternate",
    note: "First\r\nSecond €",
    enabled: false,
    count: 0,
  };
  const ruleInputs = { alternate: "9007199254740993.12345678" };
  const text = JSON.stringify({
    format: "openepm-python-impact-v1",
    status: "complete",
    sourceDigest:
      mode === "foreign source" ? "f".repeat(64) : program.sourceDigest,
    businessDataChanged: false,
    parameters: mode === "missing inputs" ? undefined : sourceInputs,
    definitionParameters: ruleInputs,
    baseline: { data_revision: mode === "stale data" ? 1 : 0 },
    counts: {},
    rows: [],
    definitionResult: {
      kind: "ApplicationRule",
      definitionId: "forecast",
      bindings: ruleInputs,
    },
  });
  const bytes = new TextEncoder().encode(text);
  const calls: any[] = [];
  let finish: ((value: Response) => void) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (body.action === "artifact")
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return Response.json({ result: { ...program, latestImpactTest } });
    }),
  );
  const accepted = vi.fn();
  render(
    <TestFixture
      app={app}
      catalog={reopenedCatalog}
      program={{
        ...program,
        status: "Inactive",
        latestImpactTest,
        parameterSchema: {
          type: "object",
          properties: {
            name: { type: "string" },
            note: { type: "string" },
            enabled: { type: "boolean" },
            count: { type: "integer" },
            omitted: { type: "string", default: "Do not insert" },
          },
          additionalProperties: false,
        },
      }}
      definitionKind="ApplicationRule"
      definitionContextKey={authoringContextKey(app, reopenedCatalog)}
      onSealedTest={accepted}
    />,
  );
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(accepted.mock.calls.every(([value]) => value === null)).toBe(true);
  if (mode === "edited")
    fireEvent.change(screen.getByLabelText("name"), {
      target: { value: "new draft" },
    });
  await act(async () =>
    finish!(
      Response.json({
        result: {
          buildId: latestImpactTest.buildId,
          section: "Impact",
          encoding: "base64",
          sourceDigest: program.sourceDigest,
          sectionDigest: "b".repeat(64),
          planDigest: "c".repeat(64),
          offset: 0,
          totalBytes: bytes.length,
          chunkBase64: btoa(String.fromCharCode(...bytes)),
          nextCursor: null,
        },
      }),
    ),
  );
  if (["edited", "foreign source", "missing inputs"].includes(mode)) {
    expect(screen.getByLabelText("name")).toHaveValue(
      mode === "edited" ? "new draft" : "",
    );
    expect(accepted.mock.calls.every(([value]) => value === null)).toBe(true);
    expect(calls.some((body) => body.action === "request")).toBe(false);
    return;
  }
  await waitFor(() =>
    expect(screen.getByLabelText("name")).toHaveValue("alternate"),
  );
  expect(screen.getByLabelText("note")).toHaveValue("First\nSecond €");
  expect(screen.getByLabelText("enabled")).toHaveValue("false");
  expect(screen.getByLabelText("count")).toHaveValue("0");
  expect(screen.getByLabelText("omitted")).toHaveValue("");
  expect(await screen.findByLabelText("alternate")).toHaveValue(
    ruleInputs.alternate,
  );
  if (mode === "stale data") {
    expect(accepted.mock.calls.every(([value]) => value === null)).toBe(true);
    expect(
      screen.getByText(/Application data changed since this test/),
    ).toBeVisible();
    return;
  }
  await waitFor(() =>
    expect(accepted).toHaveBeenLastCalledWith(
      expect.objectContaining({ buildId: latestImpactTest.buildId }),
    ),
  );
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  expect(calls.some((body) => body.action === "request")).toBe(false);
});

it.each(["Active", "Inactive", "Unavailable", undefined] as const)(
  "offers private Test only for an inactive group-managed source (%s)",
  (status) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const groupCatalog = {
      ...catalog,
      applicationAccess: {
        ...catalog.applicationAccess,
        authorizationModel: "group_assignments" as const,
      },
    };
    const view = render(
      <TestFixture
        app={app}
        catalog={groupCatalog}
        program={{ ...program, status }}
      />,
    );
    if (status !== "Inactive")
      expect(screen.queryByRole("button", { name: "Test source" })).toBeNull();
    else
      expect(screen.getByRole("button", { name: "Test source" })).toBeEnabled();
    expect(fetch).not.toHaveBeenCalled();
    view.rerender(
      <TestFixture
        app={app}
        catalog={catalog}
        program={{ ...program, status }}
      />,
    );
    expect(screen.getByRole("button", { name: "Test source" })).toBeEnabled();
  },
);

it("shows the failed-test correction before optional source inspection and removes it when parameters change", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const sourceDigest = await pythonSourceDigest(program.sourceText);
  render(
    <TestFixture
      app={app}
      catalog={catalog}
      program={{
        ...program,
        sourceDigest,
        latestImpactTest: {
          buildId: "7".repeat(32),
          purpose: "ImpactTest",
          status: "failed",
          current: true,
          diagnostics: {
            format: "openepm-diagnostics-v1",
            positionEncoding: "utf-16",
            sourceDigest,
            truncated: false,
            diagnostics: [
              {
                severity: "error",
                stage: "runtime",
                code: "TARGET_CONFLICT",
                message: "Target is already in use.",
                hint: "Choose a different target member.",
                span: {
                  startLine: 2,
                  startColumn: 5,
                  endLine: 2,
                  endColumn: 11,
                },
              },
            ],
          },
        },
      }}
    />,
  );
  const correction = await screen.findByText(
    "Choose a different target member.",
  );
  expect(correction).toBeVisible();
  expect(
    screen.getByRole("region", { name: "Tested Python source" }),
  ).not.toBeVisible();
  const disclosure = screen.getByText("Inspect tested source");
  expect(
    correction.compareDocumentPosition(disclosure) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Target is already in use/ }),
  );
  const source = screen.getByRole("region", { name: "Tested Python source" });
  expect(source).toHaveFocus();
  expect(source.textContent).toBe(program.sourceText);
  expect(source.querySelector("mark")?.textContent).toBe("return");
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Python test parameters"), {
    target: { value: '{"amount":2}' },
  });
  expect(
    screen.queryByRole("region", { name: "Python diagnostics" }),
  ).toBeNull();
  expect(
    screen.queryByRole("region", { name: "Tested Python source" }),
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});
