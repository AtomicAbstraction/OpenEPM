import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  MetadataMemberGrid,
  metadataAttributeValue,
} from "./MetadataMemberGrid";
import {
  attributeDraftValidationError,
  compareExactDecimals,
} from "./attribute-value";
import { ViewMemoryProvider } from "./view-memory";
import {
  metadataMutationResponse,
  operationAdmissionResponse,
  findLoadedGridCell,
  memberValueReadResponse,
} from "./test-setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function attributeMutationResponse(body: Record<string, any>) {
  const functionName = body.program.function;
  return Response.json({
    languageVersion: 2,
    function: functionName,
    result: {
      function: functionName,
      operationId: body.idempotencyKey,
      metadataRevision: body.program.arguments.expectedMetadataRevision + 1,
      committedRevision: 100,
      duplicate: false,
      payloadDigest: "b".repeat(64),
      impactDigest: "c".repeat(64),
      [functionName === "metadata.attribute-values.patch"
        ? "contentDigest"
        : "stateToken"]: "d".repeat(64),
    },
  });
}

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Cube",
  status: "Active",
};

const catalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    issuer: "https://issuer",
    subjectId: "administrator",
  },
  enabledCapabilities: [],
  functions: {
    "metadata.attribute-definition.list": {},
    "metadata.attribute-value.set": {},
    "metadata.member.list": {},
  },
  revisions: { metadata: 46, data: 1, policy: 1, security: 1, commit: 1 },
};
const noMemberReadCatalog = {
  ...catalog,
  functions: Object.fromEntries(
    Object.entries(catalog.functions).filter(
      ([name]) => name !== "metadata.member.list",
    ),
  ),
};

it("selects the same exact member from either part of its combined identity", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          rows: [],
          metadataRevision: 46,
          nextAfterAttributeId: null,
        },
      }),
    ),
  );
  const onSelectedMember = vi.fn();
  render(
    <MetadataMemberGrid
      app={app}
      catalog={catalog}
      mode="members"
      dimensionId="Account"
      metadataRevision={46}
      relationships={[]}
      members={[
        { member_id: "EU_Revenue", name: "European revenue", status: "Active" },
        { member_id: "Costs", name: "Costs", status: "Active" },
      ]}
      selectedMemberId="EU_Revenue"
      onSelectedMember={onSelectedMember}
      onChanged={async () => undefined}
    />,
  );
  const action = await screen.findByRole("button", {
    name: "Select member European revenue (EU_Revenue)",
  });
  expect(action).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(within(action).getByText("EU_Revenue"));
  expect(onSelectedMember.mock.calls).toEqual([["EU_Revenue"]]);
  onSelectedMember.mockClear();
  fireEvent.click(within(action).getByText("European revenue"));
  expect(onSelectedMember.mock.calls).toEqual([["EU_Revenue"]]);
  const sameName = screen.getByRole("button", {
    name: "Select member Costs (Costs)",
  });
  expect(sameName).toHaveTextContent(/^Costs$/);
  fireEvent.click(sameName);
  expect(onSelectedMember.mock.calls).toEqual([["EU_Revenue"], ["Costs"]]);
});

function pendingMemberValueReads(revision: () => number = () => 46) {
  const reads: Array<{
    args: Record<string, any>;
    signal: AbortSignal | null | undefined;
    resolve: (response: Response) => void;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.member.list")
        return new Promise<Response>((resolve) =>
          reads.push({
            args: program.arguments,
            signal: init?.signal,
            resolve,
          }),
        );
      if (program.function === "metadata.attribute-definition.list")
        return Response.json({
          result: {
            rows:
              program.arguments.scope === "Member"
                ? [
                    {
                      attribute_id: "Code",
                      display_name: "Code",
                      value_type: "Text",
                      validation_constraints: {},
                      status: "Active",
                      state_token: "d".repeat(64),
                    },
                  ]
                : [],
            metadataRevision: revision(),
            readContext: (revision() === 46 ? "a" : "b").repeat(64),
            nextAfterAttributeId: null,
          },
        });
      throw new Error(`Unexpected page-value request: ${program.function}`);
    }),
  );
  return reads;
}

const pageValueCatalog = {
  ...catalog,
  metadataReadContext: "a".repeat(64),
  functions: { ...catalog.functions, "metadata.member.list": {} },
};

it("never copies or edits an unloaded member attribute as an empty value", async () => {
  const reads = pendingMemberValueReads();
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={pageValueCatalog}
      mode="members"
      members={[{ member_id: "Sales", name: "Sales", status: "Active" }]}
    />,
  );
  const cell = await screen.findByLabelText("Code for Sales");
  const setData = vi.fn();
  fireEvent.copy(cell, { clipboardData: { setData } });
  expect(setData).not.toHaveBeenCalled();
  fireEvent.click(cell);
  expect(screen.queryByLabelText("Typed value")).not.toBeInTheDocument();
  await waitFor(() => expect(reads).toHaveLength(1));
  expect(reads[0].args).toMatchObject({
    dimension: "Account",
    memberIds: ["Sales"],
    expectedMetadataRevision: 46,
  });
  await act(async () =>
    reads[0].resolve(
      Response.json({
        result: {
          dimensionId: "Account",
          rows: [
            {
              member_id: "Sales",
              name: "Sales",
              status: "Active",
              custom_values: { Code: "Saved code" },
            },
          ],
          metadataRevision: 46,
          readContext: "a".repeat(64),
          nextAfterMemberId: null,
        },
      }),
    ),
  );
  await waitFor(() => expect(cell).toHaveTextContent("Saved code"));
  fireEvent.copy(cell, { clipboardData: { setData } });
  expect(setData).toHaveBeenCalledWith("text/plain", "Saved code\n");
  fireEvent.click(cell);
  expect(screen.getByLabelText("Typed value")).toHaveValue("Saved code");
});

it("keeps the current page when an abandoned value read completes later", async () => {
  const reads = pendingMemberValueReads();
  const members = Array.from({ length: 51 }, (_, i) => ({
    member_id: `M${String(i).padStart(3, "0")}`,
    name: `Member ${i}`,
    status: "Active",
  }));
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={pageValueCatalog}
      mode="members"
      members={members}
    />,
  );
  await screen.findByLabelText("Code for Member 0");
  await waitFor(() => expect(reads).toHaveLength(1));
  expect(reads[0].args.memberIds).toEqual(
    members.slice(0, 50).map((m) => m.member_id),
  );
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads[0].signal?.aborted).toBe(true);
  expect(reads[1].args.memberIds).toEqual(["M050"]);
  await act(async () =>
    reads[1].resolve(
      Response.json({
        result: {
          dimensionId: "Account",
          rows: [{ ...members[50], custom_values: { Code: "Current page" } }],
          metadataRevision: 46,
          readContext: "a".repeat(64),
          nextAfterMemberId: null,
        },
      }),
    ),
  );
  const current = await screen.findByLabelText("Code for Member 50");
  await waitFor(() => expect(current).toHaveTextContent("Current page"));
  await act(async () =>
    reads[0].resolve(
      Response.json({
        result: {
          dimensionId: "Account",
          rows: members
            .slice(0, 50)
            .map((m) => ({ ...m, custom_values: { Code: "Abandoned page" } })),
          metadataRevision: 46,
          readContext: "a".repeat(64),
          nextAfterMemberId: null,
        },
      }),
    ),
  );
  expect(current).toHaveTextContent("Current page");
  expect(screen.queryByText("Abandoned page")).not.toBeInTheDocument();
});

it.each(["application", "dimension", "authority"] as const)(
  "rejects late page values after changing the %s owner",
  async (change) => {
    const reads = pendingMemberValueReads();
    const members = [{ member_id: "Sales", name: "Sales", status: "Active" }];
    const properties = {
      ...replayProps,
      members,
      catalog: pageValueCatalog,
      mode: "members" as const,
    };
    const { rerender } = render(<MetadataMemberGrid {...properties} />);
    await waitFor(() => expect(reads).toHaveLength(1));
    const dimensionId = change === "dimension" ? "Entity" : "Account";
    rerender(
      <MetadataMemberGrid
        {...properties}
        app={
          change === "application"
            ? { ...app, applicationId: "other-application" }
            : app
        }
        dimensionId={dimensionId}
        catalog={
          change === "authority"
            ? {
                ...pageValueCatalog,
                applicationAccess: {
                  ...pageValueCatalog.applicationAccess,
                  subjectId: "another-reader",
                },
              }
            : pageValueCatalog
        }
      />,
    );
    await waitFor(() => expect(reads).toHaveLength(2));
    expect(reads[0].signal?.aborted).toBe(true);
    expect(reads[1].args).toMatchObject({
      dimension: dimensionId,
      memberIds: ["Sales"],
      expectedMetadataRevision: 46,
    });
    const response = (dimensionId: string, value: string) =>
      Response.json({
        result: {
          dimensionId,
          rows: [{ ...members[0], custom_values: { Code: value } }],
          metadataRevision: 46,
          readContext: "a".repeat(64),
          nextAfterMemberId: null,
        },
      });
    await act(async () =>
      reads[1].resolve(response(dimensionId, "Current saved value")),
    );
    const cell = await findLoadedGridCell("Code for Sales");
    expect(cell).toHaveTextContent("Current saved value");
    await act(async () =>
      reads[0].resolve(response("Account", "Previous private value")),
    );
    expect(cell).toHaveTextContent("Current saved value");
    expect(
      screen.queryByText("Previous private value"),
    ).not.toBeInTheDocument();
    const copied = vi.fn();
    fireEvent.copy(cell, { clipboardData: { setData: copied } });
    expect(copied).toHaveBeenCalledWith("text/plain", "Current saved value\n");
  },
);

it("reviews off-page proposals without publishing a partial or wrong-context baseline", async () => {
  let revision = 46;
  const reads = pendingMemberValueReads(() => revision);
  const members = Array.from({ length: 51 }, (_, i) => ({
    member_id: `M${String(i).padStart(3, "0")}`,
    name: `Member ${i}`,
    status: "Active",
  }));
  const currentCatalog = () => ({
    ...pageValueCatalog,
    metadataReadContext: (revision === 46 ? "a" : "b").repeat(64),
    revisions: { ...pageValueCatalog.revisions, metadata: revision },
    functions: {
      ...pageValueCatalog.functions,
      "metadata.attribute-values.patch": {},
    },
  });
  const props = () => ({
    ...replayProps,
    mode: "members" as const,
    catalog: currentCatalog(),
    members,
    metadataRevision: revision,
  });
  const view = render(<MetadataMemberGrid {...props()} />);
  const respond = async (
    index: number,
    prefix: string,
    context = revision === 46 ? "a" : "b",
  ) => {
    await act(async () =>
      reads[index].resolve(
        Response.json({
          result: {
            dimensionId: "Account",
            metadataRevision: revision,
            readContext: context.repeat(64),
            nextAfterMemberId: null,
            rows: reads[index].args.memberIds.map((id: string) => ({
              ...members.find((m) => m.member_id === id)!,
              custom_values: { Code: `${prefix} ${Number(id.slice(1))}` },
            })),
          },
        }),
      ),
    );
  };
  await waitFor(() => expect(reads).toHaveLength(1));
  await respond(0, "Original");
  const first = await screen.findByLabelText("Code for Member 0");
  await waitFor(() => expect(first).toHaveTextContent("Original 0"));
  fireEvent.paste(first, {
    clipboardData: {
      getData: () =>
        Array.from({ length: 50 }, (_, i) => `Proposal ${i}`).join("\n") + "\n",
    },
  });
  const proposals = screen.getByRole("table", {
    name: "Pending member attribute changes",
  });
  expect(within(proposals).getAllByRole("row")).toHaveLength(51);
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  await waitFor(() => expect(reads).toHaveLength(2));
  await respond(1, "Original");
  const last = await screen.findByLabelText("Code for Member 50");
  await waitFor(() => expect(last).toHaveTextContent("Original 50"));
  fireEvent.paste(last, { clipboardData: { getData: () => "Proposal 50\n" } });
  expect(within(proposals).getAllByRole("row")).toHaveLength(52);

  revision = 47;
  view.rerender(<MetadataMemberGrid {...props()} />);
  await waitFor(() => expect(reads).toHaveLength(3));
  await respond(2, "Current");
  const review = screen.getByRole("button", { name: "Review current values" });
  await waitFor(() => expect(review).toBeEnabled());
  fireEvent.click(review);
  await waitFor(() => expect(reads).toHaveLength(4));
  expect(reads[3].args.memberIds).toEqual(
    members.slice(0, 50).map((m) => m.member_id),
  );
  expect(reads[3].args.expectedMetadataRevision).toBe(47);
  await respond(3, "Current");
  await waitFor(() => expect(reads).toHaveLength(5));
  expect(reads[4].args.memberIds).toEqual(["M050"]);
  expect(proposals).toHaveTextContent("Original 0");
  expect(proposals).not.toHaveTextContent("Current 0");
  await respond(4, "Current", "a");
  await screen.findByText(/member values do not match the current model/);
  expect(proposals).toHaveTextContent("Original 0");
  expect(proposals).toHaveTextContent("Original 50");
  expect(proposals).toHaveTextContent("Proposal 0");
  expect(proposals).toHaveTextContent("Proposal 50");
  expect(proposals).not.toHaveTextContent("Current 0");

  fireEvent.click(review);
  await waitFor(() => expect(reads).toHaveLength(6));
  await respond(5, "Current");
  await waitFor(() => expect(reads).toHaveLength(7));
  await respond(6, "Current");
  await waitFor(() => expect(proposals).toHaveTextContent("Current 0"));
  expect(proposals).toHaveTextContent("Current 50");
  expect(proposals).toHaveTextContent("Proposal 0");
  expect(proposals).toHaveTextContent("Proposal 50");
  expect(within(proposals).getAllByRole("row")).toHaveLength(52);
  expect(
    screen.getByRole("button", { name: "Apply changes atomically" }),
  ).toBeEnabled();
});

it("blocks another write when a current page read detects changed model context", async () => {
  const reads = pendingMemberValueReads();
  const members = [{ member_id: "Sales", name: "Sales", status: "Active" }];
  const refresh = vi.fn(async () => {
    throw new Error("Model read unavailable");
  });
  const props = {
    ...replayProps,
    mode: "members" as const,
    members,
    onChanged: refresh,
    catalog: {
      ...pageValueCatalog,
      functions: {
        ...pageValueCatalog.functions,
        "metadata.attribute-values.patch": {},
      },
    },
  };
  const view = render(<MetadataMemberGrid {...props} />);
  await waitFor(() => expect(reads).toHaveLength(1));
  const reply = (context: string) =>
    Response.json({
      result: {
        dimensionId: "Account",
        metadataRevision: 46,
        readContext: context.repeat(64),
        nextAfterMemberId: null,
        rows: [{ ...members[0], custom_values: { Code: "Original" } }],
      },
    });
  await act(async () => reads[0].resolve(reply("a")));
  const cell = await screen.findByLabelText("Code for Sales");
  await waitFor(() => expect(cell).toHaveTextContent("Original"));
  fireEvent.click(cell);
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "Proposal" },
  });
  const apply = screen.getByRole("button", {
    name: "Apply changes atomically",
  });
  expect(apply).toBeEnabled();
  view.rerender(<MetadataMemberGrid {...props} members={[...members]} />);
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(fireEvent.copy(screen.getByLabelText("Typed value"))).toBe(true);
  await act(async () => reads[1].resolve(reply("b")));
  await screen.findByText(/member values do not match the current model/);
  expect(apply).toBeDisabled();
  fireEvent.click(apply);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => String(url) === "/api/operation-admission"),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Read current model" }));
  await screen.findByText(
    "Unable to read the current member values. Try loading them again.",
  );
  expect(refresh).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("table", { name: "Pending member attribute changes" }),
  ).toHaveTextContent("Proposal");
});

