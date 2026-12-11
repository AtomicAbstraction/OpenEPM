import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CapabilityArea } from "./CapabilityArea";
import { PlanningPolicies } from "./PlanningPolicies";
import { canonicalProgramDigest } from "./canonical-program-digest";
import {
  policyFunctions as f,
  policyPage,
  authoredDefinition,
} from "./planning-policy";
import { operationAdmissionResponse } from "./test-setup";
import type { ApplicationCatalog } from "./types";
import {
  firstSecuritySection,
  resolveWorkspaceSection,
} from "./workspace-navigation";
import { setDraftIdentity } from "./unsaved-work";
import { ViewMemoryProvider } from "./view-memory";

const app = {
  workspaceId: "ws",
  applicationId: "plan",
  name: "Plan",
  status: "Active",
};
const token = "1".repeat(64),
  digest = "a".repeat(64),
  candidateToken = "2".repeat(64),
  candidateDigest = "b".repeat(64);
const receiptFn = "application.operation.receipt.read";
const actor = { issuer: "https://ident.example", subjectId: "müller" };
const rule = {
  ruleId: "sales",
  priority: 100,
  effect: "Allow",
  actions: ["Set"],
  workflowRoles: ["Forecast:prepare"],
  memberSelectors: { Region: ["East"] },
  scenarioBound: null,
  periodBound: null,
  effectiveFrom: null,
  effectiveTo: null,
};
const definition = {
  workspaceId: "ws",
  applicationId: "plan",
  policyId: "budget",
  effectiveFrom: "2026-01-20",
  effectiveTo: null,
  rules: [rule],
};
const active = {
  policyId: "budget",
  stateToken: token,
  canonicalDigest: digest,
  status: "Active",
  active: true,
  actor,
  operationId: "old-op",
  updatedAt: "2026-01-01T00:00:00Z",
  definition,
};
const pending = {
  ...active,
  stateToken: candidateToken,
  canonicalDigest: candidateDigest,
  status: "Saved",
  active: false,
  definition: {
    ...definition,
    rules: [{ ...rule, workflowRoles: ["Forecast:review"] }],
  },
};
const both = { ...active, pendingDraft: pending };
const catalog = (effects: string[], legacy = false): ApplicationCatalog => ({
  functions: Object.fromEntries(
    [f.list, f.read, receiptFn, ...effects].map((k) => [k, {}]),
  ),
  revisions: { metadata: 1, data: 2, policy: 2, security: 3, commit: 9 },
  enabledCapabilities: [],
  applicationAccess: {
    role: legacy ? "Admin" : "Assigned",
    authorizationModel: legacy ? "legacy" : "group_assignments",
    ...actor,
    workspaceAdministrator: legacy,
  },
});
type Post = {
  path: string;
  workspaceId: string;
  applicationId: string;
  idempotencyKey: string;
  confirmed: boolean;
  program: { function: string; arguments: Record<string, unknown> };
};
function fixture(
  options: {
    row?: unknown;
    failFirst?: boolean;
    stale?: boolean;
    receipt?: (post: Post) => unknown | Promise<unknown>;
    list?: (post: Post) => unknown;
  } = {},
) {
  setDraftIdentity("policy-fixture");
  const calls: Post[] = [];
  const row = options.row ?? both;
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const body: Post = { ...JSON.parse(String(init.body)), path };
      calls.push(body);
      if (path === "/api/operation-admission")
        return operationAdmissionResponse();
      if (path === "/api/read" && body.program.function === f.list)
        return reply({
          result: options.list
            ? options.list(body)
            : {
                policies: [row],
                collectionToken: token,
                nextAfterPolicyId: null,
              },
        });
      if (path === "/api/read" && body.program.function === f.read)
        return reply({ result: row });
      if (path === "/api/read" && body.program.function === receiptFn) {
        if (options.receipt)
          return reply({
            result: await options.receipt(
              calls.find((c) => c.path === "/api/planning-policy")!,
            ),
          });
        return reply({ error: "OPERATION_RECEIPT_NOT_FOUND" }, 404);
      }
      if (path !== "/api/planning-policy")
        throw new Error("Unexpected endpoint");
      if (options.stale)
        return reply({ error: "PLANNING_POLICY_STATE_STALE" }, 409);
      if (
        options.failFirst &&
        calls.filter((c) => c.path === path).length === 1
      )
        throw new Error("Lost reply");
      return reply({
        languageVersion: 2,
        function: body.program.function,
        result: {
          policyId:
            body.program.arguments.policyId ??
            (body.program.arguments.definition as typeof definition)?.policyId,
          status: body.program.function === f.activate ? "Active" : "Saved",
          policyRevision: 3,
          stateToken: "3".repeat(64),
          canonicalDigest:
            body.program.arguments.canonicalDigest ?? candidateDigest,
        },
      });
    }),
  );
  return calls;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const effects = (calls: Post[]) =>
  calls.filter((c) => c.path === "/api/planning-policy");
