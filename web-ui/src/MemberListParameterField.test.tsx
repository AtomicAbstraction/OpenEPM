import { act, useState, type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, readProgram } from "./api";
import type { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import { MemberListParameterField } from "./MemberListParameterField";
import {
  ParameterFields,
  definitionParameterSchema,
  parameterInputError,
} from "./ParameterFields";
import type { MemberParameterContext } from "./parameter-selection";

type DialogProps = ComponentProps<typeof MemberSelectionDialog>;
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  readProgram: vi.fn(),
}));
function listDetail(
  listId = "operating",
  changes: Record<string, unknown> = {},
) {
  return {
    listId,
    name: "Operating accounts",
    dimensionId: "Account",
    status: "Active",
    stateToken: "a".repeat(64),
    canonicalDigest: "b".repeat(64),
    definition: {},
    currentMetadataRevision: 7,
    policyRevision: 2,
    ...changes,
  };
}
beforeEach(() => {
  vi.mocked(readProgram).mockImplementation(
    async (_scope, _fn, args) => listDetail(String(args.listId)) as never,
  );
});
afterEach(() => vi.resetAllMocks());
const dialogs = vi.hoisted(() => ({
  current: undefined as DialogProps | undefined,
}));
vi.mock("./member-selection/MemberSelectionDialog", () => ({
  MemberSelectionDialog: (props: DialogProps) => {
    dialogs.current = props;
    return (
      <div role="dialog">
        <button onClick={props.onCancel}>Cancel chooser</button>
      </div>
    );
  },
}));
const context: MemberParameterContext = {
  app: {
    workspaceId: "ws",
    applicationId: "app",
    name: "Plan",
    status: "Active",
  },
  catalog: {
    applicationAccess: {
      issuer: "issuer",
      subjectId: "planner",
      role: "Editor",
      workspaceAdministrator: false,
    },
    accessContext: "access",
    enabledCapabilities: [],
    functions: {
      "metadata.member_list.list": {},
      "metadata.member_list.read": {},
    },
    revisions: { metadata: 7, security: 3, policy: 2, commit: 9, data: 4 },
  },
  ownerKey: "rule-state",
};
const result = {
  dimensionId: "Account",
  metadataRevision: 7,
  include: {
    kind: "member_list" as const,
    listId: "operating",
    parameters: { Target: "Revenue", Enabled: false },
  },
  exclude: null,
  displaySummary: "Operating accounts · Target Revenue · Enabled False",
};
const props = {
  id: "accounts",
  name: "Accounts",
  dimensionId: "Account",
  context,
  value: { listId: "old", parameters: {} },
  children: <span>Exact binding fields</span>,
};

it("keeps manual repair open while an invalid list ID becomes valid", () => {
  function Form() {
    const [value, setValue] = useState(
      '{"Accounts":{"listId":"","parameters":{}}}',
    );
    return (
      <ParameterFields
        label="Inputs"
        advancedLabel="Exact inputs"
        value={value}
        schema={definitionParameterSchema([
          { name: "Accounts", type: "MemberList", dimensionId: "Account" },
        ])}
        memberContext={context}
        onChange={setValue}
      />
    );
  }
  render(<Form />);
  const input = screen.getByLabelText("Accounts.listId");
  expect(input.closest("details")).toHaveAttribute("open");
  input.focus();
  fireEvent.change(input, { target: { value: "operating" } });
  expect(input.closest("details")).toHaveAttribute("open");
  expect(input).toHaveFocus();
});

it("chooses a saved list with exact typed bindings without inserting sample members or changing other inputs", async () => {
  function Form() {
    const [value, setValue] = useState(
      '{"Amount":"99999999999999999999.12345678"}',
    );
    return (
      <>
        <ParameterFields
          label="Inputs"
          advancedLabel="Exact inputs"
          value={value}
          schema={definitionParameterSchema([
            { name: "Amount", type: "Amount" },
            {
              name: "Accounts",
              type: "MemberList",
              dimensionId: "Account",
              sample: ["Sample"],
            },
          ])}
          memberContext={context}
          onChange={setValue}
        />
        <output aria-label="Submitted">{value}</output>
      </>
    );
  }
  render(<Form />);
  expect(screen.getByText("No member list selected")).toBeVisible();
  expect(screen.getByLabelText("Accounts.listId")).not.toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "Choose member list for Accounts" }),
  );
  expect(dialogs.current!.request).toMatchObject({
    title: "Choose Accounts member list",
    dimensionId: "Account",
    initial: null,
    cardinality: { kind: "zero-or-more" },
    capability: {
      allowExplicitMembers: false,
      allowNativeBrowse: false,
      allowNamedMemberList: true,
      allowHierarchySelector: false,
      allowInlineExpression: false,
      allowExclusion: false,
    },
  });
  act(() => dialogs.current!.onApply(result));
  expect(JSON.parse(screen.getByLabelText("Submitted").textContent!)).toEqual({
    Amount: "99999999999999999999.12345678",
    Accounts: {
      listId: "operating",
      parameters: { Target: "Revenue", Enabled: false },
    },
  });
  expect(
    await screen.findByText(
      "Operating accounts · Enabled: False · Target: “Revenue”",
    ),
  ).toBeVisible();
  fireEvent.click(screen.getByText("List ID and parameters"));
  fireEvent.change(screen.getByLabelText("Accounts.listId"), {
    target: { value: "manual" },
  });
  expect(
    screen.queryByText(
      "Operating accounts · Enabled: False · Target: “Revenue”",
    ),
  ).toBeNull();
  expect(
    JSON.parse(screen.getByLabelText("Submitted").textContent!).Accounts,
  ).toEqual({
    listId: "manual",
    parameters: { Target: "Revenue", Enabled: false },
  });
});