it("preserves exact display semantics for typed custom values", () => {
  expect(metadataAttributeValue(undefined, "Text")).toBe("");
  expect(metadataAttributeValue(false, "Boolean")).toBe("False");
  expect(metadataAttributeValue("1.25000000", "Decimal")).toBe("1.25000000");
});

it("validates exact decimal and constrained text drafts without floating-point coercion", () => {
  expect(
    compareExactDecimals("99999999999999999999.0001", "99999999999999999999"),
  ).toBe(1);
  expect(compareExactDecimals("-2.10", "-2.1")).toBe(0);
  expect(compareExactDecimals("-100000000000000000000", "-9")).toBe(-1);
  const decimal = {
    attribute_id: "Rate",
    display_name: "Rate",
    value_type: "Decimal" as const,
    validation_constraints: { minimum: "0.0001", maximum: "2.5" },
    status: "Active" as const,
    state_token: "d".repeat(64),
  };
  expect(attributeDraftValidationError(decimal, "1e-3")).toBe(
    "Enter an exact decimal without exponent notation.",
  );
  expect(attributeDraftValidationError(decimal, "0.00001")).toBe(
    "Rate must be at least 0.0001.",
  );
  expect(attributeDraftValidationError(decimal, "2.50000001")).toBe(
    "Rate must be at most 2.5.",
  );
  expect(attributeDraftValidationError(decimal, "2.5000")).toBeNull();
  expect(
    attributeDraftValidationError(
      {
        ...decimal,
        display_name: "Region code",
        value_type: "Text",
        validation_constraints: {
          maximumLength: 5,
          allowedValues: ["North", "South"],
        },
      },
      "Other",
    ),
  ).toBe("Choose an allowed Region code value.");
});

it("blocks review of an invalid exact decimal in the inline grid", async () => {
  const members = [
    {
      member_id: "Sales",
      name: "Sales",
      status: "Active",
      custom_values: { Rate: "1.25" },
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, members, 46);
      return new Response(
        JSON.stringify({
          result: {
            rows:
              body.program.arguments.scope === "Member"
                ? [
                    {
                      attribute_id: "Rate",
                      display_name: "Rate",
                      value_type: "Decimal",
                      validation_constraints: { minimum: "0", maximum: "2.5" },
                      status: "Active",
                      state_token: "d".repeat(64),
                    },
                  ]
                : [],
            hasMore: false,
            nextAfterAttributeId: null,
            metadataRevision: 46,
          },
        }),
      );
    }),
  );
  render(
    <MetadataMemberGrid
      {...replayProps}
      members={members.map(({ custom_values: _values, ...base }) => base)}
      mode="members"
    />,
  );
  fireEvent.click(await findLoadedGridCell("Rate for Sales"));
  const input = screen.getByLabelText("Typed value");
  fireEvent.change(input, { target: { value: "2.5001" } });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Rate must be at most 2.5.",
  );
  expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
});

it("renders governed custom columns and submits one reviewed typed edit", async () => {
  const members = [
    {
      member_id: "Sales",
      name: "Sales",
      status: "Active",
      custom_values: { ExternalCode: "FINANCE" },
    },
  ];
  const calls: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("b");
      const body = JSON.parse(String(init?.body)) as {
        program: { function: string; arguments: Record<string, any> };
      };
      calls.push(body);
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, members, 46);
      if (body.program.function === "metadata.attribute-definition.list") {
        const isRelationship = body.program.arguments.scope === "Relationship";
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  attribute_id: isRelationship
                    ? "PlacementCode"
                    : "ExternalCode",
                  display_name: isRelationship
                    ? "Placement Code"
                    : "External Code",
                  value_type: "Text",
                  validation_constraints: {},
                  status: "Active",
                  state_token: "a".repeat(64),
                },
              ],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return attributeMutationResponse(body);
    }),
  );
  const changed = vi.fn(async () => undefined);
  render(
    <MetadataMemberGrid
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={members.map(({ custom_values: _values, ...base }) => base)}
      relationships={[
        {
          relationship_id: "sales-total",
          dimension_id: "Account",
          name: "Sales placement",
          parent_member_id: "TotalAccount",
          child_member_id: "Sales",
          status: "Active",
          custom_values: { PlacementCode: "PRIMARY" },
        },
      ]}
      metadataRevision={46}
      selectedMemberId="Sales"
      onSelectedMember={() => undefined}
      onChanged={changed}
    />,
  );
  expect((await screen.findAllByText("External Code")).length).toBe(2);
  expect(await screen.findByText("FINANCE")).toBeInTheDocument();
  const cell = screen.getByLabelText("External Code for Sales");
  fireEvent.click(cell);
  const inlineEditor = within(cell).getByLabelText("Typed value");
  expect(inlineEditor).toHaveFocus();
  fireEvent.change(inlineEditor, {
    target: { value: "FINANCE-REVIEWED" },
  });
  expect(
    calls.filter(
      (call) =>
        (call.program as any).function === "metadata.attribute-value.set",
    ),
  ).toHaveLength(0);
  fireEvent.keyDown(inlineEditor, { key: "Enter" });
  expect(screen.getByRole("button", { name: "Save value" })).toHaveFocus();

  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  const mutation = calls.find(
    (call) => (call.program as any).function === "metadata.attribute-value.set",
  ) as any;
  expect(mutation.program.arguments).toEqual({
    scope: "Member",
    dimensionId: "Account",
    attributeId: "ExternalCode",
    objectId: "Sales",
    value: "FINANCE-REVIEWED",
    expectedMetadataRevision: 46,
  });
  expect(await screen.findByText("The value was applied.")).toBeInTheDocument();
  // This fixture has acknowledged the write but has not supplied current rows.
  // Returning focus waits for that read, exercised by the continuation cases.
  expect(cell).not.toHaveFocus();
});

it.each([
  "batch",
  "single",
  "chosen focus",
  "chosen focus then blur",
  "confirmation focus then blur",
  "original cell focused at confirmation",
  "different dimension",
  "different application",
  "changed authority",
  "filtered cell",
])(
  "returns from a confirmed save only to the current intended target: %s",
  async (scenario) => {
    let revision = 46;
    const changed = vi.fn(() => {
      if (scenario === "confirmation focus then blur") {
        const search = screen.getByRole("searchbox", {
          name: "Search members",
        });
        search.focus();
        search.blur();
      }
      return new Promise<void>(() => undefined);
    });
    const writes: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        if (String(path) === "/api/operation-admission")
          return operationAdmissionResponse("focus-save");
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member.list")
          return memberValueReadResponse(
            body,
            [
              {
                ...replayProps.members[0],
                custom_values: {
                  ExternalCode:
                    revision === 46 ? "ERP-001" : "Saved keyboard value",
                },
              },
            ],
            revision,
            revision === 47 && scenario === "different dimension"
              ? "Entity"
              : "Account",
          );
        if (body.program.function === "metadata.attribute-definition.list")
          return attributeResponse(revision);
        writes.push(body);
        if (scenario === "original cell focused at confirmation")
          screen.getByLabelText("External Code for Sales").focus();
        return attributeMutationResponse(body);
      }),
    );
    const props = {
      ...replayProps,
      mode: "members" as const,
      onChanged: changed,
      catalog: {
        ...catalog,
        accessContext: "a".repeat(64),
        functions: {
          ...catalog.functions,
          ...(scenario === "single"
            ? {}
            : { "metadata.attribute-values.patch": {} }),
        },
      },
    };
    const view = render(
      <MetadataMemberGrid
        {...props}
        members={props.members.map(
          ({ custom_values: _values, ...base }) => base,
        )}
      />,
    );
    const cell = await findLoadedGridCell("External Code for Sales");
    cell.focus();
    if (scenario === "single") {
      fireEvent.keyDown(cell, { key: "Enter" });
      fireEvent.change(screen.getByLabelText("Typed value"), {
        target: { value: "Saved keyboard value" },
      });
      fireEvent.keyDown(screen.getByLabelText("Typed value"), { key: "Enter" });
    } else
      fireEvent.paste(cell, {
        clipboardData: { getData: () => "Saved keyboard value" },
      });
    const search = screen.getByRole("searchbox", { name: "Search members" });
    if (scenario === "filtered cell")
      fireEvent.change(search, { target: { value: "not-visible" } });
    const save = screen.getByRole("button", {
      name: scenario === "single" ? "Save value" : "Apply changes atomically",
    });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    if (scenario === "original cell focused at confirmation") {
      expect(cell).toHaveFocus();
      // Native Chromium blurs this cell when the parent becomes inert during
      // the confirmed-save refresh. jsdom needs that browser step explicitly.
      cell.blur();
    }
    expect(document.body).toHaveFocus();
    // Confirmed execution is not a current row/definition read.
    expect(cell).not.toHaveFocus();
    if (scenario.startsWith("chosen focus")) {
      search.focus();
      if (scenario.endsWith("blur")) search.blur();
    }
    revision = 47;
    view.rerender(
      <MetadataMemberGrid
        {...props}
        app={
          scenario === "different application"
            ? { ...app, applicationId: "another" }
            : app
        }
        dimensionId={scenario === "different dimension" ? "Entity" : "Account"}
        catalog={{
          ...props.catalog,
          accessContext: (scenario === "filtered cell" ? "a" : "b").repeat(64),
          revisions: {
            ...catalog.revisions,
            metadata: revision,
            security: scenario === "changed authority" ? 2 : 1,
          },
        }}
        metadataRevision={revision}
        members={props.members.map(
          ({ custom_values: _values, ...base }) => base,
        )}
      />,
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Reading attribute catalogue…"),
      ).not.toBeInTheDocument(),
    );
    if (
      scenario === "batch" ||
      scenario === "single" ||
      scenario === "original cell focused at confirmation"
    ) {
      const currentCell = await findLoadedGridCell("External Code for Sales");
      await waitFor(() => expect(currentCell).toHaveFocus());
      fireEvent.keyDown(currentCell, { key: "Enter" });
      expect(screen.getByLabelText("Typed value")).toHaveFocus();
      expect(screen.getByLabelText("Typed value")).toHaveValue(
        "Saved keyboard value",
      );
    } else if (scenario === "filtered cell") {
      await waitFor(() =>
        expect(
          screen.getByRole("group", { name: "Member List View" }),
        ).toHaveFocus(),
      );
      expect(search).toHaveValue("not-visible");
    } else if (scenario === "chosen focus") expect(search).toHaveFocus();
    else {
      await waitFor(() =>
        expect(
          screen.getByLabelText("External Code for Sales"),
        ).toHaveTextContent("Saved keyboard value"),
      );
      expect(document.body).toHaveFocus();
    }
    expect(writes).toHaveLength(1);
  },
);

it.each(["-", "1e3", "123abc"])(
  "keeps an invalid decimal %s visible and copyable without converting it to a clear",
  async (invalid) => {
    const members = [
      {
        member_id: "Sales",
        name: "Sales",
        status: "Active",
        custom_values: { Rate: "1.00000000" },
      },
      {
        member_id: "Cost",
        name: "Cost",
        status: "Active",
        custom_values: { Rate: "2.00000000" },
      },
    ];
    const writes: Array<Record<string, any>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("invalid-draft");
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member.list")
          return memberValueReadResponse(body, members, 46);
        if (body.program.function === "metadata.attribute-definition.list")
          return Response.json({
            result: {
              rows: [
                {
                  attribute_id: "Rate",
                  display_name: "Rate",
                  value_type: "Decimal",
                  validation_constraints: {},
                  status: "Active",
                  state_token: "a".repeat(64),
                },
              ],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          });
        writes.push(body);
        return attributeMutationResponse(body);
      }),
    );
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode="members"
        catalog={{
          ...catalog,
          functions: {
            ...catalog.functions,
            "metadata.attribute-values.patch": {},
          },
        }}
        members={members.map(({ custom_values: _values, ...base }) => base)}
      />,
    );
    const source = await findLoadedGridCell("Rate for Sales");
    fireEvent.click(source);
    fireEvent.change(screen.getByLabelText("Typed value"), {
      target: { value: invalid },
    });
    const destination = screen.getByLabelText("Rate for Cost");
    fireEvent.click(destination);
    expect.soft(source).toHaveTextContent(invalid);
    const review = screen.getByRole("table", {
      name: "Pending member attribute changes",
    });
    expect.soft(review).toHaveTextContent(invalid);
    expect.soft(review).not.toHaveTextContent("Missing");
    expect(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    ).toBeDisabled();
    const setData = vi.fn();
    fireEvent.copy(source, { clipboardData: { setData } });
    expect.soft(setData).toHaveBeenCalledWith("text/plain", invalid + "\n");
    fireEvent.paste(destination, {
      clipboardData: { getData: () => setData.mock.calls[0][1] },
    });
    expect.soft(review).not.toHaveTextContent("Cost");
    expect.soft(screen.getByLabelText("Typed value")).toHaveValue("2.00000000");
    expect(writes).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Search members"), {
      target: { value: "Cost" },
    });
    expect.soft(review).toHaveTextContent(invalid);
    fireEvent.change(screen.getByLabelText("Search members"), {
      target: { value: "Sales" },
    });
    fireEvent.click(await findLoadedGridCell("Rate for Sales"));
    expect(screen.getByLabelText("Typed value")).toHaveValue(invalid);
    fireEvent.change(screen.getByLabelText("Typed value"), {
      target: { value: "9007199254740993.12345678" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].program.arguments.rows).toEqual([
      { objectId: "Sales", values: { Rate: "9007199254740993.12345678" } },
    ]);
  },
);

it("matches Python text constraints for Unicode and an empty choice list", () => {
  const definition = {
    attribute_id: "Code",
    display_name: "Code",
    value_type: "Text" as const,
    validation_constraints: { maximumLength: 2, allowedValues: [] },
    status: "Active" as const,
    state_token: "a".repeat(64),
  };
  expect(attributeDraftValidationError(definition, "𠮷野")).toBeNull();
  expect(attributeDraftValidationError(definition, "A😀")).toBeNull();
  expect(attributeDraftValidationError(definition, "")).toBeNull();
  expect(attributeDraftValidationError(definition, "𠮷野田")).toMatch(
    /at most 2/,
  );
  expect(
    attributeDraftValidationError(
      { ...definition, validation_constraints: { maximumLength: 1 } },
      "e\u0301",
    ),
  ).toMatch(/at most 1/);
  expect(
    attributeDraftValidationError(
      { ...definition, validation_constraints: { allowedValues: ["A"] } },
      "B",
    ),
  ).toMatch(/allowed/);
});