async function open() {
  fireEvent.click(await screen.findByRole("button", { name: "budget" }));
  await screen.findByRole("region", { name: "Policy details" });
}
it("returns to the policy and search using a fresh read, without restoring a discarded edit", async () => {
  const row = structuredClone(both);
  const calls = fixture({ row });
  const access = catalog([f.save]);
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="policy-reader">
      {visible && <PlanningPolicies app={app} catalog={access} />}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  fireEvent.change(await screen.findByLabelText("Find a policy on this page"), {
    target: { value: "bud" },
  });
  await open();
  click("Pending draft");
  rendered.rerender(tree(false));
  access.revisions.policy++;
  row.pendingDraft!.definition.rules[0].workflowRoles = ["Forecast:current"];
  rendered.rerender(tree(true));
  await screen.findByRole("region", { name: "Policy details" });
  expect(screen.getByLabelText("Find a policy on this page")).toHaveValue(
    "bud",
  );
  expect(
    within(screen.getByRole("region", { name: "Pending draft" })).getByText(
      /Forecast:current/,
      { selector: "li" },
    ),
  ).toBeVisible();
  expect(calls.filter((call) => call.program.function === f.read)).toHaveLength(
    2,
  );
  click("Edit draft");
  click("Edit rule sales");
  fireEvent.change(
    screen.getByLabelText("Workflow duty IDs (comma-separated)"),
    { target: { value: "Forecast:unsaved" } },
  );
  // The parent navigation guard owns the user's discard decision; unmount models its accepted transition.
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  await screen.findByRole("region", { name: "Policy details" });
  expect(
    screen.queryByLabelText("Workflow duty IDs (comma-separated)"),
  ).toBeNull();
  expect(screen.queryByText(/Forecast:unsaved/)).toBeNull();
  click("All policies");
  expect(screen.getByLabelText("Find a policy on this page")).toHaveFocus();
  expect(effects(calls)).toHaveLength(0);
});