it("resolves a retained binding and updates exact parameter text without another definition read", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberListParameterField {...props} onChange={onChange} />,
  );
  expect(await screen.findByText("Operating accounts")).toBeVisible();
  expect(readProgram).toHaveBeenCalledExactlyOnceWith(
    { workspaceId: "ws", applicationId: "app" },
    "metadata.member_list.read",
    { listId: "old" },
    expect.any(AbortSignal),
  );
  rerender(
    <MemberListParameterField
      {...props}
      disabled
      value={{
        listId: "old",
        parameters: {
          Amount: "99999999999999999999.12345678",
          Enabled: false,
        },
      }}
      onChange={onChange}
    />,
  );
  expect(
    screen.getByText(
      "Operating accounts · Amount: “99999999999999999999.12345678” · Enabled: False",
    ),
  ).toBeVisible();
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(readProgram).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});

it("replaces a previous name with the current inactive selection after context refresh, without changing input", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberListParameterField {...props} onChange={onChange} />,
  );
  await screen.findByText("Operating accounts");
  const next = structuredClone(context);
  next.catalog.revisions.metadata = 8;
  vi.mocked(readProgram).mockResolvedValue(
    listDetail("old", {
      name: "Operating accounts revised",
      currentMetadataRevision: 8,
      status: "Inactive",
      active: false,
    }) as never,
  );
  rerender(
    <MemberListParameterField {...props} context={next} onChange={onChange} />,
  );
  expect(screen.queryByText("Operating accounts")).toBeNull();
  expect(await screen.findByText("Operating accounts revised")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent(
    "This member list is inactive. Choose an active member list.",
  );
  const choose = screen.getByRole("button", {
    name: "Choose member list for Accounts",
  });
  expect(choose).toHaveAttribute("aria-invalid", "true");
  expect(choose).toHaveAccessibleDescription(
    "This member list is inactive. Choose an active member list.",
  );
  expect(onChange).not.toHaveBeenCalled();
});