it.each([false, true])(
  "does not rebase a staged null value when reopening it after metadata changes (type changed=%s)",
  async (typeChanged) => {
    let revision = 46;
    const concurrentValue = typeChanged ? "1.00000000" : "Concurrent value";
    const correctedValue = typeChanged ? "2.00000000" : "Corrected proposal";
    const writes: any[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("pins");
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member.list")
          return memberValueReadResponse(body, serverMembers, revision);
        if (body.program.function === "metadata.attribute-definition.list") {
          const response = await attributeResponse(revision).json();
          if (typeChanged && revision === 47)
            Object.assign(response.result.rows[0], {
              value_type: "Decimal",
              state_token: "b".repeat(64),
            });
          return Response.json(response);
        }
        writes.push(body);
        return attributeMutationResponse(body);
      }),
    );
    const properties = {
      ...replayProps,
      mode: "members" as const,
      catalog: {
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.attribute-values.patch": {},
        },
      },
      members: [
        {
          member_id: "Sales",
          name: "Sales",
          status: "Active",
          custom_values: { ExternalCode: null },
        },
        {
          member_id: "Cost",
          name: "Cost",
          status: "Active",
          custom_values: { ExternalCode: "Keep" },
        },
      ],
    };
    let serverMembers = properties.members;
    const { rerender } = render(
      <MetadataMemberGrid
        {...properties}
        members={serverMembers.map(
          ({ custom_values: _values, ...base }) => base,
        )}
      />,
    );
    fireEvent.click(await findLoadedGridCell("External Code for Sales"));
    fireEvent.change(screen.getByLabelText("Typed value"), {
      target: { value: "My proposal" },
    });
    fireEvent.click(screen.getByLabelText("External Code for Cost"));
    revision = 47;
    serverMembers = [
      {
        ...properties.members[0],
        custom_values: { ExternalCode: concurrentValue },
      },
      properties.members[1],
    ];
    rerender(
      <MetadataMemberGrid
        {...properties}
        metadataRevision={47}
        catalog={{
          ...properties.catalog,
          revisions: { ...catalog.revisions, metadata: 47 },
        }}
        members={serverMembers.map(
          ({ custom_values: _values, ...base }) => base,
        )}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Review current values" }),
      ).toBeEnabled(),
    );
    fireEvent.click(await findLoadedGridCell("External Code for Sales"));
    if (typeChanged)
      expect(screen.getByLabelText("Typed value").tagName).toBe("INPUT");
    fireEvent.change(screen.getByLabelText("Typed value"), {
      target: { value: correctedValue },
    });
    const review = screen.getByRole("table", {
      name: "Pending member attribute changes",
    });
    expect.soft(review).toHaveTextContent("Missing");
    expect.soft(review).not.toHaveTextContent(concurrentValue);
    expect
      .soft(screen.getByRole("button", { name: "Apply changes atomically" }))
      .toBeDisabled();
    expect(writes).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Review current values" }),
    );
    await waitFor(() => expect(review).toHaveTextContent(concurrentValue));
    fireEvent.click(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].program.arguments.expectedMetadataRevision).toBe(47);
    expect(writes[0].program.arguments.rows).toEqual([
      { objectId: "Sales", values: { ExternalCode: correctedValue } },
    ]);
  },
);

it.each(["filter", "column", "page"])(
  "corrects a pending cell in review when hidden by %s without changing the view",
  async (hiddenBy) => {
    const writes: any[] = [];
    const serverMembers = Array.from({ length: 60 }, (_, index) => ({
      member_id: `M${index}`,
      name: `Member ${index}`,
      status: "Active",
      custom_values: { ExternalCode: "" },
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("review-edit");
        const body = JSON.parse(String(init?.body));
        if (
          body.program.function === "metadata.member.list" &&
          body.program.arguments.dimension === "Account"
        )
          return memberValueReadResponse(body, serverMembers, 46);
        if (body.program.function === "metadata.attribute-definition.list")
          return attributeResponse();
        writes.push(body);
        return attributeMutationResponse(body);
      }),
    );
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode="members"
        catalog={{
          ...catalog,
          functions: {
            ...catalog.functions,
            "metadata.attribute-values.patch": {},
          },
        }}
        members={serverMembers.map(
          ({ custom_values: _values, ...base }) => base,
        )}
      />,
    );
    fireEvent.click(await findLoadedGridCell("External Code for Member 0"));
    fireEvent.change(screen.getByLabelText("Typed value"), {
      target: { value: "Initial proposal" },
    });
    if (hiddenBy === "filter")
      fireEvent.change(screen.getByLabelText("Search members"), {
        target: { value: "Member 59" },
      });
    if (hiddenBy === "column")
      fireEvent.click(
        screen.getByRole("checkbox", { name: "External Code", hidden: true }),
      );
    if (hiddenBy === "page")
      fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
    expect(screen.queryByLabelText("Typed value")).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit External Code for Member 0" }),
    );
    const review = screen.getByRole("table", {
      name: "Pending member attribute changes",
    });
    const input = within(review).getByLabelText("Typed value");
    expect(screen.getAllByLabelText("Typed value")).toHaveLength(1);
    expect(input).toHaveFocus();
    expect(input).toHaveValue("Initial proposal");
    // Returning to the saved value must not unmount the editor mid-keystroke.
    fireEvent.change(input, { target: { value: "" } });
    expect(input).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    ).toBeDisabled();
    fireEvent.change(input, { target: { value: "Corrected proposal" } });
    if (hiddenBy === "filter")
      expect(screen.getByLabelText("Search members")).toHaveValue("Member 59");
    if (hiddenBy === "column")
      expect(
        screen.getByRole("checkbox", { name: "External Code", hidden: true }),
      ).not.toBeChecked();
    if (hiddenBy === "page")
      expect(screen.getByText("Rows 51–60")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    ).toHaveFocus();
    fireEvent.click(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].program.arguments.rows).toEqual([
      { objectId: "M0", values: { ExternalCode: "Corrected proposal" } },
    ]);
  },
);

it("stages spreadsheet cells and applies one exact atomic member changeset", async () => {
  const writes: Array<Record<string, any>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("atomic-attributes");
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, members, 46);
      if (body.program.function === "metadata.attribute-definition.list") {
        return new Response(
          JSON.stringify({
            result: {
              rows:
                body.program.arguments.scope === "Member"
                  ? [
                      {
                        attribute_id: "ExternalCode",
                        display_name: "External Code",
                        value_type: "Text",
                        validation_constraints: {},
                        status: "Active",
                        state_token: "a".repeat(64),
                      },
                      {
                        attribute_id: "Rate",
                        display_name: "Rate",
                        value_type: "Decimal",
                        validation_constraints: { minimum: "0" },
                        status: "Active",
                        state_token: "b".repeat(64),
                      },
                    ]
                  : [],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          }),
        );
      }
      writes.push(body);
      if (writes.length === 1) throw new Error("Response interrupted");
      return attributeMutationResponse(body);
    }),
  );
  const members = [
    {
      member_id: "Cost",
      name: "Cost",
      status: "Active",
      custom_values: { ExternalCode: "OLD-C", Rate: "2.00000000" },
    },
    {
      member_id: "Sales",
      name: "Sales",
      status: "Active",
      custom_values: { ExternalCode: "OLD-S", Rate: "1.00000000" },
    },
  ];
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.attribute-values.patch": {},
        },
      }}
      members={members}
      mode="members"
    />,
  );
  const first = await findLoadedGridCell("External Code for Cost");
  fireEvent.paste(first, {
    clipboardData: { getData: () => "OLD-C\t2.00000000\nOLD-S\t1.00000000" },
  });
  expect(
    screen.getByText("The pasted values match the current saved values."),
  ).toBeVisible();
  expect(
    screen.queryByRole("complementary", { name: "Member attribute changeset" }),
  ).toBeNull();
  expect(writes).toHaveLength(0);
  fireEvent.paste(first, {
    clipboardData: { getData: () => "OLD-C\t1.5" },
  });
  expect(
    screen.getByText("Staged 1 pasted attribute cell for one atomic review."),
  ).toBeVisible();
  fireEvent.paste(first, {
    clipboardData: {
      getData: () => '"First\nsecond\tcolumn"\t1.5\n"He said ""Budget"""\t',
    },
  });
  expect(
    screen.getByRole("complementary", { name: "Member attribute changeset" }),
  ).toHaveTextContent("4 pending cells");
  expect(screen.getByLabelText("Rate for Cost")).toHaveTextContent("1.5");
  expect(screen.getByLabelText("Rate for Sales")).toHaveTextContent("—");

  const copied = vi.fn();
  fireEvent.copy(first, {
    clipboardData: { setData: copied },
  });
  expect(copied).toHaveBeenCalledWith(
    "text/plain",
    '"First\nsecond\tcolumn"\t1.5\n"He said ""Budget"""\t\n',
  );

  // A malformed quote or invalid typed value must leave the entire staged
  // rectangle intact, without acquiring an operation or partially replacing it.
  for (const text of ['"unclosed\t1', "Replace me\tnot a decimal"]) {
    fireEvent.paste(first, { clipboardData: { getData: () => text } });
    expect(screen.getByRole("alert")).toBeVisible();
    expect(
      screen.getByRole("complementary", { name: "Member attribute changeset" }),
    ).toHaveTextContent("4 pending cells");
    expect(writes).toHaveLength(0);
  }

  fireEvent.click(
    screen.getByRole("button", { name: "Apply changes atomically" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Attribute save status" }),
    ).toHaveTextContent("unconfirmed"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry original save" }));
  await screen.findByText(
    "The member attribute changeset was applied atomically.",
  );
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].program).toEqual({
    languageVersion: 2,
    function: "metadata.attribute-values.patch",
    arguments: {
      scope: "Member",
      dimensionId: "Account",
      rows: [
        {
          objectId: "Cost",
          values: { ExternalCode: "First\nsecond\tcolumn", Rate: "1.5" },
        },
        {
          objectId: "Sales",
          values: { ExternalCode: 'He said "Budget"', Rate: null },
        },
      ],
      expectedMetadataRevision: 46,
    },
  });
});

it.each(["admission", "response", "unconfirmed"] as const)(
  "retains the submitted changeset when another paste arrives during %s",
  async (phase) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: Array<Record<string, any>> = [];
    let admissions = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        if (
          body.program.function === "metadata.member.list" &&
          body.program.arguments.dimension === "Account"
        )
          return memberValueReadResponse(body, replayProps.members, 46);
        if (String(url) === "/api/operation-admission") {
          admissions += 1;
          if (phase === "admission") await held;
          return operationAdmissionResponse("paste-locked");
        }
        if (body.program.function === "metadata.attribute-definition.list")
          return attributeResponse();
        writes.push(body);
        if (phase === "response") await held;
        if (phase === "unconfirmed" && writes.length === 1)
          throw new Error("Response interrupted");
        return attributeMutationResponse(body);
      }),
    );
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode="members"
        catalog={{
          ...catalog,
          functions: {
            ...catalog.functions,
            "metadata.attribute-values.patch": {},
          },
        }}
      />,
    );
    const cell = await findLoadedGridCell("External Code for Sales");
    fireEvent.paste(cell, {
      clipboardData: { getData: () => "Submitted value" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    );
    if (phase === "unconfirmed")
      await screen.findByRole("button", { name: "Retry original save" });
    else
      await waitFor(() =>
        expect(phase === "admission" ? admissions : writes.length).toBe(1),
      );
    fireEvent.paste(cell, {
      clipboardData: { getData: () => "Never submitted" },
    });
    expect(cell).toHaveTextContent("Submitted value");
    expect(
      screen.getByRole("complementary", { name: "Member attribute changeset" }),
    ).not.toHaveTextContent("Never submitted");
    const copied = vi.fn();
    fireEvent.copy(cell, { clipboardData: { setData: copied } });
    expect(copied).toHaveBeenCalledWith("text/plain", "Submitted value\n");
    if (phase === "unconfirmed")
      fireEvent.click(
        screen.getByRole("button", { name: "Retry original save" }),
      );
    else await act(async () => release());
    await screen.findByText(
      "The member attribute changeset was applied atomically.",
    );
    expect(admissions).toBe(1);
    expect(writes).toHaveLength(phase === "unconfirmed" ? 2 : 1);
    expect(writes[0].program.arguments.rows).toEqual([
      { objectId: "Sales", values: { ExternalCode: "Submitted value" } },
    ]);
    if (phase === "unconfirmed") expect(writes[1]).toEqual(writes[0]);
    fireEvent.paste(cell, { clipboardData: { getData: () => "Next draft" } });
    expect(cell).toHaveTextContent("Next draft");
    expect(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    ).toBeEnabled();
    expect(admissions).toBe(1);
  },
);

it("cancels an inline cell draft with Escape without changing metadata", async () => {
  const calls: Array<Record<string, any>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, replayProps.members, 46);
      return attributeResponse();
    }),
  );
  render(<MetadataMemberGrid {...replayProps} mode="members" />);
  const cell = await findLoadedGridCell("External Code for Sales");
  fireEvent.click(cell);
  const editor = within(cell).getByLabelText("Typed value");
  fireEvent.change(editor, { target: { value: "DO-NOT-SAVE" } });
  fireEvent.keyDown(editor, { key: "Escape" });
  expect(screen.queryByLabelText("Attribute cell editor")).toBeNull();
  expect(cell).toHaveTextContent("ERP-001");
  expect(cell).toHaveFocus();
  expect(
    screen.getByText("Edit cancelled. External Code for Sales"),
  ).toHaveAttribute("role", "status");
  expect(
    calls.filter(
      (call) => call.program.function === "metadata.attribute-value.set",
    ),
  ).toHaveLength(0);
});