it("restores a later policy page and returns to the first page once when its collection changes", async () => {
  const next = structuredClone(both);
  next.policyId = next.definition.policyId = "second-policy";
  next.pendingDraft!.policyId = next.pendingDraft!.definition.policyId =
    "second-policy";
  const calls = fixture({
    list: (body) =>
      body.program.arguments.afterPolicyId
        ? { policies: [next], collectionToken: token, nextAfterPolicyId: null }
        : {
            policies: [both],
            collectionToken: token,
            nextAfterPolicyId: "budget",
          },
  });
  const original = vi.mocked(fetch).getMockImplementation()!;
  let changed = false;
  let refused = 0;
  vi.mocked(fetch).mockImplementation((input, init) => {
    const body = JSON.parse(String(init?.body));
    if (
      changed &&
      body.program.function === f.list &&
      body.program.arguments.afterPolicyId
    ) {
      refused++;
      return Promise.resolve(
        Response.json({ error: "PLANNING_POLICY_LIST_STALE" }, { status: 409 }),
      );
    }
    return original(input, init);
  });
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="policy-reader">
      {visible && <PlanningPolicies app={app} catalog={catalog([])} />}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  fireEvent.click(
    await screen.findByRole("button", { name: "Next policy page" }),
  );
  await screen.findByRole("button", { name: "second-policy" });
  fireEvent.change(screen.getByLabelText("Find a policy on this page"), {
    target: { value: "second" },
  });
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  await screen.findByRole("button", { name: "second-policy" });
  expect(screen.getByLabelText("Find a policy on this page")).toHaveValue(
    "second",
  );
  expect(calls.at(-1)?.program.arguments).toEqual({
    limit: 25,
    afterPolicyId: "budget",
    expectedCollectionToken: token,
  });
  rendered.rerender(tree(false));
  changed = true;
  rendered.rerender(tree(true));
  await screen.findByRole("button", { name: "budget" });
  expect(
    screen.getByText("The policy list changed. Showing its first page."),
  ).toBeVisible();
  expect(screen.getByLabelText("Find a policy on this page")).toHaveValue("");
  expect(refused).toBe(1);
  expect(effects(calls)).toHaveLength(0);
});
it("discovers planning as the only Security section available through a governance role", () => {
  expect(
    firstSecuritySection({ [f.list]: {}, [f.read]: {}, [f.save]: {} }),
  ).toBe("planning-policies");
  expect(resolveWorkspaceSection("security", "planning-policies")).toBe(
    "planning-policies",
  );
});
it("saves the latest pending draft directly with its own state and no earlier effect", async () => {
  const calls = fixture();
  render(
    <PlanningPolicies
      app={app}
      catalog={catalog([f.save, f.activate, f.deactivate])}
    />,
  );
  await open();
  expect(
    within(screen.getByRole("region", { name: "Active policy" })).getByText(
      /Forecast:prepare/,
      { selector: "li" },
    ),
  ).toBeVisible();
  click("Pending draft");
  expect(
    within(screen.getByRole("region", { name: "Pending draft" })).getByText(
      /Forecast:review/,
      { selector: "li" },
    ),
  ).toBeVisible();
  click("Edit draft");
  click("Edit rule sales");
  expect(
    screen.queryByRole("button", { name: "Deactivate policy…" }),
  ).toBeNull();
  const duties = screen.getByLabelText("Workflow duty IDs (comma-separated)");
  expect(duties).toHaveValue("Forecast:review");
  expect(button("Save draft")).toBeEnabled();
  expect(effects(calls)).toHaveLength(0);
  fireEvent.change(
    screen.getByLabelText("Workflow duty IDs (comma-separated)"),
    { target: { value: "Forecast:new" } },
  );
  expect(
    screen.queryByRole("button", { name: "Save reviewed draft" }),
  ).toBeNull();
  click("Save draft");
  await screen.findByText("Draft saved. Activate it to apply its rules.");
  expect(effects(calls)[0].program).toMatchObject({
    function: f.save,
    arguments: {
      expectedStateToken: candidateToken,
      definition: { rules: [{ workflowRoles: ["Forecast:new"] }] },
    },
  });
  expect(effects(calls)).toHaveLength(1);
});
it("lets a drafter stage from the active token while hiding activation and deactivation", async () => {
  const calls = fixture({ row: active });
  render(<PlanningPolicies app={app} catalog={catalog([f.save])} />);
  await open();
  expect(
    screen.queryByRole("button", { name: "Deactivate policy…" }),
  ).toBeNull();
  click("Draft a revision");
  click("Save draft");
  await waitFor(() => expect(effects(calls)).toHaveLength(1));
  expect(effects(calls)[0].program.arguments.expectedStateToken).toBe(token);
});
it.each([
  [
    "Activate policy…",
    "Activate policy",
    f.activate,
    candidateToken,
    candidateDigest,
  ],
  ["Deactivate policy…", "Deactivate policy", f.deactivate, token, digest],
])(
  "binds %s to the displayed version for activation-only authority",
  async (label, confirm, name, expectedStateToken, canonicalDigest) => {
    const calls = fixture();
    render(
      <PlanningPolicies
        app={app}
        catalog={catalog([f.activate, f.deactivate])}
      />,
    );
    await open();
    expect(
      screen.queryByRole("button", { name: "New policy draft" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit draft" })).toBeNull();
    click(label);
    expect(effects(calls)).toHaveLength(0);
    click(confirm);
    await waitFor(() => expect(effects(calls)).toHaveLength(1));
    expect(effects(calls)[0]).toMatchObject({
      workspaceId: "ws",
      applicationId: "plan",
      confirmed: true,
      program: {
        function: name,
        arguments: { policyId: "budget", expectedStateToken, canonicalDigest },
      },
    });
  },
);
it("protects an active legacy definition by requiring a different policy ID when copying", async () => {
  const calls = fixture({ row: active });
  render(<PlanningPolicies app={app} catalog={catalog([f.save], true)} />);
  await open();
  click("Copy to a new policy draft");
  const id = screen.getByLabelText("Policy ID");
  fireEvent.change(id, { target: { value: "budget" } });
  expect(button("Save draft")).toBeDisabled();
  fireEvent.change(id, { target: { value: "budget-next" } });
  click("Save draft");
  await waitFor(() => expect(effects(calls)).toHaveLength(1));
  expect(
    effects(calls)[0].program.arguments.expectedStateToken,
  ).toBeUndefined();
  expect(effects(calls)[0].program.arguments.definition).toMatchObject({
    policyId: "budget-next",
  });
});
it("creates a policy with named rules and effective dates from an empty listing", async () => {
  const calls = fixture({
    list: () => ({
      policies: [],
      nextAfterPolicyId: null,
      collectionToken: token,
    }),
  });
  render(<PlanningPolicies app={app} catalog={catalog([f.save])} />);
  await screen.findByText("No policies were found.");
  click("New policy draft");
  expect(button("Save draft")).toBeDisabled();
  for (const [name, value] of [
    ["Policy ID", "forecast"],
    ["Rule ID", "inputs"],
    ["Workflow duty IDs (comma-separated)", "team:forecast"],
    ["Effective from", "2026-02-01"],
  ])
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  click("Save draft");
  await waitFor(() => expect(effects(calls)).toHaveLength(1));
  expect(effects(calls)[0].program.arguments.definition).toMatchObject({
    policyId: "forecast",
    rules: [{ ruleId: "inputs", workflowRoles: ["team:forecast"] }],
  });
});
it("uses receipt absence before retrying the same signed program and admission", async () => {
  const calls = fixture({ failFirst: true });
  render(<PlanningPolicies app={app} catalog={catalog([f.activate])} />);
  await open();
  click("Activate policy…");
  click("Activate policy");
  await screen.findByRole("button", {
    name: "Check original planning policy receipt",
  });
  expect(
    screen.queryByRole("button", {
      name: "Retry original planning policy change",
    }),
  ).toBeNull();
  click("Check original planning policy receipt");
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry original planning policy change",
    }),
  );
  await screen.findByText("Policy activation recorded.");
  expect(effects(calls)).toHaveLength(2);
  expect(effects(calls)[0]).toEqual(effects(calls)[1]);
  expect(
    calls.filter((c) => c.path === "/api/operation-admission"),
  ).toHaveLength(1);
});
it.each([true, false])(
  "verifies historical policy receipts against the signed command and original action (%s)",
  async (valid) => {
    const calls = fixture({
      failFirst: true,
      receipt: async (post) => ({
        operationId: post.idempotencyKey,
        actorId: actor.subjectId,
        committedAt: "2026-01-01T00:00:00Z",
        committedRevision: 10,
        commandDigest: await canonicalProgramDigest(
          {
            scope: ["ws", "plan"],
            actor: [actor.issuer, actor.subjectId],
            function: f.activate,
            ...post.program.arguments,
            idempotencyKey: post.idempotencyKey,
          },
          true,
        ),
        outcome: {
          function: valid ? f.activate : f.deactivate,
          status: "Active",
        },
      }),
    });
    render(<PlanningPolicies app={app} catalog={catalog([f.activate])} />);
    await open();
    click("Activate policy…");
    click("Activate policy");
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Check original planning policy receipt",
      }),
    );
    if (valid) await screen.findByText("Policy activation recorded.");
    else await screen.findByText(/receipt could not confirm/i);
    expect(effects(calls)).toHaveLength(1);
  },
);
it("fails closed on mismatched scope, draft identity or collection continuation", () => {
  expect(() =>
    policyPage(
      {
        policies: [
          { ...both, pendingDraft: { ...pending, policyId: "other" } },
        ],
        collectionToken: token,
        nextAfterPolicyId: null,
      },
      app,
    ),
  ).toThrow();
  expect(() =>
    policyPage(
      {
        policies: [
          { ...active, definition: { ...definition, applicationId: "other" } },
        ],
        collectionToken: token,
        nextAfterPolicyId: null,
      },
      app,
    ),
  ).toThrow();
  expect(() =>
    policyPage(
      { policies: [active], collectionToken: token, nextAfterPolicyId: null },
      app,
      { policies: [], collectionToken: digest, nextAfterPolicyId: "aa" },
    ),
  ).toThrow();
});
it("strips server-generated pins while preserving authored hierarchy selectors", () => {
  const levelSelector = {
    dimensionId: "Org",
    rootMemberId: "Total",
    depth: 2,
    hierarchyStateToken: digest,
    metadataRevision: 7,
    schemaEpoch: 4,
    resolutionDigest: token,
    resolvedMemberIds: ["East"],
  };
  const record = {
    ...active,
    definition: {
      ...definition,
      format: "openepm-planning-workflow-policy-v2",
      authoredIntentDigest: digest,
      rules: [{ ...rule, levelSelector }],
    },
  };
  const row = policyPage(
    { policies: [record], collectionToken: token, nextAfterPolicyId: null },
    app,
  ).policies[0];
  const authored = authoredDefinition(row);
  expect(authored.rules[0].levelSelector).toEqual({
    dimensionId: "Org",
    rootMemberId: "Total",
    depth: 2,
  });
  expect(authored).not.toHaveProperty("authoredIntentDigest");
});