it("aborts and discards late detail reads across list and authority changes, including return to an earlier context", async () => {
  let resolveOld!: (value: unknown) => void;
  let oldSignal: AbortSignal | undefined;
  vi.mocked(readProgram).mockImplementationOnce(
    (_scope, _fn, _args, signal) => {
      oldSignal = signal;
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    },
  );
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberListParameterField {...props} onChange={onChange} />,
  );
  await waitFor(() => expect(resolveOld).toBeTypeOf("function"));
  const next = structuredClone(context);
  next.catalog.applicationAccess.subjectId = "another-planner";
  vi.mocked(readProgram).mockResolvedValue(
    listDetail("new", { name: "Current selection" }) as never,
  );
  rerender(
    <MemberListParameterField
      {...props}
      context={next}
      value={{ listId: "new", parameters: {} }}
      onChange={onChange}
    />,
  );
  expect(oldSignal?.aborted).toBe(true);
  await screen.findByText("Current selection");
  vi.mocked(readProgram).mockResolvedValue(
    listDetail("old", { name: "Newly authorized name" }) as never,
  );
  rerender(<MemberListParameterField {...props} onChange={onChange} />);
  await act(async () =>
    resolveOld(listDetail("old", { name: "Old private name" })),
  );
  expect(screen.queryByText("Old private name")).toBeNull();
  expect(await screen.findByText("Newly authorized name")).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  new ApiError(404, "MEMBER_LIST_NOT_FOUND"),
  new ApiError(403, "ACCESS_DENIED"),
])(
  "does not retain a name when a current read is unavailable: %s",
  async (failure) => {
    const onChange = vi.fn();
    vi.mocked(readProgram).mockRejectedValue(failure);
    render(<MemberListParameterField {...props} onChange={onChange} />);
    expect(
      await screen.findByText(
        "This member list is unavailable with your current access. Choose another member list.",
      ),
    ).toBeVisible();
    expect(screen.queryByText("Operating accounts")).toBeNull();
    expect(screen.getByText("old")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Retry list details" }),
    ).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("retries a temporary read failure without replacing the binding or moving focus", async () => {
  const onChange = vi.fn();
  vi.mocked(readProgram).mockRejectedValueOnce(
    new ApiError(503, "SERVICE_UNAVAILABLE"),
  );
  render(<MemberListParameterField {...props} onChange={onChange} />);
  const choose = screen.getByRole("button", {
    name: "Choose member list for Accounts",
  });
  choose.focus();
  const retry = await screen.findByRole("button", {
    name: "Retry list details",
  });
  expect(choose).toHaveFocus();
  expect(choose).not.toHaveAttribute("aria-invalid");
  retry.focus();
  fireEvent.click(retry);
  expect(retry).toBeDisabled();
  expect(await screen.findByText("Operating accounts")).toBeVisible();
  expect(choose).toHaveFocus();
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  { listId: "different" },
  { currentMetadataRevision: 8 },
  { policyRevision: 4 },
  { stateToken: "invalid" },
])(
  "rejects mismatched detail without exposing its name: %j",
  async (changes) => {
    vi.mocked(readProgram).mockResolvedValue(
      listDetail("old", { ...changes, name: "Mismatched name" }) as never,
    );
    render(<MemberListParameterField {...props} onChange={vi.fn()} />);
    await screen.findByRole("button", { name: "Retry list details" });
    expect(screen.queryByText("Mismatched name")).toBeNull();
  },
);

it("debounces rapid manual IDs and does not read malformed bindings or unavailable capabilities", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberListParameterField {...props} onChange={onChange} />,
  );
  rerender(
    <MemberListParameterField
      {...props}
      value={{ listId: "new", parameters: {} }}
      onChange={onChange}
    />,
  );
  await screen.findByText("Operating accounts");
  expect(vi.mocked(readProgram).mock.calls.map((call) => call[2])).toEqual([
    { listId: "new" },
  ]);
  rerender(
    <MemberListParameterField
      {...props}
      value={{ listId: "bad id", parameters: {} }}
      onChange={onChange}
    />,
  );
  rerender(
    <MemberListParameterField
      {...props}
      context={{ ...context, catalog: { ...context.catalog, functions: {} } }}
      onChange={onChange}
    />,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(readProgram).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  "application",
  "authority",
  "actor",
  "definition",
  "metadata",
  "capability",
  "disabled",
  "value",
])(
  "rejects an old list chooser after %s changes, including return to the original context",
  (change) => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MemberListParameterField {...props} onChange={onChange} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Choose member list for Accounts" }),
    );
    const old = dialogs.current!;
    const next = structuredClone(context);
    if (change === "application") next.app.applicationId = "other";
    if (change === "authority") next.catalog.accessContext = "other";
    if (change === "actor") next.catalog.applicationAccess.subjectId = "other";
    if (change === "definition") next.ownerKey = "other";
    if (change === "metadata") next.catalog.revisions.metadata++;
    if (change === "capability") next.catalog.functions = {};
    rerender(
      <MemberListParameterField
        {...props}
        context={next}
        disabled={change === "disabled"}
        value={
          change === "value" ? { listId: "new", parameters: {} } : props.value
        }
        onChange={onChange}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => old.onApply(result));
    rerender(<MemberListParameterField {...props} onChange={onChange} />);
    act(() => old.onApply(result));
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("keeps a cancelled binding intact and refuses non-list or mismatched results", () => {
  const onChange = vi.fn();
  render(<MemberListParameterField {...props} onChange={onChange} />);
  const open = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Choose member list for Accounts" }),
    );
  open();
  const old = dialogs.current!;
  fireEvent.click(screen.getByRole("button", { name: "Cancel chooser" }));
  open();
  act(() => old.onApply(result));
  act(() => old.onCancel());
  expect(screen.getByRole("dialog")).toBeVisible();
  for (const bad of [
    { ...result, dimensionId: "Entity" },
    { ...result, metadataRevision: 8 },
    { ...result, exclude: { kind: "member" as const, memberId: "Revenue" } },
    {
      ...result,
      include: { kind: "members" as const, memberIds: ["Revenue"] },
    },
    { ...result, include: { ...result.include, parameters: { Amount: 0.1 } } },
  ])
    act(() => dialogs.current!.onApply(bad));
  expect(onChange).not.toHaveBeenCalled();
  act(() =>
    dialogs.current!.onApply({
      ...result,
      include: { ...result.include, parameters: {} },
    }),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    listId: "operating",
    parameters: {},
  });
});

it("retains raw repair without list discovery rights and exposes invalid bindings", () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberListParameterField
      {...props}
      context={{
        ...context,
        catalog: {
          ...context.catalog,
          functions: { "metadata.member_list.list": {} },
        },
      }}
      onChange={onChange}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByText("Exact binding fields")).toBeVisible();
  rerender(
    <MemberListParameterField
      {...props}
      value={{ listId: "old", parameters: { Amount: 0.1 } }}
      onChange={onChange}
    />,
  );
  expect(screen.getByText("Exact binding fields")).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
  const schema = definitionParameterSchema([
    { name: "Accounts", type: "MemberList", dimensionId: "Account" },
  ]);
  expect(
    parameterInputError(
      JSON.stringify({
        Accounts: { listId: "old", parameters: {}, version: 3 },
      }),
      schema,
    ),
  ).toContain("version: not declared");
});
