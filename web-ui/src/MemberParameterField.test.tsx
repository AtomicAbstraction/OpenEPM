import { act, useState, type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, readProgram } from "./api";
import type { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import {
  MemberParameterField,
  type MemberParameterContext,
} from "./MemberParameterField";
import { ParameterFields, definitionParameterSchema } from "./ParameterFields";

type DialogProps = ComponentProps<typeof MemberSelectionDialog>;
vi.mock("./api", async (original) => ({
  ...(await original<typeof import("./api")>()),
  readProgram: vi.fn(),
}));
function memberPage(
  memberId: string,
  name = "Operating costs",
  changes: Record<string, unknown> = {},
) {
  return {
    dimensionId: "Account",
    metadataRevision: 7,
    selectionContextToken: "a".repeat(64),
    rows: [{ memberId, name, status: "Active", shortDescription: "" }],
    hasMore: false,
    nextCursor: null,
    ...changes,
  };
}
beforeEach(() => {
  vi.mocked(readProgram).mockImplementation(async (_scope, _fn, args) => {
    const memberId = (args.expression as { memberIds: string[] }).memberIds[0];
    return memberPage(
      memberId,
      memberId === "Revenue" ? "Subscription revenue" : "Operating costs",
    ) as never;
  });
});
afterEach(() => vi.resetAllMocks());
const dialogs = vi.hoisted(() => ({
  current: undefined as DialogProps | undefined,
}));
vi.mock("./member-selection/MemberSelectionDialog", () => ({
  MemberSelectionDialog: (props: DialogProps) => {
    dialogs.current = props;
    return (
      <div role="dialog" aria-label={props.request.title}>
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
    enabledCapabilities: [],
    functions: { "metadata.member.select": {} },
    revisions: {
      metadata: 7,
      policy: 3,
      security: 4,
      data: 9,
      commit: 12,
      schemaEpoch: 413,
    },
  },
  ownerKey: "rule-state-token",
};
const result = {
  dimensionId: "Account",
  metadataRevision: 7,
  include: { kind: "member" as const, memberId: "Revenue" },
  exclude: null,
  displaySummary: "Subscription revenue (Revenue)",
};
const props = {
  id: "target",
  name: "TargetAccount",
  dimensionId: "Account",
  value: "Costs",
  context,
};

it("uses the declared dimension without prefilling samples, preserves exact decimals, and retains manual entry and cancellation", async () => {
  function Form() {
    const [value, setValue] = useState(
      '{"Amount":"99999999999999999999.12345678"}',
    );
    return (
      <>
        <ParameterFields
          label="Run inputs"
          advancedLabel="Exact inputs"
          schema={definitionParameterSchema([
            { name: "Amount", type: "Amount" },
            {
              name: "TargetAccount",
              type: "Member",
              dimensionId: "Account",
              sample: "Costs",
            },
          ])}
          value={value}
          memberContext={context}
          onChange={setValue}
        />
        <output aria-label="Parameters">{value}</output>
      </>
    );
  }
  render(<Form />);
  expect(screen.getByLabelText("TargetAccount")).toHaveValue("");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Choose member for TargetAccount" }),
  );
  expect(dialogs.current?.request).toMatchObject({
    dimensionId: "Account",
    metadataRevision: 7,
    cardinality: { kind: "exactly-one" },
    initial: null,
    capability: { allowExplicitMembers: true, allowNamedMemberList: false },
  });
  expect(dialogs.current?.members).toEqual([]);
  act(() => dialogs.current!.onApply(result));
  expect(screen.getByLabelText("Parameters")).toHaveTextContent(
    '{"Amount":"99999999999999999999.12345678","TargetAccount":"Revenue"}',
  );
  expect(await screen.findByText("Subscription revenue")).toBeVisible();
  fireEvent.change(screen.getByLabelText("TargetAccount"), {
    target: { value: "Costs" },
  });
  expect(screen.queryByText("Subscription revenue")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Choose member for TargetAccount" }),
  );
  expect(dialogs.current?.request.initial).toEqual({
    kind: "member",
    memberId: "Costs",
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel chooser" }));
  expect(screen.getByLabelText("TargetAccount")).toHaveValue("Costs");
});

it("resolves an existing exact member ID with current pins and does not reread for disabled-state changes", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberParameterField {...props} onChange={onChange} />,
  );
  expect(await screen.findByText("Operating costs")).toBeVisible();
  expect(document.getElementById("target")).toHaveValue("Costs");
  expect(document.getElementById("target")).toHaveAccessibleDescription(
    "Operating costs",
  );
  expect(readProgram).toHaveBeenCalledExactlyOnceWith(
    { workspaceId: "ws", applicationId: "app" },
    "metadata.member.select",
    {
      dimensionId: "Account",
      expression: { kind: "explicit", memberIds: ["Costs"] },
      limit: 100,
      expectedMetadataRevision: 7,
      expectedPolicyRevision: 3,
      expectedSecurityRevision: 4,
      expectedSchemaEpoch: 413,
      selectionContext: {},
      view: "basic",
    },
    expect.any(AbortSignal),
  );
  rerender(<MemberParameterField {...props} disabled onChange={onChange} />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(readProgram).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});

it("refreshes a readable name only under the new metadata context", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberParameterField {...props} onChange={onChange} />,
  );
  await screen.findByText("Operating costs");
  const next = structuredClone(context);
  next.catalog.revisions.metadata = 8;
  vi.mocked(readProgram).mockResolvedValue(
    memberPage("Costs", "Current expense name", {
      metadataRevision: 8,
    }) as never,
  );
  rerender(
    <MemberParameterField {...props} context={next} onChange={onChange} />,
  );
  expect(screen.queryByText("Operating costs")).toBeNull();
  expect(await screen.findByText("Current expense name")).toBeVisible();
  expect(document.getElementById("target")).toHaveValue("Costs");
  expect(onChange).not.toHaveBeenCalled();
});

it("discards a late member name across actor changes and return to the original context", async () => {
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
  const { rerender } = render(
    <MemberParameterField {...props} onChange={vi.fn()} />,
  );
  await waitFor(() => expect(resolveOld).toBeTypeOf("function"));
  const next = structuredClone(context);
  next.catalog.applicationAccess.subjectId = "another-planner";
  rerender(
    <MemberParameterField {...props} context={next} onChange={vi.fn()} />,
  );
  expect(oldSignal?.aborted).toBe(true);
  await screen.findByText("Operating costs");
  vi.mocked(readProgram).mockResolvedValue(
    memberPage("Costs", "Newly authorized name") as never,
  );
  rerender(<MemberParameterField {...props} onChange={vi.fn()} />);
  await act(async () => resolveOld(memberPage("Costs", "Old private name")));
  expect(screen.queryByText("Old private name")).toBeNull();
  expect(await screen.findByText("Newly authorized name")).toBeVisible();
});

it.each([
  new ApiError(400, "MEMBER_LIST_MEMBER_UNAVAILABLE"),
  new ApiError(403, "METADATA_SELECTION_SCOPE_UNAVAILABLE"),
])(
  "preserves an unavailable typed member without revealing a prior name: %s",
  async (failure) => {
    vi.mocked(readProgram).mockRejectedValue(failure);
    const onChange = vi.fn();
    render(<MemberParameterField {...props} onChange={onChange} />);
    expect(
      await screen.findByText(
        "This member is unavailable with your current access. Choose another member.",
      ),
    ).toBeVisible();
    expect(document.getElementById("target")).toHaveValue("Costs");
    expect(screen.queryByText("Operating costs")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry member details" }),
    ).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("keeps a service failure separate from an unavailable member and retries without stealing later focus", async () => {
  vi.mocked(readProgram).mockRejectedValueOnce(
    new ApiError(503, "SERVICE_UNAVAILABLE"),
  );
  const onChange = vi.fn();
  render(
    <>
      <MemberParameterField {...props} onChange={onChange} />
      <button>Other input</button>
    </>,
  );
  const retry = await screen.findByRole("button", {
    name: "Retry member details",
  });
  expect(screen.getByRole("status")).toHaveTextContent(
    "Member details could not be read. Try again.",
  );
  retry.focus();
  fireEvent.click(retry);
  expect(document.getElementById("target")).toHaveFocus();
  expect(retry).toBeDisabled();
  screen.getByRole("button", { name: "Other input" }).focus();
  await screen.findByText("Operating costs");
  expect(screen.getByRole("button", { name: "Other input" })).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  {
    rows: [
      { memberId: "Other", name: "Unrelated private name", status: "Active" },
    ],
  },
  {
    rows: [
      { memberId: "Costs", name: "Unrelated private name", status: "Inactive" },
    ],
  },
  { dimensionId: "Entity" },
  { metadataRevision: 8 },
  { selectionContextToken: "invalid" },
  {
    rows: [
      { memberId: "Costs", name: "Costs", status: "Active" },
      { memberId: "Other", name: "Other", status: "Active" },
    ],
  },
])("rejects mismatched, stale and excess members: %j", async (changes) => {
  vi.mocked(readProgram).mockResolvedValue(
    memberPage("Costs", "Unrelated private name", changes) as never,
  );
  render(<MemberParameterField {...props} onChange={vi.fn()} />);
  await screen.findByRole("button", { name: "Retry member details" });
  expect(screen.queryByText("Unrelated private name")).toBeNull();
  expect(readProgram).toHaveBeenCalledTimes(1);
});

it("settles rapid manual IDs before reading, skips malformed drafts and withdraws names when browsing access is removed", async () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MemberParameterField {...props} onChange={onChange} />,
  );
  rerender(
    <MemberParameterField {...props} value="Revenue" onChange={onChange} />,
  );
  await screen.findByText("Subscription revenue");
  expect(readProgram).toHaveBeenCalledTimes(1);
  expect(vi.mocked(readProgram).mock.calls[0][2].expression).toEqual({
    kind: "explicit",
    memberIds: ["Revenue"],
  });
  rerender(
    <MemberParameterField
      {...props}
      value="unfinished / id"
      onChange={onChange}
    />,
  );
  expect(screen.queryByText("Subscription revenue")).toBeNull();
  const next = structuredClone(context);
  next.catalog.functions = {};
  rerender(
    <MemberParameterField {...props} context={next} onChange={onChange} />,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(readProgram).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});

it.each([
  "application",
  "actor",
  "security",
  "definition",
  "value",
  "disabled",
  "capability",
])(
  "withdraws the chooser on %s change and refuses its original callback",
  (changed) => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MemberParameterField {...props} onChange={onChange} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Choose member for TargetAccount" }),
    );
    const old = dialogs.current!.onApply;
    const next = structuredClone(context);
    if (changed === "application") next.app.applicationId = "other";
    if (changed === "actor") next.catalog.applicationAccess.subjectId = "other";
    if (changed === "security") next.catalog.revisions.security++;
    if (changed === "definition") next.ownerKey = "new-source";
    if (changed === "capability") next.catalog.functions = {};
    rerender(
      <MemberParameterField
        {...props}
        context={next}
        value={changed === "value" ? "Other" : props.value}
        disabled={changed === "disabled"}
        onChange={onChange}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => old(result));
    expect(onChange).not.toHaveBeenCalled();
    rerender(<MemberParameterField {...props} onChange={onChange} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => old(result));
    expect(onChange).not.toHaveBeenCalled();
  },
);

it("refuses callbacks from a cancelled chooser after another chooser opens", () => {
  const onChange = vi.fn();
  render(<MemberParameterField {...props} onChange={onChange} />);
  const trigger = screen.getByRole("button", {
    name: "Choose member for TargetAccount",
  });
  fireEvent.click(trigger);
  const old = dialogs.current!;
  fireEvent.click(screen.getByRole("button", { name: "Cancel chooser" }));
  fireEvent.click(trigger);
  act(() => old.onApply(result));
  act(() => old.onCancel());
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  act(() => dialogs.current!.onApply(result));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("Revenue");
});

it("does not infer a chooser from descriptive prose or offer browsing without the published capability", () => {
  const noRead = { ...context, catalog: { ...context.catalog, functions: {} } };
  const onChange = vi.fn();
  render(
    <ParameterFields
      label="Inputs"
      advancedLabel="Exact inputs"
      memberContext={noRead}
      value='{"Target":"Costs"}'
      schema={definitionParameterSchema([
        { name: "Target", type: "Member", dimensionId: "Account" },
      ])}
      onChange={onChange}
    />,
  );
  expect(screen.queryByRole("button", { name: /Choose member/ })).toBeNull();
  expect(screen.getByLabelText("Target")).toHaveValue("Costs");
  render(
    <ParameterFields
      label="Source inputs"
      advancedLabel="Exact source"
      memberContext={context}
      value="{}"
      schema={{
        type: "object",
        properties: {
          Description: {
            type: "string",
            description: "Member ID in dimension Account.",
          },
        },
      }}
      onChange={onChange}
    />,
  );
  expect(screen.queryByRole("button", { name: /Choose member/ })).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it("retains an invalid typed draft and rejects mismatched, multiple or dynamic selections", () => {
  const onChange = vi.fn();
  render(
    <MemberParameterField
      {...props}
      value="unfinished / id"
      onChange={onChange}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Choose member for TargetAccount" }),
  );
  expect(dialogs.current?.request.initial).toBeNull();
  for (const bad of [
    { ...result, dimensionId: "Entity" },
    { ...result, metadataRevision: 8 },
    {
      ...result,
      include: { kind: "members" as const, memberIds: ["Revenue", "Costs"] },
    },
    { ...result, exclude: { kind: "member" as const, memberId: "Costs" } },
  ])
    act(() => dialogs.current!.onApply(bad));
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel chooser" }));
  expect(document.getElementById("target")).toHaveValue("unfinished / id");
});

it("uses the enclosing member-list dimension only when supplied by its current definition", () => {
  const declaration = [{ name: "Anchor", type: "Member", required: true }];
  expect(definitionParameterSchema(declaration, "Entity")).toMatchObject({
    properties: { Anchor: { type: "string", nativeMemberDimension: "Entity" } },
  });
  expect(definitionParameterSchema(declaration)).toMatchObject({
    properties: { Anchor: { type: "string" } },
  });
  expect(
    (
      definitionParameterSchema(declaration)?.properties as Record<
        string,
        Record<string, unknown>
      >
    ).Anchor,
  ).not.toHaveProperty("nativeMemberDimension");
  expect(
    definitionParameterSchema(
      [{ ...declaration[0], dimensionId: "Account" }],
      "Entity",
    ),
  ).toMatchObject({
    properties: { Anchor: { nativeMemberDimension: "Account" } },
  });
});