it("renders relationship attributes and submits a relationship-scoped edit", async () => {
  const calls: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("c");
      const body = JSON.parse(String(init?.body)) as Record<string, any>;
      calls.push(body);
      if (body.program.function === "metadata.attribute-definition.list") {
        const isRelationship = body.program.arguments.scope === "Relationship";
        return new Response(
          JSON.stringify({
            result: {
              rows: isRelationship
                ? [
                    {
                      attribute_id: "PlacementCode",
                      display_name: "Placement Code",
                      value_type: "Text",
                      validation_constraints: {},
                      status: "Active",
                      state_token: "a".repeat(64),
                    },
                  ]
                : [],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return attributeMutationResponse(body);
    }),
  );
  const changed = vi.fn(async () => undefined);
  render(
    <MetadataMemberGrid
      mode="relationships"
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={[{ member_id: "Sales", name: "Sales", status: "Active" }]}
      relationships={[
        {
          relationship_id: "sales-total",
          dimension_id: "Account",
          name: "Sales placement",
          parent_member_id: "TotalAccount",
          child_member_id: "Sales",
          status: "Active",
          custom_values: { PlacementCode: "PRIMARY" },
        },
      ]}
      metadataRevision={46}
      selectedMemberId="Sales"
      onSelectedMember={() => undefined}
      onChanged={changed}
    />,
  );
  expect(await screen.findByText("PRIMARY")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Placement Code for Sales placement"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "SECONDARY" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  const mutation = calls.find(
    (call) => (call.program as any).function === "metadata.attribute-value.set",
  ) as any;
  expect(mutation.program.arguments).toEqual({
    scope: "Relationship",
    dimensionId: "Account",
    attributeId: "PlacementCode",
    objectId: "sales-total",
    value: "SECONDARY",
    expectedMetadataRevision: 46,
  });
  expect(await screen.findByText("The value was applied.")).toBeInTheDocument();
});

it("resolves MemberReference values through the authorized member chooser instead of exposing raw IDs", async () => {
  const calls: Array<Record<string, any>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("member-reference");
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(
          body,
          [
            {
              member_id: "Sales",
              name: "Sales",
              status: "Active",
              custom_values: { OwningEntity: "EntityA" },
            },
          ],
          46,
        );
      if (body.program.function === "metadata.attribute-definition.list") {
        return new Response(
          JSON.stringify({
            result: {
              rows:
                body.program.arguments.scope === "Member"
                  ? [
                      {
                        attribute_id: "OwningEntity",
                        display_name: "Owning Entity",
                        value_type: "MemberReference",
                        validation_constraints: {
                          referenceDimensionId: "Entity",
                        },
                        status: "Active",
                        state_token: "r".repeat(64),
                      },
                    ]
                  : [],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (body.program.function === "metadata.member.list") {
        expect(body.program.arguments.dimension).toBe("Entity");
        expect(body.program.arguments.view).toBe("basic");
        return new Response(
          JSON.stringify({
            result: {
              rows: [
                {
                  member_id: "EntityA",
                  name: "North America",
                  status: "Active",
                },
                { member_id: "EntityB", name: "Europe", status: "Active" },
              ],
              nextAfterMemberId: null,
              metadataRevision: 46,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return attributeMutationResponse(body);
    }),
  );
  const changed = vi.fn(async () => undefined);
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={{
        ...catalog,
        functions: { ...catalog.functions, "metadata.member.list": {} },
      }}
      members={[
        {
          member_id: "Sales",
          name: "Sales",
          status: "Active",
          custom_values: { OwningEntity: "EntityA" },
        },
      ]}
      onChanged={changed}
      mode="members"
    />,
  );

  const cell = await screen.findByLabelText("Owning Entity for Sales");
  await waitFor(() => expect(cell).toHaveTextContent("North America"));
  expect(cell).not.toHaveTextContent("EntityA");
  fireEvent.click(cell);
  fireEvent.click(
    within(cell).getByRole("button", { name: "Choose referenced member" }),
  );
  expect(
    screen.getByRole("dialog", { name: "Choose one Entity member" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Europe/ }));
  fireEvent.click(screen.getByRole("button", { name: "Apply selection" }));
  await waitFor(() => expect(cell).toHaveTextContent("Europe"));

  fireEvent.click(screen.getByRole("button", { name: "Save value" }));

  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  const mutation = calls.find(
    (call) => call.program.function === "metadata.attribute-value.set",
  );
  expect(mutation?.program.arguments).toMatchObject({
    scope: "Member",
    dimensionId: "Account",
    attributeId: "OwningEntity",
    objectId: "Sales",
    value: "EntityB",
    expectedMetadataRevision: 46,
  });
});

it("refreshes external reference names and choices with the current metadata revision", async () => {
  let revision = 46;
  const referenceReads: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, props().members, revision);
      if (body.program.function === "metadata.attribute-definition.list")
        return Response.json({
          result: {
            rows:
              body.program.arguments.scope === "Member"
                ? [
                    {
                      attribute_id: "OwningEntity",
                      display_name: "Owning Entity",
                      value_type: "MemberReference",
                      status: "Active",
                      state_token: "r".repeat(64),
                      validation_constraints: {
                        referenceDimensionId: "Entity",
                      },
                    },
                  ]
                : [],
            hasMore: false,
            nextAfterAttributeId: null,
            metadataRevision: revision,
          },
        });
      expect(body.program.function).toBe("metadata.member.list");
      expect(body.program.arguments.dimension).toBe("Entity");
      referenceReads.push(revision);
      return Response.json({
        result: {
          rows:
            revision === 46
              ? [
                  {
                    member_id: "EntityA",
                    name: "Original entity",
                    status: "Active",
                  },
                ]
              : [
                  {
                    member_id: "EntityA",
                    name: "Renamed entity",
                    status: "Active",
                  },
                  {
                    member_id: "EntityB",
                    name: "New entity",
                    status: "Active",
                  },
                ],
          nextAfterMemberId: null,
          metadataRevision: revision,
        },
      });
    }),
  );
  const props = () => ({
    ...replayProps,
    catalog: {
      ...catalog,
      revisions: { ...catalog.revisions, metadata: revision },
      functions: { ...catalog.functions, "metadata.member.list": {} },
    },
    metadataRevision: revision,
    members: [
      {
        member_id: "Sales",
        name: "Sales",
        status: "Active" as const,
        custom_values: { OwningEntity: "EntityA" },
      },
    ],
    mode: "members" as const,
  });
  const mounted = render(<MetadataMemberGrid {...props()} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Original entity",
    ),
  );
  revision = 47;
  mounted.rerender(<MetadataMemberGrid {...props()} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Renamed entity",
    ),
  );
  expect(referenceReads).toEqual([46, 47]);
  const cell = screen.getByLabelText("Owning Entity for Sales");
  fireEvent.click(cell);
  fireEvent.click(
    within(cell).getByRole("button", { name: "Choose referenced member" }),
  );
  const chooser = screen.getByRole("dialog", {
    name: "Choose one Entity member",
  });
  expect(
    within(chooser).getByRole("button", { name: /New entity/ }),
  ).toBeVisible();
  expect(
    within(chooser).queryByText("Original entity"),
  ).not.toBeInTheDocument();
});

it.each(["members", "relationships"] as const)(
  "loads reference members only for the visible %s grid",
  async (mode) => {
    const reads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (
          body.program.function === "metadata.member.list" &&
          body.program.arguments.dimension === "Account"
        )
          return memberValueReadResponse(
            body,
            [
              {
                member_id: "Sales",
                name: "Sales",
                status: "Active",
                custom_values: { Owner: "EntityA" },
              },
            ],
            46,
          );
        if (body.program.function === "metadata.attribute-definition.list") {
          const member = body.program.arguments.scope === "Member";
          return Response.json({
            result: {
              rows: [
                {
                  attribute_id: "Owner",
                  display_name: "Owner",
                  value_type: "MemberReference",
                  status: "Active",
                  state_token: "r".repeat(64),
                  validation_constraints: {
                    referenceDimensionId: member ? "Entity" : "Department",
                  },
                },
              ],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          });
        }
        expect(body.program.function).toBe("metadata.member.list");
        const dimension = body.program.arguments.dimension;
        reads.push(dimension);
        const visible =
          dimension === (mode === "members" ? "Entity" : "Department");
        return referenceMemberPage(visible ? 46 : 45, "Current owner");
      }),
    );
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode={mode}
        catalog={{
          ...catalog,
          functions: { ...catalog.functions, "metadata.member.list": {} },
        }}
        members={[
          {
            member_id: "Sales",
            name: "Sales",
            status: "Active",
            custom_values: { Owner: "EntityA" },
          },
        ]}
        relationships={[
          {
            relationship_id: "placement",
            dimension_id: "Account",
            name: "Sales placement",
            parent_member_id: "Total",
            child_member_id: "Sales",
            status: "Active",
            custom_values: { Owner: "EntityA" },
          },
        ]}
      />,
    );
    const cell = await screen.findByLabelText(
      mode === "members" ? "Owner for Sales" : "Owner for Sales placement",
    );
    await waitFor(() => expect(cell).toHaveTextContent("Current owner"));
    expect(reads).toEqual([mode === "members" ? "Entity" : "Department"]);
    expect(
      screen.queryByRole("alert", { name: "Referenced member lookup" }),
    ).toBeNull();
  },
);

function currentReferenceFixture(
  readMembers: (revision: number) => Promise<Response>,
) {
  const state = { revision: 46, accessContext: "reader-a", readable: true };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(
          body,
          [
            {
              member_id: "Sales",
              name: "Sales",
              status: "Active",
              custom_values: { OwningEntity: "EntityA" },
            },
          ],
          state.revision,
        );
      if (body.program.function === "metadata.attribute-definition.list")
        return Response.json({
          result: {
            rows:
              body.program.arguments.scope === "Member"
                ? [
                    {
                      attribute_id: "OwningEntity",
                      display_name: "Owning Entity",
                      value_type: "MemberReference",
                      status: "Active",
                      state_token: "r".repeat(64),
                      validation_constraints: {
                        referenceDimensionId: "Entity",
                      },
                    },
                  ]
                : [],
            hasMore: false,
            nextAfterAttributeId: null,
            metadataRevision: state.revision,
          },
        });
      expect(body.program.function).toBe("metadata.member.list");
      return readMembers(state.revision);
    }),
  );
  return {
    state,
    grid: (onChanged: () => Promise<void> = replayProps.onChanged) => (
      <MetadataMemberGrid
        {...replayProps}
        onChanged={onChanged}
        catalog={{
          ...catalog,
          accessContext: state.accessContext,
          revisions: { ...catalog.revisions, metadata: state.revision },
          functions: {
            ...noMemberReadCatalog.functions,
            ...(state.readable ? { "metadata.member.list": {} } : {}),
          },
        }}
        metadataRevision={state.revision}
        members={[
          {
            member_id: "Sales",
            name: "Sales",
            status: "Active",
          },
        ]}
        mode="members"
      />
    ),
  };
}

function referenceMemberPage(revision: number, name: string) {
  return Response.json({
    result: {
      rows: [{ member_id: "EntityA", name, status: "Active" }],
      metadataRevision: revision,
      nextAfterMemberId: null,
    },
  });
}

it("withdraws old reference labels while current reads fail and when member access is removed", async () => {
  let rejectRead!: (error: Error) => void;
  const fixture = currentReferenceFixture(async (revision) =>
    revision === 47
      ? new Promise<Response>((_resolve, reject) => {
          rejectRead = reject;
        })
      : referenceMemberPage(
          revision,
          revision === 46 ? "Original entity" : "Current entity",
        ),
  );
  const mounted = render(fixture.grid());
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Original entity",
    ),
  );
  fixture.state.revision = 47;
  mounted.rerender(fixture.grid());
  await waitFor(() => expect(rejectRead).toBeTypeOf("function"));
  expect(screen.queryByText("Original entity")).not.toBeInTheDocument();
  await act(async () =>
    rejectRead(new Error("Referenced member read interrupted")),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Referenced member unavailable",
    ),
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Referenced member read interrupted",
  );
  const cell = screen.getByLabelText("Owning Entity for Sales");
  fireEvent.click(cell);
  expect(
    within(cell).getByRole("button", { name: "Choose referenced member" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fixture.state.revision = 48;
  mounted.rerender(fixture.grid());
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Current entity",
    ),
  );
  fixture.state.readable = false;
  mounted.rerender(fixture.grid());
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Unavailable",
    ),
  );
  expect(screen.queryByText("Current entity")).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Owning Entity for Sales"));
  expect(
    screen.queryByRole("button", { name: "Choose referenced member" }),
  ).not.toBeInTheDocument();
});

it("retries a failed external lookup after a fresh parent snapshot at the same revision", async () => {
  let fail = true;
  const read = vi.fn(async (revision: number) =>
    referenceMemberPage(fail ? revision - 1 : revision, "Current entity"),
  );
  const fixture = currentReferenceFixture(read);
  const mounted = render(fixture.grid());
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Metadata changed while reading members",
    ),
  );
  fail = false;
  // The parent completed its ordinary Refresh with current rows and the
  // same verified metadata revision. No business mutation is involved.
  mounted.rerender(fixture.grid());
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Current entity",
    ),
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  mounted.rerender(fixture.grid());
  expect(read).toHaveBeenCalledTimes(2);
});

it("keeps a reference-read failure visible when a cell editor is opened", async () => {
  const fixture = currentReferenceFixture(async (revision) =>
    referenceMemberPage(revision - 1, "Rejected old entity"),
  );
  render(fixture.grid());
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Metadata changed while reading members",
    ),
  );
  fireEvent.click(screen.getByLabelText("Owning Entity for Sales"));
  expect(
    screen.getByRole("button", { name: "Choose referenced member" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("alert", { name: "Referenced member lookup" }),
  ).toHaveTextContent("Metadata changed while reading members");
});

it.each(["return", "chosen focus", "chosen focus then blur"])(
  "retries only the reference read, preserves the unsaved value and respects %s",
  async (focus) => {
    let fail = true;
    const read = vi.fn(async (revision: number) =>
      referenceMemberPage(fail ? revision - 1 : revision, "Current entity"),
    );
    const fixture = currentReferenceFixture(read);
    let finish!: () => void;
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(fixture.grid(refresh));
    const retry = await screen.findByRole("button", {
      name: "Retry referenced members",
    });
    fireEvent.click(screen.getByLabelText("Owning Entity for Sales"));
    fireEvent.click(
      screen.getByRole("button", { name: "Clear referenced member" }),
    );
    retry.focus();
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    const search = screen.getByLabelText("Search members");
    if (focus !== "return") {
      search.focus();
      if (focus === "chosen focus then blur") search.blur();
    }
    fail = false;
    await act(async () => finish());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Retry referenced members" }),
      ).toBeNull(),
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", { name: "Choose referenced member" }),
    ).toHaveTextContent("Choose member");
    expect(screen.getByRole("button", { name: "Save value" })).toBeEnabled();
    if (focus === "return")
      expect(
        screen.getByRole("group", { name: "Member List View" }),
      ).toHaveFocus();
    else if (focus === "chosen focus") expect(search).toHaveFocus();
    else expect(document.body).toHaveFocus();
    // The fixture rejects every call except definition and member reads.
  },
);

it("retains a failed model refresh locally without issuing another reference read", async () => {
  const read = vi.fn(async (revision: number) =>
    referenceMemberPage(revision - 1, "Rejected entity"),
  );
  const fixture = currentReferenceFixture(read);
  const refresh = vi.fn(async () => {
    throw new Error("Model refresh unavailable");
  });
  render(fixture.grid(refresh));
  const retry = await screen.findByRole("button", {
    name: "Retry referenced members",
  });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(
      screen.getByRole("alert", { name: "Referenced member lookup" }),
    ).toHaveTextContent("Model refresh unavailable"),
  );
  expect(retry).toBeEnabled();
  expect(retry).toHaveFocus();
  expect(read).toHaveBeenCalledOnce();
});

it("does not repeat an old reference retry after the access context changes", async () => {
  let fail = true;
  const read = vi.fn(async (revision: number) =>
    referenceMemberPage(
      fail ? revision - 1 : revision,
      "Current authorized entity",
    ),
  );
  const fixture = currentReferenceFixture(read);
  let finish!: () => void;
  const refresh = () =>
    new Promise<void>((resolve) => {
      finish = resolve;
    });
  const mounted = render(fixture.grid(refresh));
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry referenced members" }),
  );
  fixture.state.accessContext = "reader-b";
  fail = false;
  mounted.rerender(fixture.grid(refresh));
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Current authorized entity",
    ),
  );
  await act(async () => finish());
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("ignores a late reference response from the previous access context", async () => {
  let finishOldRead!: (value: Response) => void;
  let requests = 0;
  const fixture = currentReferenceFixture(async (revision) =>
    ++requests === 1
      ? new Promise<Response>((resolve) => {
          finishOldRead = resolve;
        })
      : referenceMemberPage(revision, "Current authorized entity"),
  );
  const mounted = render(fixture.grid());
  await waitFor(() => expect(finishOldRead).toBeTypeOf("function"));
  fixture.state.accessContext = "reader-b";
  mounted.rerender(fixture.grid());
  await waitFor(() =>
    expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
      "Current authorized entity",
    ),
  );
  await act(async () =>
    finishOldRead(referenceMemberPage(46, "Old authorized entity")),
  );
  expect(screen.getByLabelText("Owning Entity for Sales")).toHaveTextContent(
    "Current authorized entity",
  );
  expect(screen.queryByText("Old authorized entity")).not.toBeInTheDocument();
});

