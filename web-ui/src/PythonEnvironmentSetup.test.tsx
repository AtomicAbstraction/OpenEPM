import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PythonEnvironmentSetup } from "./PythonEnvironmentSetup";
import { operationAdmissionResponse } from "./test-setup";
import { resetUnsavedWorkForTests } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";
const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "Active",
};
const profile = {
  profileId: "python-v1",
  environmentId: "python-v1",
  imageDigest: "sha256:" + "a".repeat(64),
  compilerVersions: ["openepm-python-v1"],
  manifestDigest: "c".repeat(64),
  environmentVersion: 1,
};
const binding = {
  environment_id: "python-v1",
  state_token: "b".repeat(64),
  status: "Active",
};
const currentEnvironment = {
  ...binding,
  image_digest: profile.imageDigest,
  manifest_digest: profile.manifestDigest,
  manifest: { environmentVersion: 1 },
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Assigned",
    authorizationModel: "group_assignments",
    issuer: "issuer",
    subjectId: "admin",
    workspaceAdministrator: false,
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "python.environment.profile.list",
      "python.environment.read",
      "python.environment.register",
    ].map((fn) => [fn, {}]),
  ),
  revisions: {
    metadata: 4,
    policy: 2,
    schemaEpoch: 1,
    security: 1,
    data: 1,
    commit: 6,
  },
};
afterEach(() => {
  vi.unstubAllGlobals();
  resetUnsavedWorkForTests();
});
function install(
  options: {
    profiles?: unknown[];
    current?: unknown;
    effect?: (body: any, n: number) => unknown | Promise<unknown>;
  } = {},
) {
  const calls: any[] = [];
  const writes: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (url === "/api/operation-admission")
        return operationAdmissionResponse("1");
      const fn = body.program.function;
      if (fn === "python.environment.profile.list")
        return Response.json({
          result: { profiles: options.profiles ?? [profile] },
        });
      if (fn === "python.environment.read")
        return Response.json({
          result: options.current ?? { defined: false, environment: null },
        });
      expect(fn).toBe("python.environment.register");
      writes.push(body);
      const result = options.effect
        ? await options.effect(body, writes.length)
        : registered(body);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
  return { calls, writes };
}
function registered(body: any) {
  return {
    languageVersion: 2,
    function: "python.environment.register",
    result: {
      operationId: body.idempotencyKey,
      environmentId: profile.environmentId,
      profileId: profile.profileId,
      imageDigest: profile.imageDigest,
      manifestDigest: "c".repeat(64),
      stateToken: binding.state_token,
      status: "Active",
      metadataRevision: 4,
      policyRevision: 3,
      schemaEpoch: 1,
    },
  };
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: "Set up environment" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Configure environment" }),
    ).toBeEnabled(),
  );
}
it("configures a discovered missing environment only after the explicit action, using current pins", async () => {
  const { calls, writes } = install();
  const selected = vi.fn();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  expect(calls).toHaveLength(0);
  await open();
  expect(writes).toHaveLength(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Configure environment" }),
  );
  await waitFor(() => expect(selected).toHaveBeenCalledWith(binding));
  expect(writes).toHaveLength(1);
  expect(writes[0].program.arguments).toEqual({
    environmentId: "python-v1",
    profileId: "python-v1",
    expectedMetadataRevision: 4,
    expectedPolicyRevision: 2,
    expectedSchemaEpoch: 1,
  });
  expect(
    calls.filter((c) => c.url === "/api/operation-admission"),
  ).toHaveLength(1);
});
it("requires an explicit choice when several server profiles are available", async () => {
  const { writes } = install({
    profiles: [profile, { ...profile, profileId: "python-v2" }],
  });
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Set up environment" }));
  const choice = await screen.findByRole("combobox", {
    name: "Environment server profile",
  });
  expect(choice).toHaveValue("");
  expect(
    screen.getByRole("button", { name: "Configure environment" }),
  ).toBeDisabled();
  fireEvent.change(choice, { target: { value: profile.profileId } });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Configure environment" }),
    ).toBeEnabled(),
  );
  expect(writes).toHaveLength(0);
});
it("selects an existing registration without replacing its binding", async () => {
  const { writes } = install({
    current: { defined: true, environment: currentEnvironment },
  });
  const selected = vi.fn();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Set up environment" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Use existing environment" }),
  );
  expect(selected).toHaveBeenCalledWith(binding);
  expect(writes).toHaveLength(0);
});
it("keeps environment management reachable after first setup", () => {
  install();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed={false}
      onSelected={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Manage environments" }),
  ).toBeVisible();
});
it("distinguishes a different configuration even when it uses the same image, and preserves current without a write", async () => {
  const next = {
    ...profile,
    profileId: "python-v1:v2",
    environmentVersion: 2,
    manifestDigest: "d".repeat(64),
  };
  const { writes } = install({
    profiles: [next],
    current: { defined: true, environment: currentEnvironment },
  });
  const selected = vi.fn();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed={false}
      onSelected={selected}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage environments" }));
  expect(
    await screen.findByText(/selected configuration differs/),
  ).toBeVisible();
  expect(screen.getByText("Version 1", { selector: "dd" })).toBeVisible();
  expect(screen.getByText("Version 2", { selector: "dd" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Change environment" }),
  ).toBeEnabled();
  expect(writes).toHaveLength(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Keep current environment" }),
  );
  expect(selected).toHaveBeenCalledWith(binding);
  expect(writes).toHaveLength(0);
});
it("replaces only the inspected current token and recovers the exact request after a lost acknowledgement", async () => {
  const next = {
    ...profile,
    profileId: "python-v1:v2",
    environmentVersion: 2,
    imageDigest: "sha256:" + "d".repeat(64),
    manifestDigest: "e".repeat(64),
  };
  const selected = vi.fn();
  const { writes } = install({
    profiles: [next],
    current: { defined: true, environment: currentEnvironment },
    effect: (body, count) => {
      if (count === 1) throw new TypeError("Connection lost");
      const result = registered(body);
      result.result = {
        ...result.result,
        profileId: next.profileId,
        imageDigest: next.imageDigest,
        manifestDigest: next.manifestDigest,
        stateToken: "f".repeat(64),
      };
      return result;
    },
  });
  const view = render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed={false}
      onSelected={selected}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage environments" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Change environment" }),
  );
  await screen.findByText(/still unconfirmed/);
  expect(writes[0].program.arguments).toEqual({
    environmentId: profile.environmentId,
    profileId: next.profileId,
    expectedStateToken: binding.state_token,
    expectedMetadataRevision: 4,
    expectedPolicyRevision: 2,
    expectedSchemaEpoch: 1,
  });
  view.unmount();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed={false}
      onSelected={selected}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Check setup result" }),
  );
  await waitFor(() =>
    expect(selected).toHaveBeenCalledWith({
      ...binding,
      state_token: "f".repeat(64),
    }),
  );
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
it("does not treat a valid but different manifest digest as a confirmed configuration", async () => {
  const selected = vi.fn();
  install({
    effect: (body) => {
      const result = registered(body);
      result.result.manifestDigest = "e".repeat(64);
      return result;
    },
  });
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  await open();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure environment" }),
  );
  expect(await screen.findByText(/reply did not confirm/)).toBeVisible();
  expect(selected).not.toHaveBeenCalled();
});
it("keeps management unavailable to a designer and explains missing server configuration", async () => {
  const { calls } = install({ profiles: [] });
  const view = render(
    <PythonEnvironmentSetup
      app={app}
      catalog={{ ...catalog, functions: {} }}
      needed
      onSelected={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(calls).toHaveLength(0);
  view.rerender(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Set up environment" }));
  expect(
    await screen.findByText(/No build profiles are available/),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Configure environment" }),
  ).toBeNull();
});
it("recovers a lost acknowledgement through the exact request after remount without another admission", async () => {
  const { calls, writes } = install({
    effect: (body, n) => {
      if (n === 1) throw new TypeError("Connection lost");
      return registered(body);
    },
  });
  const selected = vi.fn();
  const view = render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  await open();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure environment" }),
  );
  await screen.findByText(/still unconfirmed/);
  view.unmount();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed={false}
      onSelected={selected}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Check setup result" }),
  );
  await waitFor(() => expect(selected).toHaveBeenCalledWith(binding));
  expect(writes[1]).toEqual(writes[0]);
  expect(
    calls.filter((c) => c.url === "/api/operation-admission"),
  ).toHaveLength(1);
});
it("does not accept a mismatched result", async () => {
  const selected = vi.fn();
  install({
    effect: (body) => {
      const value = registered(body);
      value.result.environmentId = "another";
      return value;
    },
  });
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  await open();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure environment" }),
  );
  expect(await screen.findByText(/reply did not confirm/)).toBeVisible();
  expect(selected).not.toHaveBeenCalled();
});
it("discards a late setup reply when the application changes", async () => {
  let finish!: (value: any) => void;
  let original: any;
  install({
    effect: (body) => {
      original = body;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  const selected = vi.fn();
  const view = render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  await open();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure environment" }),
  );
  await waitFor(() => expect(finish).toBeDefined());
  view.rerender(
    <PythonEnvironmentSetup
      app={{ ...app, applicationId: "other" }}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  await act(async () => finish(registered(original)));
  expect(selected).not.toHaveBeenCalled();
});

it("handles a concurrent registration as a conflict, then selects it without a replacement effect", async () => {
  let exists = false;
  const writes: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      if (url === "/api/operation-admission")
        return operationAdmissionResponse("1");
      const fn = body.program.function;
      if (fn === "python.environment.profile.list")
        return Response.json({ result: { profiles: [profile] } });
      if (fn === "python.environment.read")
        return Response.json({
          result: {
            defined: exists,
            environment: exists ? currentEnvironment : null,
          },
        });
      writes.push(body);
      exists = true;
      return Response.json(
        {
          code: "PYTHON_ENVIRONMENT_STATE_CONFLICT",
          error: "Environment already configured",
        },
        { status: 409 },
      );
    }),
  );
  const selected = vi.fn();
  render(
    <PythonEnvironmentSetup
      app={app}
      catalog={catalog}
      needed
      onSelected={selected}
    />,
  );
  await open();
  fireEvent.click(
    screen.getByRole("button", { name: "Configure environment" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Reload environment choices" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Use existing environment" }),
  );
  expect(selected).toHaveBeenCalledWith(binding);
  expect(writes).toHaveLength(1);
  expect(writes[0].program.arguments).not.toHaveProperty("expectedStateToken");
});