it("opens the policy workspace from the normal security navigation for a governance-only actor", async () => {
  fixture();
  render(
    <CapabilityArea
      area="security"
      app={app}
      catalog={catalog([f.save])}
      index={0}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Planning policies" }),
  ).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("button", { name: "Role assignments" })).toBeNull();
  await open();
  click("Pending draft");
  expect(screen.getByRole("region", { name: "Pending draft" })).toBeVisible();
});
it("requires an exact reread following a stale activation", async () => {
  const calls = fixture({ stale: true });
  render(<PlanningPolicies app={app} catalog={catalog([f.activate])} />);
  await open();
  click("Activate policy…");
  click("Activate policy");
  await screen.findByRole("region", { name: "Policy changed" });
  expect(button("Activate policy…")).toBeDisabled();
  click("Reread policy");
  await screen.findByRole("region", { name: "Active policy" });
  click("Pending draft");
  await screen.findByRole("region", { name: "Pending draft" });
  expect(button("Activate policy…")).toBeEnabled();
  expect(calls.filter((c) => c.program?.function === f.read)).toHaveLength(2);
  expect(effects(calls)).toHaveLength(1);
});

it("continues using the server cursor and collection token and clears stale pages", async () => {
  const calls = fixture({
    list: (post) =>
      post.program.arguments.afterPolicyId
        ? {
            policies: [active],
            collectionToken: digest,
            nextAfterPolicyId: null,
          }
        : {
            policies: [active],
            collectionToken: token,
            nextAfterPolicyId: "budget",
          },
  });
  render(<PlanningPolicies app={app} catalog={catalog([f.save])} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Next policy page" }),
  );
  await screen.findByText("The policy collection changed. Refresh the list.");
  expect(
    calls.filter((c) => c.program?.function === f.list).at(-1)?.program
      .arguments,
  ).toEqual({
    limit: 25,
    afterPolicyId: "budget",
    expectedCollectionToken: token,
  });
  expect(screen.queryByRole("button", { name: "budget" })).toBeNull();
  click("Refresh policies");
  await screen.findByRole("button", { name: "budget" });
});
it("does not reveal previously reviewed policies after application access is withdrawn", async () => {
  const calls = fixture();
  const view = render(
    <CapabilityArea
      area="security"
      section="planning-policies"
      app={app}
      catalog={catalog([f.activate])}
      index={0}
    />,
  );
  await open();
  click("Activate policy…");
  view.rerender(
    <CapabilityArea
      area="security"
      section="planning-policies"
      app={app}
      catalog={{ ...catalog([]), functions: {} }}
      index={0}
    />,
  );
  expect(screen.queryByRole("region", { name: "Policy details" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Activate policy" })).toBeNull();
  expect(screen.queryByText("budget")).toBeNull();
  expect(effects(calls)).toHaveLength(0);
});

it("preserves a rule draft and blocks review after the model context changes", async () => {
  const calls = fixture();
  const current = catalog([f.save]);
  const view = render(<PlanningPolicies app={app} catalog={current} />);
  await open();
  click("Edit draft");
  click("Edit rule sales");
  fireEvent.change(
    screen.getByLabelText("Workflow duty IDs (comma-separated)"),
    { target: { value: "Forecast:correct" } },
  );
  view.rerender(
    <PlanningPolicies
      app={app}
      catalog={{ ...current, revisions: { ...current.revisions, metadata: 2 } }}
    />,
  );
  expect(
    screen.getByLabelText("Workflow duty IDs (comma-separated)"),
  ).toHaveValue("Forecast:correct");
  expect(
    screen.getByLabelText("Workflow duty IDs (comma-separated)"),
  ).toBeDisabled();
  expect(button("Save draft")).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Application context changed",
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  click("Refresh policies");
  expect(confirm).toHaveBeenCalledWith(
    "Discard the current policy draft and reload?",
  );
  expect(calls.filter((row) => row.program?.function === f.list)).toHaveLength(
    1,
  );
  confirm.mockReturnValue(true);
  click("Refresh policies");
  await screen.findByRole("button", { name: "budget" });
  expect(calls.filter((row) => row.program?.function === f.list)).toHaveLength(
    2,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(effects(calls)).toHaveLength(0);
});

it("does not restore a delayed first page after the application context changes", async () => {
  fixture();
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const current = catalog([f.save]);
  const view = render(<PlanningPolicies app={app} catalog={current} />);
  view.rerender(
    <PlanningPolicies
      app={app}
      catalog={{ ...current, revisions: { ...current.revisions, security: 4 } }}
    />,
  );
  await act(async () =>
    finish(
      new Response(
        JSON.stringify({
          result: {
            policies: [both],
            collectionToken: token,
            nextAfterPolicyId: null,
          },
        }),
      ),
    ),
  );
  expect(screen.queryByRole("button", { name: "budget" })).toBeNull();
  expect(button("Refresh policies")).toBeEnabled();
  click("Refresh policies");
  expect(await screen.findByRole("button", { name: "budget" })).toBeEnabled();
});

it("keeps separate rule edits across catalogue navigation with a bounded 500-rule display", async () => {
  const many = {
    ...active,
    status: "Saved",
    active: false,
    definition: {
      ...definition,
      rules: Array.from({ length: 500 }, (_, index) => ({
        ...rule,
        ruleId: `rule-${index}`,
      })),
    },
  };
  const calls = fixture({ row: many });
  render(<PlanningPolicies app={app} catalog={catalog([f.save])} />);
  await open();
  click("Edit draft");
  expect(screen.getAllByRole("button", { name: /^Edit rule / })).toHaveLength(
    25,
  );
  const search = screen.getByRole("searchbox", { name: "Find a rule" });
  fireEvent.change(search, { target: { value: "rule-80" } });
  const edit = button("Edit rule rule-80");
  click("Edit rule rule-80");
  fireEvent.change(screen.getByLabelText("Priority"), {
    target: { value: "250" },
  });
  click("All rules");
  expect(search).toHaveValue("rule-80");
  expect(edit).toHaveFocus();
  fireEvent.change(search, { target: { value: "rule-0" } });
  click("Edit rule rule-0");
  fireEvent.change(
    screen.getByLabelText("Workflow duty IDs (comma-separated)"),
    { target: { value: "Forecast:correct" } },
  );
  click("Save draft");
  await waitFor(() => expect(effects(calls)).toHaveLength(1));
  const saved = effects(calls)[0].program.arguments
    .definition as typeof definition;
  expect(saved.rules).toHaveLength(500);
  expect(saved.rules[80]).toMatchObject({ ruleId: "rule-80", priority: 250 });
  expect(saved.rules[0]).toMatchObject({
    ruleId: "rule-0",
    workflowRoles: ["Forecast:correct"],
  });
  expect(saved.rules[79]).toEqual({ ...rule, ruleId: "rule-79" });
});

it("returns to the policy catalogue with its search and keyboard focus intact", async () => {
  fixture();
  render(<PlanningPolicies app={app} catalog={catalog([f.read])} />);
  const inspect = await screen.findByRole("button", { name: "budget" });
  const search = screen.getByRole("searchbox", {
    name: "Find a policy on this page",
  });
  fireEvent.change(search, { target: { value: "bud" } });
  fireEvent.click(inspect);
  await screen.findByRole("region", { name: "Policy details" });
  click("All policies");
  expect(search).toHaveValue("bud");
  expect(inspect).toHaveFocus();
});

it("returns to the current rule table when full-definition editing removes the selected rule", async () => {
  const row = {
    ...pending,
    definition: {
      ...definition,
      rules: [
        rule,
        { ...rule, ruleId: "second" },
        { ...rule, ruleId: "third" },
      ],
    },
  };
  fixture({ row });
  render(<PlanningPolicies app={app} catalog={catalog([f.save])} />);
  await open();
  click("Edit draft");
  click("Edit rule third");
  click("Edit full rule definitions");
  fireEvent.change(screen.getByLabelText("Rules JSON"), {
    target: { value: JSON.stringify([rule]) },
  });
  click("Use edited rules");
  expect(button("Edit rule sales")).toBeVisible();
  expect(screen.queryByRole("region", { name: "Editing rule 3" })).toBeNull();
  expect(screen.getByRole("searchbox", { name: "Find a rule" })).toHaveFocus();
  expect(button("Save draft")).toBeEnabled();
});