it("fails closed for MemberReference editing when authorized member reads are unavailable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          result: {
            rows:
              body.program.arguments.scope === "Member"
                ? [
                    {
                      attribute_id: "OwningEntity",
                      display_name: "Owning Entity",
                      value_type: "MemberReference",
                      validation_constraints: {
                        referenceDimensionId: "Entity",
                      },
                      status: "Active",
                      state_token: "r".repeat(64),
                    },
                  ]
                : [],
            hasMore: false,
            nextAfterAttributeId: null,
            metadataRevision: 46,
          },
        }),
      );
    }),
  );
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={noMemberReadCatalog}
      members={[
        {
          member_id: "Sales",
          name: "Sales",
          status: "Active",
          custom_values: { OwningEntity: "EntityA" },
        },
      ]}
      mode="members"
    />,
  );
  const cell = await screen.findByLabelText("Owning Entity for Sales");
  await waitFor(() => expect(cell).toHaveTextContent("Unavailable"));
  expect(
    screen.getByText(
      "Member attribute values are not available in this application context.",
    ),
  ).toBeInTheDocument();
  expect(cell).not.toHaveTextContent("EntityA");
  expect(cell).not.toHaveAttribute("tabindex");
  fireEvent.click(cell);
  expect(screen.queryByLabelText("Attribute cell editor")).toBeNull();
});

it("preserves typed input and original pins while invalidating an edit after metadata changes", async () => {
  let serverRevision = 46;
  const calls: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, props.members, serverRevision);
      return new Response(
        JSON.stringify({
          result: {
            rows:
              body.program.arguments.scope === "Member"
                ? [
                    {
                      attribute_id: "ExternalCode",
                      display_name: "External Code",
                      value_type: "Text",
                      validation_constraints: {},
                      status: "Active",
                      state_token: "a".repeat(64),
                    },
                  ]
                : [],
            hasMore: false,
            nextAfterAttributeId: null,
            metadataRevision: serverRevision,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  const props = {
    app,
    catalog,
    dimensionId: "Account",
    members: [
      {
        member_id: "Sales",
        name: "Sales",
        status: "Active",
        custom_values: { ExternalCode: "ERP-001" },
      },
    ],
    relationships: [],
    selectedMemberId: "Sales",
    onSelectedMember: () => undefined,
    onChanged: async () => undefined,
  };
  const { rerender } = render(
    <MetadataMemberGrid {...props} metadataRevision={46} />,
  );
  fireEvent.click(await findLoadedGridCell("External Code for Sales"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "ERP-002" },
  });
  expect(screen.getByLabelText("Attribute cell editor")).toBeInTheDocument();

  serverRevision = 47;
  rerender(<MetadataMemberGrid {...props} metadataRevision={47} />);
  expect(screen.getByLabelText("Typed value")).toHaveValue("ERP-002");

  expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
  expect(screen.queryByText(/metadata revision 46/)).not.toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your typed value is preserved",
  );
  expect(
    calls.filter(
      (call) =>
        (call.program as any).function === "metadata.attribute-value.set",
    ),
  ).toHaveLength(0);
});

const replayProps = {
  app,
  catalog,
  dimensionId: "Account",
  members: [
    {
      member_id: "Sales",
      name: "Sales",
      status: "Active",
      custom_values: { ExternalCode: "ERP-001" },
    },
  ],
  relationships: [],
  selectedMemberId: "Sales",
  metadataRevision: 46,
  onSelectedMember: () => undefined,
  onChanged: async () => undefined,
};

it.each(["members", "relationships"] as const)(
  "preserves multiline text when opening and appending in %s",
  async (mode) => {
    const writes: Array<Record<string, any>> = [];
    const source = "First line\r\nSecond line\nThird line";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("multiline");
        const body = JSON.parse(String(init?.body));
        if (
          body.program.function === "metadata.member.list" &&
          body.program.arguments.dimension === "Account"
        )
          return memberValueReadResponse(
            body,
            [
              {
                ...replayProps.members[0],
                custom_values: { ExternalCode: source },
              },
            ],
            46,
          );
        if (body.program.function === "metadata.attribute-definition.list")
          return attributeResponse();
        writes.push(body);
        return attributeMutationResponse(body);
      }),
    );
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode={mode}
        members={[
          {
            member_id: "Sales",
            name: "Sales",
            status: "Active",
            custom_values: { ExternalCode: source },
          },
        ]}
        relationships={[
          {
            relationship_id: "sales-total",
            dimension_id: "Account",
            name: "Sales placement",
            parent_member_id: "TotalAccount",
            child_member_id: "Sales",
            status: "Active",
            custom_values: { ExternalCode: source },
          },
        ]}
      />,
    );
    fireEvent.click(
      await (mode === "members"
        ? findLoadedGridCell(`External Code for Sales`)
        : screen.findByLabelText(`External Code for Sales placement`)),
    );
    const editor = screen.getByLabelText("Typed value");
    expect(editor).toHaveValue("First line\nSecond line\nThird line");
    expect(writes).toHaveLength(0);
    fireEvent.change(editor, {
      target: { value: "First line\nSecond line\nThird line appended" },
    });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Save value" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Save value" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].program.arguments.value).toBe(source + " appended");
    expect(writes[0].program.arguments.scope).toBe(
      mode === "members" ? "Member" : "Relationship",
    );
  },
);

function attributeResponse(revision = 46) {
  return new Response(
    JSON.stringify({
      result: {
        rows: [
          {
            attribute_id: "ExternalCode",
            display_name: "External Code",
            value_type: "Text",
            validation_constraints: {},
            status: "Active",
            state_token: "a".repeat(64),
          },
        ],
        hasMore: false,
        nextAfterAttributeId: null,
        metadataRevision: revision,
      },
    }),
  );
}

it("restores a grid draft without its review and replays an uncertain write with its original key", async () => {
  const writes: Array<Record<string, any>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("d");
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, replayProps.members, 46);
      if (body.program.function === "metadata.attribute-definition.list")
        return attributeResponse();
      writes.push(body);
      if (writes.length === 1) throw new Error("Response interrupted");
      return attributeMutationResponse(body);
    }),
  );
  const first = render(<MetadataMemberGrid {...replayProps} mode="members" />);
  fireEvent.click(await findLoadedGridCell("External Code for Sales"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "ERP-002" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  expect(
    await screen.findByRole("region", { name: "Attribute save status" }),
  ).toHaveTextContent("unconfirmed");
  first.unmount();

  render(<MetadataMemberGrid {...replayProps} mode="members" />);
  await waitFor(() =>
    expect(screen.getByLabelText("Typed value")).toHaveValue("ERP-002"),
  );
  const retry = screen.getByRole("button", { name: "Retry original save" });
  await waitFor(() => expect(retry).toBeEnabled());
  expect(
    screen.queryByRole("button", { name: "Save value" }),
  ).not.toBeInTheDocument();
  expect(
    within(
      screen.getByRole("complementary", { name: "Attribute cell editor" }),
    ).getByRole("region", { name: "Attribute save status" }),
  ).toBeVisible();
  fireEvent.click(retry);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[1].program.arguments.expectedMetadataRevision).toBe(46);
});

it("preserves a draft but removes its review when access changes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, replayProps.members, 46);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const { rerender } = render(<MetadataMemberGrid {...replayProps} />);
  fireEvent.click(await findLoadedGridCell("External Code for Sales"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "ERP-002" },
  });
  const review = screen.getByRole("button", { name: "Save value" });

  rerender(
    <MetadataMemberGrid
      {...replayProps}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  expect(screen.getByLabelText("Typed value")).toHaveValue("ERP-002");

  expect(review).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
});

it.each([false, true])(
  "keeps a concurrency refusal local, preserves chosen focus=%s, and explicitly reviews current values without writing",
  async (moveFocus) => {
    let revision = 46;
    const writes: any[] = [];
    let admissions = 0;
    let finishRefusal: () => void = () => undefined;
    const load = vi.fn(async () => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        if (String(path) === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse(admissions === 1 ? "b" : "c");
        }
        const body = JSON.parse(String(init?.body));
        if (
          body.program.function === "metadata.member.list" &&
          body.program.arguments.dimension === "Account"
        )
          return memberValueReadResponse(body, serverMembers, revision);
        if (body.program.function === "metadata.attribute-definition.list")
          return attributeResponse(revision);
        writes.push(body);
        if (writes.length === 1)
          return new Promise<Response>((resolve) => {
            finishRefusal = () =>
              resolve(
                Response.json(
                  {
                    error: "Stale metadata revision",
                    code: "STALE_METADATA_REVISION",
                    retryable: false,
                  },
                  { status: 400 },
                ),
              );
          });
        return attributeMutationResponse(body);
      }),
    );
    const props = {
      ...replayProps,
      mode: "members" as const,
      onChanged: load,
      catalog: {
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.attribute-values.patch": {},
        },
      },
    };
    let serverMembers = props.members;
    const { rerender } = render(
      <MetadataMemberGrid
        {...props}
        members={serverMembers.map(
          ({ custom_values: _values, ...base }) => base,
        )}
      />,
    );
    fireEvent.paste(await findLoadedGridCell("External Code for Sales"), {
      clipboardData: { getData: () => "My proposed code" },
    });
    const save = screen.getByRole("button", {
      name: "Apply changes atomically",
    });
    save.focus();
    fireEvent.click(save);
    await waitFor(() => expect(save).not.toBeInTheDocument());
    const otherControl = screen.getByRole("searchbox", {
      name: "Search members",
    });
    if (moveFocus) otherControl.focus();
    await act(async () => finishRefusal());
    expect(
      moveFocus
        ? otherControl
        : screen.getByRole("button", { name: "Apply changes atomically" }),
    ).toHaveFocus();
    const panel = within(
      screen.getByRole("complementary", { name: "Member attribute changeset" }),
    );
    expect(await panel.findByRole("alert")).toHaveTextContent(
      "The model changed",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(panel.getByRole("table")).toHaveTextContent("My proposed code");
    await act(async () =>
      fireEvent.click(
        panel.getByRole("button", { name: "Load current values" }),
      ),
    );
    expect(load).toHaveBeenCalledOnce();
    expect(writes).toHaveLength(1);
    revision = 47;
    serverMembers = [
      {
        ...props.members[0],
        custom_values: { ExternalCode: "Concurrent code" },
      },
    ];
    rerender(
      <MetadataMemberGrid
        {...props}
        metadataRevision={revision}
        members={[
          {
            ...props.members[0],
            custom_values: { ExternalCode: "Concurrent code" },
          },
        ]}
      />,
    );
    await waitFor(() =>
      expect(
        panel.getByRole("button", { name: "Review current values" }),
      ).toBeEnabled(),
    );
    fireEvent.click(
      panel.getByRole("button", { name: "Review current values" }),
    );
    await waitFor(() =>
      expect(panel.getByRole("table")).toHaveTextContent("Concurrent code"),
    );
    expect(panel.getByRole("table")).toHaveTextContent("My proposed code");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      panel.queryByRole("button", { name: "Load current values" }),
    ).not.toBeInTheDocument();
    expect(writes).toHaveLength(1);
    expect(admissions).toBe(1);
    await act(async () =>
      fireEvent.click(
        panel.getByRole("button", { name: "Apply changes atomically" }),
      ),
    );
    expect(writes).toHaveLength(2);
    expect(writes[1].program.arguments.expectedMetadataRevision).toBe(47);
    expect(writes[1].program.arguments.rows).toEqual([
      { objectId: "Sales", values: { ExternalCode: "My proposed code" } },
    ]);
    expect(writes[1].idempotencyKey).not.toBe(writes[0].idempotencyKey);
  },
);

it("keeps a later concurrency refusal in original-save recovery without offering a fresh save", async () => {
  const writes: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse("c");
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, replayProps.members, 46);
      if (body.program.function === "metadata.attribute-definition.list")
        return attributeResponse();
      writes.push(body);
      if (writes.length === 1) throw new TypeError("Response lost");
      return Response.json(
        {
          error: "Stale metadata revision",
          code: "STALE_METADATA_REVISION",
          retryable: false,
        },
        { status: 400 },
      );
    }),
  );
  render(<MetadataMemberGrid {...replayProps} mode="members" />);
  fireEvent.click(await findLoadedGridCell("External Code for Sales"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "Keep my proposal" },
  });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Save value" })),
  );
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Retry original save" }),
    ),
  );
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  const panel = within(
    screen.getByRole("complementary", { name: "Attribute cell editor" }),
  );
  expect(
    panel.getByRole("region", { name: "Attribute save status" }),
  ).toHaveTextContent("still unconfirmed");
  expect(
    panel.queryByRole("button", { name: "Save value" }),
  ).not.toBeInTheDocument();
  expect(
    panel.queryByRole("button", { name: "Load current values" }),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("Typed value")).toHaveValue("Keep my proposal");
  expect(screen.getByLabelText("Typed value")).toBeDisabled();
});

it("does not unlock a pending mutation when a concurrent definition refresh finishes", async () => {
  let revision = 46;
  let finishWrite: () => void = () => undefined;
  const started = vi.fn();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("e");
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, replayProps.members, revision);
      if (body.program.function === "metadata.attribute-definition.list")
        return attributeResponse(revision);
      started();
      return new Promise<Response>((resolve) => {
        finishWrite = () => resolve(attributeMutationResponse(body));
      });
    }),
  );
  const { rerender } = render(<MetadataMemberGrid {...replayProps} />);
  fireEvent.click(await findLoadedGridCell("External Code for Sales"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "ERP-002" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(started).toHaveBeenCalledOnce());
  revision = 47;
  await act(async () => {
    rerender(<MetadataMemberGrid {...replayProps} metadataRevision={47} />);
  });
  expect(screen.getByLabelText("Typed value")).toBeDisabled();
  expect(
    screen.queryByRole("button", { name: "Cancel" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Review current values" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/Saving metadata/)).toHaveAttribute("role", "status");
  fireEvent.click(screen.getByLabelText("External Code for Sales"));
  expect(screen.getByLabelText("Typed value")).toHaveValue("ERP-002");
  await act(async () => {
    finishWrite();
  });
  expect(screen.queryByLabelText("Attribute cell editor")).toBeNull();
});

it("shows one routed grid and provides native keyboard-focusable row selection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, replayProps.members, 46);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const selected = vi.fn();
  const relationship = {
    relationship_id: "Sales-Total",
    dimension_id: "Account",
    name: "Sales placement",
    parent_member_id: "Total",
    child_member_id: "Sales",
    status: "Active" as const,
  };
  const props = {
    ...replayProps,
    relationships: [relationship],
    onSelectedMember: selected,
  };
  const { rerender } = render(<MetadataMemberGrid {...props} mode="members" />);
  expect(
    screen.getByRole("table", { name: "Member attribute grid" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("table", {
      name: "Relationship placement attribute grid",
    }),
  ).toBeNull();
  const member = screen.getByRole("button", {
    name: "Select member Sales (Sales)",
  });
  member.focus();
  expect(member).toHaveFocus();
  expect(member.tabIndex).toBe(0);
  fireEvent.click(member);
  expect(selected).toHaveBeenCalledExactlyOnceWith("Sales");
  selected.mockClear();
  rerender(<MetadataMemberGrid {...props} mode="relationships" />);
  expect(
    screen.queryByRole("table", { name: "Member attribute grid" }),
  ).toBeNull();
  expect(
    screen.getByRole("table", {
      name: "Relationship placement attribute grid",
    }),
  ).toBeInTheDocument();
  const placement = screen.getByRole("button", {
    name: /^Select placement of .* — Sales placement$/,
  });
  placement.focus();
  expect(placement).toHaveFocus();
  fireEvent.click(placement);
  expect(selected).toHaveBeenCalledExactlyOnceWith("Sales", relationship);
});

it("keeps backend relationship IDs out of the rendered grid and user search", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => attributeResponse()),
  );
  render(
    <MetadataMemberGrid
      {...replayProps}
      mode="relationships"
      relationships={[
        {
          relationship_id: "opaque-backend-placement-1234567890",
          dimension_id: "Account",
          name: "Sales reporting",
          parent_member_id: "Total",
          child_member_id: "Sales",
          status: "Active",
        },
      ]}
    />,
  );
  expect(screen.queryByText("opaque-backend-placement-1234567890")).toBeNull();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search relationships" }),
    { target: { value: "opaque-backend-placement-1234567890" } },
  );
  expect(
    screen.getByText("No relationships match the current filters."),
  ).toBeInTheDocument();
});

it("windows large member catalogues instead of rendering every row", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              rows: [],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ),
  );
  render(
    <MetadataMemberGrid
      app={app}
      catalog={catalog}
      dimensionId="Account"
      members={Array.from({ length: 120 }, (_, index) => ({
        member_id: `M${String(index).padStart(3, "0")}`,
        name: `Member ${index}`,
        status: "Active",
      }))}
      relationships={[]}
      metadataRevision={46}
      selectedMemberId="M000"
      onSelectedMember={() => undefined}
      onChanged={async () => undefined}
    />,
  );
  expect(await screen.findByText("Rows 1–50")).toBeInTheDocument();
  expect(screen.getByText("Member 49")).toBeInTheDocument();
  expect(screen.queryByText("Member 50")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(screen.getByText("Rows 51–100")).toBeInTheDocument();
  expect(screen.getByText("Member 50")).toBeInTheDocument();
  expect(screen.queryByText("Member 49")).toBeNull();
});

it("filters the complete member snapshot without losing selection or a keyboard-opened cell draft", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, serverMembers, 46);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const selected = vi.fn();
  const serverMembers = Array.from({ length: 120 }, (_, index) => ({
    member_id: `M${String(index).padStart(3, "0")}`,
    name: `Member ${index}`,
    status: index % 2 === 0 ? "Active" : "Inactive",
    custom_values: { ExternalCode: `ERP-${index}` },
  }));
  render(
    <MetadataMemberGrid
      {...replayProps}
      mode="members"
      selectedMemberId="M000"
      onSelectedMember={selected}
      members={serverMembers.map(({ custom_values: _values, ...base }) => base)}
    />,
  );
  const cell = await findLoadedGridCell("External Code for Member 0");
  cell.focus();
  expect(cell).toHaveFocus();
  fireEvent.keyDown(cell, { key: "Enter" });
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "KEEP-DRAFT" },
  });

  const search = screen.getByRole("searchbox", { name: "Search members" });
  search.focus();
  expect(search).toHaveFocus();
  fireEvent.change(search, { target: { value: "m119" } });
  expect(screen.getByText("1 of 120 members")).toBeInTheDocument();
  expect(screen.getByText("Rows 1–1")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Select member Member 0 (M000)" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Select member Member 119 (M119)" }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Typed value")).toHaveValue("KEEP-DRAFT");
  expect(screen.queryByText(/metadata revision 46/)).not.toBeInTheDocument();

  expect(selected).not.toHaveBeenCalled();

  fireEvent.change(search, { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Member status"), {
    target: { value: "Active" },
  });
  expect(screen.getByText("60 of 120 members")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Select member Member 0 (M000)" }),
  ).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(screen.getByText("Rows 51–60")).toBeInTheDocument();
  expect(
    within(
      screen.getByRole("table", { name: "Member attribute grid" }),
    ).getAllByRole("row"),
  ).toHaveLength(11);
  fireEvent.change(screen.getByLabelText("Member status"), {
    target: { value: "Inactive" },
  });
  expect(screen.getByText("Rows 1–50")).toBeInTheDocument();
  expect(screen.getByLabelText("Typed value")).toHaveValue("KEEP-DRAFT");
  fireEvent.change(search, { target: { value: "missing" } });
  expect(screen.getByText("0 of 120 members")).toBeInTheDocument();
  expect(screen.getByText("Rows 0–0")).toBeInTheDocument();
  expect(
    screen.getByText("No members match the current filters."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next rows" })).toBeDisabled();
  expect(screen.getByLabelText("Typed value")).toHaveValue("KEEP-DRAFT");
});

it("filters relationship endpoints across all pages and retains its open draft", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => attributeResponse()),
  );
  const selected = vi.fn();
  render(
    <MetadataMemberGrid
      {...replayProps}
      mode="relationships"
      onSelectedMember={selected}
      relationships={Array.from({ length: 120 }, (_, index) => ({
        relationship_id: `R${String(index).padStart(3, "0")}`,
        dimension_id: "Account",
        name: `Placement ${index}`,
        parent_member_id: `Parent${Math.floor(index / 10)}`,
        child_member_id: `Child${index}`,
        status: index % 2 === 0 ? ("Active" as const) : ("Inactive" as const),
        custom_values: { ExternalCode: `ERP-${index}` },
      }))}
    />,
  );
  fireEvent.keyDown(
    await screen.findByLabelText("External Code for Placement 0"),
    { key: " " },
  );
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "PLACEMENT-DRAFT" },
  });
  const search = screen.getByRole("searchbox", {
    name: "Search relationships",
  });
  fireEvent.change(search, { target: { value: "child119" } });
  expect(
    screen.getByText("1 of 120 relationship placements"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", {
      name: /^Select placement of .* — Placement 119$/,
    }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Typed value")).toHaveValue("PLACEMENT-DRAFT");
  fireEvent.change(search, { target: { value: "parent11" } });
  expect(
    screen.getByText("10 of 120 relationship placements"),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Relationship status"), {
    target: { value: "Active" },
  });
  expect(
    screen.getByText("5 of 120 relationship placements"),
  ).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "" } });
  expect(
    screen.getByText("60 of 120 relationship placements"),
  ).toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: "Next relationship rows" }),
  );
  expect(screen.getByText("Rows 51–60")).toBeInTheDocument();
  expect(
    within(
      screen.getByRole("table", {
        name: "Relationship placement attribute grid",
      }),
    ).getAllByRole("row"),
  ).toHaveLength(11);
  fireEvent.change(search, { target: { value: "placement 118" } });
  expect(screen.getByText("Rows 1–1")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Previous relationship rows" }),
  ).toBeDisabled();
  expect(screen.getByLabelText("Typed value")).toHaveValue("PLACEMENT-DRAFT");
  expect(selected).not.toHaveBeenCalled();
});

it("creates a member with exact details from its creation panel", async () => {
  const writes: Array<Record<string, any>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("member-create");
      const body = JSON.parse(String(init?.body)) as Parameters<
        typeof metadataMutationResponse
      >[0];
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, replayProps.members, 46);
      if (body.program.function === "metadata.attribute-definition.list")
        return attributeResponse();
      writes.push(body);
      return metadataMutationResponse(body);
    }),
  );
  const changed = vi.fn(async () => undefined);
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.member.create": {},
        },
      }}
      onChanged={changed}
      mode="members"
    />,
  );

  fireEvent.click(await screen.findByRole("button", { name: "+ New member" }));
  fireEvent.change(screen.getByLabelText("New member stable ID"), {
    target: { value: "GrossProfit" },
  });
  fireEvent.change(screen.getByLabelText("New member name"), {
    target: { value: "Gross Profit" },
  });
  fireEvent.change(screen.getByLabelText("New member short description"), {
    target: { value: "Revenue less cost of sales\nExcluding transfers" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create member" }));

  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(writes).toHaveLength(1);
  expect(writes[0].program).toEqual({
    languageVersion: 2,
    function: "metadata.member.create",
    arguments: {
      dimensionId: "Account",
      memberId: "GrossProfit",
      name: "Gross Profit",
      shortDescription: "Revenue less cost of sales\nExcluding transfers",
      detailedDescription: "",
      expectedMetadataRevision: 46,
    },
  });
  expect(writes[0].confirmed).toBe(true);
  expect(writes[0].idempotencyKey).toEqual(expect.any(String));
  expect(screen.queryByLabelText("New member stable ID")).toBeNull();
  expect(
    within(
      screen.getByRole("status", { name: "Member creation result" }),
    ).getByText("Gross Profit"),
  ).toBeInTheDocument();
});

it.each(["unavailable", "permission", "revision"])(
  "keeps a member draft but blocks creation when %s changes",
  async (kind) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member.list")
          return memberValueReadResponse(
            body,
            replayProps.members,
            46,
            "Account",
          );
        expect(body.program.function).toBe(
          "metadata.attribute-definition.list",
        );
        return attributeResponse();
      }),
    );
    const createCatalog = {
      ...catalog,
      functions: { ...catalog.functions, "metadata.member.create": {} },
    };
    const props = {
      ...replayProps,
      catalog: createCatalog,
      mode: "members" as const,
    };
    const view = render(<MetadataMemberGrid {...props} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /\+ New member/ }),
    );
    fireEvent.change(screen.getByLabelText("New member stable ID"), {
      target: { value: "GrossMargin" },
    });
    fireEvent.change(screen.getByLabelText("New member name"), {
      target: { value: "Gross margin" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Create member" }),
      ).toBeEnabled(),
    );
    view.rerender(
      <MetadataMemberGrid
        {...props}
        creationDisabled={kind === "unavailable"}
        metadataRevision={kind === "revision" ? 47 : 46}
        catalog={kind === "permission" ? catalog : createCatalog}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Create member" }),
    ).toBeDisabled();
    expect(screen.getByLabelText("New member stable ID")).toHaveValue(
      "GrossMargin",
    );
    expect(screen.getByLabelText("New member name")).toHaveValue(
      "Gross margin",
    );
  },
);

it("focuses member creation and restores its launch control after cancellation", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(
          body,
          replayProps.members,
          46,
          "Account",
        );
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={{
        ...catalog,
        functions: { ...catalog.functions, "metadata.member.create": {} },
      }}
      mode="members"
    />,
  );
  const launch = await screen.findByRole("button", { name: /\+ New member/ });
  fireEvent.click(launch);
  expect(screen.getByLabelText("New member stable ID")).toHaveFocus();
  fireEvent.change(screen.getByLabelText("New member stable ID"), {
    target: { value: "GrossMargin" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Cancel (row|member)/ }));
  expect(screen.getByLabelText("New member stable ID")).toHaveValue(
    "GrossMargin",
  );
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: /Cancel (row|member)/ }));
  expect(screen.queryByLabelText("New member stable ID")).toBeNull();
  expect(launch).toHaveFocus();
});

it("keeps a committed creation distinct from a failed list reread", async () => {
  const effect = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("a");
      if (String(url) === "/api/metadata-action") {
        effect();
        return metadataMutationResponse(JSON.parse(String(init?.body)));
      }
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, replayProps.members, 46);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  render(
    <MetadataMemberGrid
      {...replayProps}
      catalog={{
        ...catalog,
        functions: { ...catalog.functions, "metadata.member.create": {} },
      }}
      mode="members"
      onChanged={async () => {
        throw new Error("Read unavailable");
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "+ New member" }));
  fireEvent.change(screen.getByLabelText("New member stable ID"), {
    target: { value: "GrossMargin" },
  });
  fireEvent.change(screen.getByLabelText("New member name"), {
    target: { value: "Gross margin" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create member" }));
  expect(
    await screen.findByRole("status", { name: "Member creation result" }),
  ).toHaveTextContent("Created Gross margin");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The member was created, but its updated list could not be read.",
  );
  expect(screen.queryByRole("button", { name: "Create member" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Open member Gross margin/ }),
  ).toBeNull();
  expect(effect).toHaveBeenCalledOnce();
});

it.each(["application", "identity"])(
  "offers the newly created member independently of the current filter, scoped to %s",
  async (scope) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) =>
        String(url) === "/api/operation-admission"
          ? operationAdmissionResponse("a")
          : String(url) === "/api/metadata-action"
            ? metadataMutationResponse(JSON.parse(String(init?.body)))
            : attributeResponse(),
      ),
    );
    const selected = vi.fn();
    const changed = vi.fn(async () => undefined);
    const props = {
      ...replayProps,
      catalog: {
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.member.create": {},
          "metadata.member.list": {},
        },
      },
      onChanged: changed,
      onSelectedMember: selected,
      mode: "members" as const,
    };
    const view = render(<MetadataMemberGrid {...props} />);
    fireEvent.change(screen.getByLabelText("Search members"), {
      target: { value: "Revenue" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "+ New member" }),
    );
    fireEvent.change(screen.getByLabelText("New member stable ID"), {
      target: { value: "GrossMargin" },
    });
    fireEvent.change(screen.getByLabelText("New member name"), {
      target: { value: "Gross margin" },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Create member" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create member" }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    view.rerender(
      <MetadataMemberGrid
        {...props}
        members={[
          ...props.members,
          { member_id: "GrossMargin", name: "Gross margin", status: "Active" },
        ]}
      />,
    );
    const open = await screen.findByRole("button", {
      name: "Open member Gross margin",
    });
    expect(screen.getByLabelText("Search members")).toHaveValue("Revenue");
    expect(screen.getByText("Not in the filtered list.")).toBeInTheDocument();
    fireEvent.click(open);
    expect(selected).toHaveBeenCalledWith("GrossMargin");
    view.rerender(
      <MetadataMemberGrid
        {...props}
        app={
          scope === "application"
            ? { ...app, applicationId: "other-app" }
            : props.app
        }
        catalog={
          scope === "identity"
            ? {
                ...props.catalog,
                applicationAccess: {
                  ...props.catalog.applicationAccess,
                  subjectId: "other-user",
                },
              }
            : props.catalog
        }
      />,
    );
    expect(
      screen.queryByRole("status", { name: "Member creation result" }),
    ).toBeNull();
  },
);

it("restores a dimension's filters, row window and explicit empty column choice with fresh records", async () => {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program.function);
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(
          body,
          members,
          46,
          body.program.arguments.dimension,
        );
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const members = Array.from({ length: 65 }, (_, i) => ({
    member_id: `M${i}`,
    name: `Regional account ${i}`,
    status: "Active",
    custom_values: { ExternalCode: `ERP-${i}` },
  }));
  const fixture = (
    shown = true,
    dimensionId = "Account",
    authority = catalog,
    identity = "alice",
    rows = members,
  ) => (
    <ViewMemoryProvider identity={identity}>
      {shown && (
        <MetadataMemberGrid
          {...replayProps}
          catalog={authority}
          dimensionId={dimensionId}
          members={rows}
          mode="members"
          selectedMemberId=""
        />
      )}
    </ViewMemoryProvider>
  );
  const page = render(fixture());
  await screen.findByLabelText("External Code for Regional account 0");
  fireEvent.change(screen.getByLabelText("Search members"), {
    target: { value: "Regional" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: /Member status/ }), {
    target: { value: "Active" },
  });
  fireEvent.click(screen.getByLabelText("Descriptions"));
  fireEvent.click(screen.getByRole("checkbox", { name: "External Code" }));
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  page.rerender(fixture(false));
  page.rerender(fixture());
  await screen.findByRole("checkbox", { name: "External Code" });
  expect(screen.getByLabelText("Search members")).toHaveValue("Regional");
  expect(screen.getByRole("combobox", { name: /Member status/ })).toHaveValue(
    "Active",
  );
  expect(screen.getByLabelText("Descriptions")).toBeChecked();
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  expect(
    screen.getByRole("checkbox", { name: "External Code" }),
  ).not.toBeChecked();
  expect(
    screen.queryByRole("columnheader", { name: "External Code" }),
  ).not.toBeInTheDocument();
  page.rerender(fixture(true, "Entity"));
  expect(screen.getByLabelText("Search members")).toHaveValue("");
  page.rerender(fixture(true, "Account"));
  expect(screen.getByLabelText("Search members")).toHaveValue("Regional");
  page.rerender(
    fixture(true, "Account", {
      ...catalog,
      revisions: { ...catalog.revisions, security: 2 },
    }),
  );
  expect(screen.getByLabelText("Search members")).toHaveValue("");
  page.rerender(fixture(true, "Account", catalog));
  expect(screen.getByLabelText("Search members")).toHaveValue("Regional");
  // A current completed result with fewer records clamps the page, not the filter.
  page.rerender(
    fixture(true, "Account", catalog, "alice", members.slice(0, 3)),
  );
  expect(screen.getByText("Rows 1–3")).toBeVisible();
  expect(screen.getByLabelText("Search members")).toHaveValue("Regional");
  page.rerender(fixture(true, "Account", catalog, "bob"));
  expect(screen.getByLabelText("Search members")).toHaveValue("");
  expect(
    calls.every((fn) =>
      ["metadata.attribute-definition.list", "metadata.member.list"].includes(
        fn,
      ),
    ),
  ).toBe(true);
});

it("keeps presentation choices across metadata saves and resets them for changed native view authority", async () => {
  let revision = 46;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(
          body,
          replayProps.members,
          revision,
          "Account",
        );
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse(revision);
    }),
  );
  const fixture = (accessContext: string, metadataViewContext: string) => (
    <ViewMemoryProvider identity="alice">
      <MetadataMemberGrid
        {...replayProps}
        mode="members"
        metadataRevision={revision}
        catalog={{
          ...catalog,
          accessContext,
          metadataViewContext,
          revisions: { ...catalog.revisions, metadata: revision },
        }}
      />
    </ViewMemoryProvider>
  );
  const page = render(fixture("a".repeat(64), "c".repeat(64)));
  await screen.findByRole("checkbox", { name: "External Code" });
  fireEvent.change(screen.getByLabelText("Search members"), {
    target: { value: "Sales" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: /Member status/ }), {
    target: { value: "Active" },
  });
  fireEvent.click(screen.getByLabelText("Descriptions"));
  fireEvent.click(screen.getByRole("checkbox", { name: "External Code" }));
  revision = 47;
  page.rerender(fixture("b".repeat(64), "c".repeat(64)));
  expect(screen.getByLabelText("Search members")).toHaveValue("Sales");
  expect(screen.getByRole("combobox", { name: /Member status/ })).toHaveValue(
    "Active",
  );
  expect(screen.getByLabelText("Descriptions")).toBeChecked();
  await waitFor(() =>
    expect(
      screen.getByRole("checkbox", { name: "External Code" }),
    ).not.toBeChecked(),
  );
  // A membership change can leave all application revision numbers unchanged.
  page.rerender(fixture("d".repeat(64), "e".repeat(64)));
  expect(screen.getByLabelText("Search members")).toHaveValue("");
  expect(screen.getByRole("combobox", { name: /Member status/ })).toHaveValue(
    "",
  );
  expect(screen.getByLabelText("Descriptions")).not.toBeChecked();
});

it("does not erase a remembered relationship page while current hierarchy rows are loading", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => attributeResponse()),
  );
  const relationships = Array.from({ length: 65 }, (_, i) => ({
    relationship_id: `r${i}`,
    dimension_id: "Account",
    parent_member_id: "Sales",
    child_member_id: "Sales",
    status: "Active" as const,
  }));
  const fixture = (shown = true, ready = true, hierarchyId = "main") => (
    <ViewMemoryProvider identity="alice">
      {shown && (
        <MetadataMemberGrid
          {...replayProps}
          mode="relationships"
          hierarchyId={hierarchyId}
          relationshipsReady={ready}
          relationships={ready ? relationships : []}
        />
      )}
    </ViewMemoryProvider>
  );
  const page = render(fixture());
  await screen.findByRole("checkbox", { name: "External Code" });
  fireEvent.click(
    screen.getByRole("button", { name: "Next relationship rows" }),
  );
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  page.rerender(fixture(false));
  page.rerender(fixture(true, false));
  page.rerender(fixture());
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  page.rerender(fixture(true, true, "alternate"));
  expect(screen.getByText("Rows 1–50")).toBeVisible();
});

it("reveals a newly selected member while preserving an unchanged selection's working page", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, members, 46, "Account");
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const members = Array.from({ length: 65 }, (_, i) => ({
    member_id: `M${i}`,
    name: `Regional account ${i}`,
    status: "Active",
  }));
  const fixture = (selected = "M0", shown = true) => (
    <ViewMemoryProvider identity="alice">
      {shown && (
        <MetadataMemberGrid
          {...replayProps}
          members={members}
          mode="members"
          selectedMemberId={selected}
        />
      )}
    </ViewMemoryProvider>
  );
  const page = render(fixture());
  await screen.findByRole("checkbox", { name: "External Code" });
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  page.rerender(fixture("M0", false));
  page.rerender(fixture());
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  page.rerender(fixture("M1"));
  expect(screen.getByText("Rows 1–50")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Search members"), {
    target: { value: "account 6" },
  });
  page.rerender(fixture("M2"));
  expect(screen.getByLabelText("Search members")).toHaveValue("account 6");
  fireEvent.click(screen.getByRole("button", { name: "Show member in list" }));
  expect(screen.getByLabelText("Search members")).toHaveValue("");
  expect(
    screen.getByRole("button", {
      name: "Select member Regional account 2 (M2)",
    }),
  ).toBeVisible();
});

it("reveals the exact shared placement and leaves filtered-out selection recovery explicit", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => attributeResponse()),
  );
  const relationships = Array.from({ length: 65 }, (_, i) => ({
    relationship_id: `r${i}`,
    name: `Placement ${i}`,
    dimension_id: "Account",
    parent_member_id: `P${i}`,
    child_member_id: "Sales",
    status: "Active" as const,
  }));
  const fixture = (selected = "r60", shown = true) => (
    <ViewMemoryProvider identity="alice">
      {shown && (
        <MetadataMemberGrid
          {...replayProps}
          relationships={relationships}
          hierarchyId="main"
          mode="relationships"
          selectedRelationshipId={selected}
        />
      )}
    </ViewMemoryProvider>
  );
  const page = render(fixture());
  await screen.findByRole("checkbox", { name: "External Code" });
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  expect(screen.getAllByRole("button", { pressed: true })).toHaveLength(1);
  expect(
    screen.getByRole("button", {
      name: /^Select placement of .* — Placement 60$/,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(
    screen.getByRole("button", { name: "Previous relationship rows" }),
  );
  page.rerender(fixture("r60", false));
  page.rerender(fixture());
  expect(screen.getByText("Rows 1–50")).toBeVisible();
  page.rerender(fixture("r61"));
  expect(screen.getByText("Rows 51–65")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Search relationships"), {
    target: { value: "Placement 1" },
  });
  page.rerender(fixture("r62"));
  expect(screen.getByLabelText("Search relationships")).toHaveValue(
    "Placement 1",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Show placement in list" }),
  );
  expect(screen.getByLabelText("Search relationships")).toHaveValue("");
  expect(
    screen.getByRole("button", {
      name: /^Select placement of .* — Placement 62$/,
    }),
  ).toHaveAttribute("aria-pressed", "true");
});

it.each(["security", "read-context"])(
  "excludes late attribute definitions after a %s change",
  async (change) => {
    const pending: Array<(response: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member.list")
          return Promise.resolve(
            memberValueReadResponse(body, replayProps.members, 46),
          );
        expect(body.program.function).toBe(
          "metadata.attribute-definition.list",
        );
        return new Promise<Response>((resolve) => pending.push(resolve));
      }),
    );
    const fixture = (security: number) => (
      <ViewMemoryProvider identity="alice">
        <MetadataMemberGrid
          {...replayProps}
          catalog={{
            ...catalog,
            accessContext: String(security).repeat(64),
            metadataViewContext: "a".repeat(64),
            revisions: {
              ...catalog.revisions,
              security: change === "security" ? security : 1,
            },
          }}
          mode="members"
        />
      </ViewMemoryProvider>
    );
    const page = render(fixture(1));
    await waitFor(() => expect(pending).toHaveLength(2));
    page.rerender(fixture(2));
    await waitFor(() => expect(pending).toHaveLength(4));
    const response = (name: string) =>
      Response.json({
        result: {
          rows: [
            {
              attribute_id: name,
              display_name: name,
              value_type: "Text",
              validation_constraints: {},
              status: "Active",
              state_token: "a".repeat(64),
            },
          ],
          hasMore: false,
          nextAfterAttributeId: null,
          metadataRevision: 46,
        },
      });
    await act(async () => {
      pending[2](response("Current field"));
      pending[3](response("Current field"));
    });
    expect(
      await screen.findByRole("checkbox", { name: "Current field" }),
    ).toBeChecked();
    await act(async () => {
      pending[0](response("Previous field"));
      pending[1](response("Previous field"));
    });
    expect(
      screen.queryByRole("checkbox", { name: "Previous field" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: "Current field" }),
    ).toBeChecked();
  },
);

it("bounds parent previews, preserves exact placement actions and restores expansion by hierarchy and authority", async () => {
  const select = vi.fn();
  const parentMembers = ["P1", "P2", "P3", "P4"].map((id) => ({
    member_id: id,
    name: `Parent ${id}`,
    status: "Active",
  }));
  const children = ["A", "B"].map((id) => ({
    member_id: id,
    name: `Child ${id}`,
    status: "Active",
  }));
  const relationships = parentMembers.map((p, i) => ({
    relationship_id: `edge-${i}`,
    dimension_id: "Account",
    parent_member_id: p.member_id,
    child_member_id: "A",
    status: "Active" as const,
  }));
  const props = {
    ...replayProps,
    catalog: { ...catalog, functions: {} },
    members: [...children, ...parentMembers],
    relationships,
    selectedMemberId: "",
    onSelectedMember: select,
    mode: "members" as const,
    relationshipsReady: true,
    placementContext: { label: "Main", state: "ready" as const },
  };
  const display = (hierarchyId = "main", visible = true, security = 1) => (
    <ViewMemoryProvider identity="parent-reader">
      {visible && (
        <MetadataMemberGrid
          {...props}
          hierarchyId={hierarchyId}
          catalog={{
            ...props.catalog,
            revisions: { ...catalog.revisions, security },
          }}
        />
      )}
    </ViewMemoryProvider>
  );
  const { rerender } = render(display());
  expect(
    screen.getAllByRole("button", { name: /^Open placement/ }),
  ).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", { name: /^Show 2 more parents for Child A/ }),
  );
  expect(select).not.toHaveBeenCalled();
  expect(
    screen.getAllByRole("button", { name: /^Open placement/ }),
  ).toHaveLength(4);
  const target = screen.getByRole("button", {
    name: "Open placement of Child A under Parent P4 P4 in Main",
  });
  fireEvent.click(target);
  expect(select).toHaveBeenLastCalledWith("A", relationships[3]);
  rerender(display("main", false));
  rerender(display());
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Open placement of Child A under Parent P4 P4 in Main",
      }),
    ).toHaveFocus(),
  );
  expect(
    screen.getByRole("button", { name: /^Show fewer parents/ }),
  ).toHaveAttribute("aria-expanded", "true");
  rerender(display("alternate"));
  expect(
    screen.getAllByRole("button", { name: /^Open placement/ }),
  ).toHaveLength(2);
  rerender(display());
  expect(
    screen.getAllByRole("button", { name: /^Open placement/ }),
  ).toHaveLength(4);
  rerender(display("main", true, 2));
  expect(
    screen.getAllByRole("button", { name: /^Open placement/ }),
  ).toHaveLength(2);
});

it("does not steal focus when the user starts filtering while parent placements reload", async () => {
  const relationships = [1, 2, 3].map((i) => ({
    relationship_id: `edge-${i}`,
    dimension_id: "Account",
    parent_member_id: `P${i}`,
    child_member_id: "Sales",
    status: "Active" as const,
  }));
  const props = {
    ...replayProps,
    catalog: { ...catalog, functions: {} },
    members: [
      ...replayProps.members,
      ...[1, 2, 3].map((i) => ({
        member_id: `P${i}`,
        name: `Parent ${i}`,
        status: "Active",
      })),
    ],
    relationships,
    mode: "members" as const,
    hierarchyId: "main",
  };
  const display = (visible = true, ready = true) => (
    <ViewMemoryProvider identity="parent-delayed">
      {visible && (
        <MetadataMemberGrid
          {...props}
          relationshipsReady={ready}
          placementContext={{
            label: "Main",
            state: ready ? "ready" : "loading",
          }}
        />
      )}
    </ViewMemoryProvider>
  );
  const { rerender } = render(display());
  fireEvent.click(screen.getByRole("button", { name: /^Show 1 more parent/ }));
  fireEvent.click(
    screen.getByRole("button", {
      name: "Open placement of Sales under Parent 3 P3 in Main",
    }),
  );
  rerender(display(false));
  rerender(display(true, false));
  const search = screen.getByRole("searchbox", { name: "Search members" });
  search.focus();
  fireEvent.keyDown(search, { key: "S" });
  fireEvent.change(search, { target: { value: "Sales" } });
  rerender(display());
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Open placement of Sales under Parent 3 P3 in Main",
      }),
    ).toBeVisible(),
  );
  expect(search).toHaveFocus();
  expect(search).toHaveValue("Sales");
});

it.each(["none", "read", "write"])(
  "connects an unreadable created member to its exact access target with %s capability",
  async (permission) => {
    const effects = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("a");
        if (url === "/api/metadata-action") {
          effects();
          return metadataMutationResponse(JSON.parse(String(init?.body)));
        }
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member.list")
          return memberValueReadResponse(body, replayProps.members, 46);
        expect(body.program.function).toBe(
          "metadata.attribute-definition.list",
        );
        return attributeResponse();
      }),
    );
    const selected = vi.fn();
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode="members"
        onSelectedMember={selected}
        onChanged={async () => undefined}
        catalog={{
          ...catalog,
          functions: {
            ...catalog.functions,
            "metadata.member.create": {},
            ...(permission !== "none"
              ? { "security.application.member-tags.read": {} }
              : {}),
            ...(permission === "write"
              ? { "metadata.member.security-string.set": {} }
              : {}),
          },
        }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "+ New member" }),
    );
    fireEvent.change(screen.getByLabelText("New member stable ID"), {
      target: { value: "GrossMargin" },
    });
    fireEvent.change(screen.getByLabelText("New member name"), {
      target: { value: "Gross margin" },
    });
    const create = screen.getByRole("button", { name: "Create member" });
    create.focus();
    fireEvent.click(create);
    expect(
      await screen.findByRole("status", { name: "Member creation result" }),
    ).toHaveTextContent("Created Gross margin");
    expect(selected).not.toHaveBeenCalled();
    if (permission === "none") {
      expect(
        screen.queryByRole("button", { name: /^(Set|View) member access$/ }),
      ).not.toBeInTheDocument();
    } else {
      const action = screen.getByRole("button", {
        name:
          permission === "write" ? "Set member access" : "View member access",
      });
      await waitFor(() => expect(action).toBeEnabled());
      expect(action).toHaveFocus();
      fireEvent.click(action);
      expect(selected).toHaveBeenCalledWith("GrossMargin");
    }
    expect(effects).toHaveBeenCalledOnce();
  },
);

it.each(["members", "relationships"] as const)(
  "attribute discovery distinguishes unavailable access from an empty %s catalogue",
  (mode) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(
      <MetadataMemberGrid
        {...replayProps}
        mode={mode}
        catalog={{ ...catalog, functions: {} }}
      />,
    );
    expect(
      screen.queryByText(/No active .* attributes are defined/),
    ).toBeNull();
    expect(
      screen.getByText(
        "Attribute columns are unavailable with your current access.",
      ),
    ).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    if (mode === "members")
      expect(screen.getByLabelText("Descriptions")).toBeEnabled();
  },
);

it.each(["members", "relationships"] as const)(
  "attribute discovery reports empty %s only after both current reads complete",
  async (mode) => {
    const pending: Array<(response: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))),
    );
    render(<MetadataMemberGrid {...replayProps} mode={mode} />);
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(
      screen.queryByText(/No active .* attributes are defined/),
    ).toBeNull();
    expect(screen.getByText("Loading attribute columns…")).toBeInTheDocument();
    await act(async () =>
      pending.forEach((resolve) =>
        resolve(
          Response.json({
            result: {
              rows: [],
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 46,
            },
          }),
        ),
      ),
    );
    expect(
      screen.getByText(
        `No active ${mode === "members" ? "member" : "relationship"} attributes are defined.`,
      ),
    ).toBeInTheDocument();
  },
);

it("attribute discovery retries a failed read without erasing column preferences or claiming an empty catalogue", async () => {
  let fail = true;
  const fetch = vi.fn(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.program.function === "metadata.member.list")
      return memberValueReadResponse(body, replayProps.members, 46);
    expect(body.program.function).toBe("metadata.attribute-definition.list");
    return fail
      ? Response.json({ error: "Attribute read unavailable" }, { status: 400 })
      : attributeResponse();
  });
  vi.stubGlobal("fetch", fetch);
  const refresh = vi.fn(async () => undefined);
  render(
    <MetadataMemberGrid {...replayProps} mode="members" onChanged={refresh} />,
  );
  const retry = await screen.findByRole("button", {
    name: "Retry attribute columns",
  });
  expect(screen.queryByText(/No active .* attributes are defined/)).toBeNull();
  expect(
    screen.getByText("Attribute columns could not be loaded."),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Search members"), {
    target: { value: "Sales" },
  });
  fireEvent.click(screen.getByLabelText("Descriptions"));
  fail = false;
  fireEvent.click(retry);
  expect(
    await screen.findByRole("checkbox", { name: "External Code" }),
  ).toBeChecked();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Search members")).toHaveValue("Sales");
  expect(screen.getByLabelText("Descriptions")).toBeChecked();
  expect(
    screen.queryByRole("button", { name: "Retry attribute columns" }),
  ).toBeNull();
});

it("attribute discovery rejects a different metadata revision before presenting or selecting its columns", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => attributeResponse(47)),
  );
  render(<MetadataMemberGrid {...replayProps} mode="members" />);
  expect(
    await screen.findByRole("button", { name: "Retry attribute columns" }),
  ).toBeEnabled();
  expect(screen.queryByRole("checkbox", { name: "External Code" })).toBeNull();
  expect(screen.queryByText(/No active .* attributes are defined/)).toBeNull();
});

it("attribute discovery never replays an old retry after switching applications", async () => {
  let finishRefresh!: () => void;
  const refresh = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishRefresh = resolve;
      }),
  );
  const reads: Array<{ application: string; signal: AbortSignal }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, replayProps.members, 46);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      reads.push({ application: body.applicationId, signal: init.signal });
      return body.applicationId === "app"
        ? Response.json({ error: "Unavailable" }, { status: 400 })
        : attributeResponse();
    }),
  );
  const show = (id: string) => (
    <MetadataMemberGrid
      {...replayProps}
      app={{ ...app, applicationId: id }}
      mode="members"
      onChanged={refresh}
    />
  );
  const mounted = render(show("app"));
  const retry = await screen.findByRole("button", {
    name: "Retry attribute columns",
  });
  fireEvent.click(screen.getByText("Columns"));
  retry.focus();
  fireEvent.click(retry);
  expect(screen.getByText("Columns")).toHaveFocus();
  expect(screen.getByText("Loading attribute columns…")).toBeInTheDocument();
  mounted.rerender(show("other"));
  expect(
    await screen.findByRole("checkbox", { name: "External Code" }),
  ).toBeChecked();
  await findLoadedGridCell("External Code for Sales");
  const completed = reads.length;
  await act(async () => finishRefresh());
  expect(reads).toHaveLength(completed);
  expect(reads.map((r) => r.application)).toEqual([
    "app",
    "app",
    "other",
    "other",
  ]);
  expect(screen.getByRole("checkbox", { name: "External Code" })).toBeChecked();
});

it("attribute discovery cancels the other scope when one read fails", async () => {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, init) => {
      signals.push(init.signal);
      const body = JSON.parse(init.body);
      if (body.program.arguments.scope === "Member")
        return Promise.resolve(
          Response.json({ error: "Unavailable" }, { status: 400 }),
        );
      return new Promise<Response>((_resolve, reject) =>
        init.signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        ),
      );
    }),
  );
  render(<MetadataMemberGrid {...replayProps} mode="members" />);
  await screen.findByRole("button", { name: "Retry attribute columns" });
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
});

it("reads and searches descriptions independently of access controls and member selection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member.list")
        return memberValueReadResponse(body, serverMembers, 46, "Account");
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse();
    }),
  );
  const select = vi.fn();
  const editAccess = vi.fn();
  const description =
    "Commercial purpose\n" +
    "Regional planning context. ".repeat(6) +
    "purpose-tail";
  const serverMembers = [
    { ...replayProps.members[0], short_description: description },
    {
      member_id: "Costs",
      name: "Costs",
      status: "Active",
      short_description: "Operating costs",
      custom_values: {},
    },
  ];
  render(
    <MetadataMemberGrid
      {...replayProps}
      mode="members"
      selectedMemberId=""
      members={serverMembers.map(({ custom_values: _values, ...base }) => base)}
      onSelectedMember={select}
      onEditSecurityString={editAccess}
    />,
  );
  await findLoadedGridCell("External Code for Sales");
  fireEvent.click(screen.getByRole("checkbox", { name: "Descriptions" }));
  expect(
    screen.getByRole("columnheader", { name: "Short description" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("columnheader", { name: "Access tags" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Access tags" }));
  expect(
    screen.getByRole("columnheader", { name: "Access tags" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Access tags" }));
  const toggle = screen.getByRole("button", {
    name: "Read full text: Short description for Sales (Sales)",
  });
  fireEvent.click(toggle);
  const content = screen.getByRole("region", { name: "Text value" });
  expect(content.textContent).toBe(description);
  fireEvent.click(content);
  expect(select).not.toHaveBeenCalled();
  expect(editAccess).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(toggle).toHaveFocus();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search members" }), {
    target: { value: "purpose-tail" },
  });
  expect(
    screen.getByRole("button", { name: "Select member Sales (Sales)" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Select member Costs (Costs)" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Select member Sales (Sales)" }),
  );
  expect(select).toHaveBeenCalledWith("Sales");
});

it("reads and finds a placement description without selecting or editing the placement", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => attributeResponse()),
  );
  const select = vi.fn();
  const description =
    "Placement business meaning. ".repeat(5) + "placement-purpose-tail";
  render(
    <MetadataMemberGrid
      {...replayProps}
      mode="relationships"
      selectedMemberId=""
      onSelectedMember={select}
      relationships={[
        {
          relationship_id: "r1",
          dimension_id: "Account",
          parent_member_id: "Total",
          child_member_id: "Sales",
          name: "Commercial rollup",
          status: "Active",
          short_description: description,
        },
      ]}
    />,
  );
  const toggle = await screen.findByRole("button", {
    name: "Read full text: Short description for placement r1",
  });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search relationships" }),
    { target: { value: "placement-purpose-tail" } },
  );
  expect(toggle).toBeInTheDocument();
  fireEvent.click(toggle);
  const content = screen.getByRole("region", { name: "Text value" });
  expect(content.textContent).toBe(description);
  fireEvent.click(content);
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Typed value")).toBeNull();
});

it("does not retarget a copied member rectangle when paging, and restores its exact source view", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body.program.function);
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, members, 46);
      if (body.program.function === "metadata.attribute-definition.list")
        return attributeResponse();
      throw new Error("Selection and copying must not submit an operation.");
    }),
  );
  const members = Array.from({ length: 52 }, (_, index) => {
    const id = String(index + 1).padStart(2, "0");
    return {
      member_id: `M${id}`,
      name: `Member ${id}`,
      status: "Active",
      custom_values: { ExternalCode: `Saved-${id}` },
    };
  });
  const { container } = render(
    <MetadataMemberGrid
      {...replayProps}
      selectedMemberId=""
      members={members}
      mode="members"
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.attribute-values.patch": {},
        },
      }}
    />,
  );
  fireEvent.click(await findLoadedGridCell("External Code for Member 01"));
  fireEvent.click(screen.getByLabelText("External Code for Member 02"), {
    shiftKey: true,
  });
  expect(
    container.querySelectorAll(".metadata-attribute-cell-selected"),
  ).toHaveLength(2);
  const original = vi.fn();
  fireEvent.copy(screen.getByLabelText("External Code for Member 01"), {
    clipboardData: { setData: original },
  });
  expect(original).toHaveBeenCalledWith("text/plain", "Saved-01\nSaved-02\n");

  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  const otherMember = await findLoadedGridCell("External Code for Member 51");
  const nextPageCopy = vi.fn();
  fireEvent.copy(otherMember, {
    clipboardData: { setData: nextPageCopy },
  });
  expect(nextPageCopy).toHaveBeenCalledWith("text/plain", "Saved-51\n");
  expect(
    container.querySelectorAll(".metadata-attribute-cell-selected"),
  ).toHaveLength(0);

  fireEvent.click(screen.getByRole("button", { name: "Previous rows" }));
  const originalMember = await findLoadedGridCell(
    "External Code for Member 01",
  );
  const returnedCopy = vi.fn();
  fireEvent.copy(originalMember, {
    clipboardData: { setData: returnedCopy },
  });
  expect(returnedCopy).toHaveBeenCalledWith(
    "text/plain",
    "Saved-01\nSaved-02\n",
  );
  expect(
    container.querySelectorAll(".metadata-attribute-cell-selected"),
  ).toHaveLength(2);
  expect(
    requests.every((functionName) =>
      ["metadata.attribute-definition.list", "metadata.member.list"].includes(
        functionName,
      ),
    ),
  ).toBe(true);
});

it("retains a member rectangle through a value and label refresh with the same cell identities", async () => {
  let serverRevision = 46;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (
        body.program.function === "metadata.member.list" &&
        body.program.arguments.dimension === "Account"
      )
        return memberValueReadResponse(body, serverMembers, serverRevision);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return attributeResponse(serverRevision);
    }),
  );
  const properties = {
    ...replayProps,
    selectedMemberId: "",
    catalog: { ...catalog, metadataViewContext: "a".repeat(64) },
    members: [1, 2].map((number) => ({
      member_id: `M${number}`,
      name: `Member ${number}`,
      status: "Active",
      custom_values: { ExternalCode: `Saved-${number}` },
    })),
  };
  let serverMembers = properties.members;
  const { rerender } = render(
    <MetadataMemberGrid {...properties} mode="members" />,
  );
  fireEvent.click(await findLoadedGridCell("External Code for Member 1"));
  fireEvent.click(screen.getByLabelText("External Code for Member 2"), {
    shiftKey: true,
  });
  serverRevision = 47;
  serverMembers = properties.members.map((member, index) => ({
    ...member,
    name: `Renamed ${index + 1}`,
    custom_values: { ExternalCode: `Current-${index + 1}` },
  }));
  rerender(
    <MetadataMemberGrid
      {...properties}
      mode="members"
      metadataRevision={47}
      catalog={{
        ...properties.catalog,
        revisions: { ...catalog.revisions, metadata: 47 },
      }}
      members={properties.members.map((member, index) => ({
        ...member,
        name: `Renamed ${index + 1}`,
        custom_values: { ExternalCode: `Current-${index + 1}` },
      }))}
    />,
  );
  const cell = await findLoadedGridCell("External Code for Renamed 1");
  const copied = vi.fn();
  fireEvent.copy(cell, { clipboardData: { setData: copied } });
  expect(copied).toHaveBeenCalledWith("text/plain", "Current-1\nCurrent-2\n");
});

it.each(["filter", "column", "row order", "authority"] as const)(
  "does not copy a previous rectangle after changing %s",
  async (change) => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body.program.function);
        if (
          body.program.function === "metadata.member.list" &&
          body.program.arguments.dimension === "Account"
        )
          return memberValueReadResponse(body, properties.members, 46);
        if (body.program.function !== "metadata.attribute-definition.list")
          throw new Error("Changing a view must not submit an operation.");
        const payload = await attributeResponse().json();
        payload.result.rows.push({
          ...payload.result.rows[0],
          attribute_id: "OtherCode",
          display_name: "Other Code",
        });
        return new Response(JSON.stringify(payload));
      }),
    );
    const properties = {
      ...replayProps,
      selectedMemberId: "",
      members: [1, 2, 3, 4].map((number) => ({
        member_id: `M${number}`,
        name: `${number <= 2 ? "Original" : "Filtered"} ${number}`,
        status: "Active",
        custom_values: {
          ExternalCode: `Saved-${number}`,
          OtherCode: `Other-${number}`,
        },
      })),
    };
    const { container, rerender } = render(
      <MetadataMemberGrid {...properties} mode="members" />,
    );
    fireEvent.click(await findLoadedGridCell("External Code for Original 1"));
    fireEvent.click(screen.getByLabelText("External Code for Original 2"), {
      shiftKey: true,
    });
    expect(
      container.querySelectorAll(".metadata-attribute-cell-selected"),
    ).toHaveLength(2);

    let target = "External Code for Filtered 3";
    let expected = "Saved-3\n";
    if (change === "filter")
      fireEvent.change(screen.getByLabelText("Search members"), {
        target: { value: "Filtered" },
      });
    if (change === "column") {
      fireEvent.click(screen.getByText("Columns", { selector: "summary" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "External Code" }));
      target = "Other Code for Original 1";
      expected = "Other-1\n";
    }
    if (change === "row order")
      rerender(
        <MetadataMemberGrid
          {...properties}
          mode="members"
          members={[
            ...properties.members.slice(2),
            ...properties.members.slice(0, 2),
          ]}
        />,
      );
    if (change === "authority") {
      rerender(
        <MetadataMemberGrid
          {...properties}
          mode="members"
          catalog={{
            ...catalog,
            revisions: { ...catalog.revisions, security: 2 },
          }}
        />,
      );
      target = "External Code for Original 1";
      expected = "Saved-1\n";
    }

    const targetCell = await findLoadedGridCell(target);
    expect(
      container.querySelectorAll(".metadata-attribute-cell-selected"),
    ).toHaveLength(0);
    const copied = vi.fn();
    fireEvent.copy(targetCell, { clipboardData: { setData: copied } });
    expect(copied).toHaveBeenCalledWith("text/plain", expected);
    expect(
      requests.every((functionName) =>
        ["metadata.attribute-definition.list", "metadata.member.list"].includes(
          functionName,
        ),
      ),
    ).toBe(true);
  },
);
