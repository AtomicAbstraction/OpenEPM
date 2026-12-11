import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MetadataMemberGrid } from "./MetadataMemberGrid";
import { findLoadedGridCell, operationAdmissionResponse } from "./test-setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Owned fixture",
  status: "Active",
};
const code = {
  attribute_id: "Code",
  display_name: "Code",
  value_type: "Text",
  validation_constraints: {},
  status: "Active",
  state_token: "a".repeat(64),
};
function fixture(
  values: Record<string, unknown>[],
  bulk = false,
  definitions = [code],
) {
  const writes: any[] = [];
  const state = {
    revision: 46,
    members: values.map((custom_values, index) => ({
      member_id: `member-${index}`,
      name: `Member ${index}`,
      status: "Active",
      custom_values,
    })),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse("b");
      const body = JSON.parse(String(init.body));
      if (body.program.function === "metadata.member.list") {
        expect(body.program.arguments.dimension).toBe("Account");
        expect(body.program.arguments.memberIds).toBeInstanceOf(Array);
        return Response.json({
          result: {
            dimensionId: "Account",
            metadataRevision: state.revision,
            rows: state.members.filter((m) =>
              body.program.arguments.memberIds.includes(m.member_id),
            ),
            nextAfterMemberId: null,
          },
        });
      }
      if (body.program.function === "metadata.attribute-definition.list")
        return Response.json({
          result: {
            rows: body.program.arguments.scope === "Member" ? definitions : [],
            hasMore: false,
            nextAfterAttributeId: null,
            metadataRevision: state.revision,
          },
        });
      writes.push(body);
      return Response.json({
        languageVersion: 2,
        function: body.program.function,
        result: {
          function: body.program.function,
          operationId: body.idempotencyKey,
          metadataRevision: body.program.arguments.expectedMetadataRevision + 1,
          committedRevision: Math.max(
            51,
            body.program.arguments.expectedMetadataRevision + 1,
          ),
          stateToken: "c".repeat(64),
          contentDigest: "c".repeat(64),
          payloadDigest: "d".repeat(64),
          impactDigest: "e".repeat(64),
          duplicate: false,
        },
      });
    }),
  );
  const props = {
    app,
    catalog: {
      applicationAccess: {
        role: "Administrator",
        workspaceAdministrator: false,
        issuer: "fixture",
        subjectId: "operator",
      },
      enabledCapabilities: [],
      functions: {
        "metadata.attribute-definition.list": {},
        "metadata.attribute-value.set": {},
        "metadata.member.list": {},
        ...(bulk ? { "metadata.attribute-values.patch": {} } : {}),
      },
      revisions: { metadata: 46, data: 1, policy: 1, security: 1, commit: 50 },
    },
    dimensionId: "Account",
    members: state.members.map(({ custom_values: _values, ...base }) => base),
    relationships: [],
    metadataRevision: 46,
    selectedMemberId: "member-0",
    onSelectedMember: () => {},
    onChanged: vi.fn(async () => {}),
    mode: "members" as const,
  };
  return { props, writes, state };
}

it("opening present empty text and absence does not create a change", async () => {
  const { props, writes } = fixture([{ Code: "" }, {}]);
  render(<MetadataMemberGrid {...props} />);
  for (const name of ["Member 0", "Member 1"]) {
    fireEvent.click(await findLoadedGridCell(`Code for ${name}`));
    expect(screen.getByLabelText("Typed value")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
  }
  expect(writes).toHaveLength(0);
});

it("can set a present empty Text value without typing a placeholder", async () => {
  const { props, writes } = fixture([{}]);
  render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.click(screen.getByRole("button", { name: "Use empty text" }));
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].program.arguments.value).toBe("");
});

it("clears a present empty value only through the Clear value action", async () => {
  const { props, writes } = fixture([{ Code: "" }]);
  render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.click(screen.getByRole("button", { name: "Clear value" }));
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].program.arguments.value).toBeNull();
});

it("preserves empty Text on untouched members and distinguishes setting empty text from clearing in one batch", async () => {
  const { props, writes } = fixture(
    [{ Code: "old" }, { Code: "" }, { Code: "clear me" }],
    true,
  );
  render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByLabelText("Code for Member 2"));
  fireEvent.click(screen.getByRole("button", { name: "Clear value" }));
  const review = screen.getByRole("table", {
    name: "Pending member attribute changes",
  });
  const rows = within(review).getAllByRole("row");
  expect(rows[1]).toHaveTextContent("Empty text");
  expect(rows[2]).toHaveTextContent("Missing");
  fireEvent.click(
    screen.getByRole("button", { name: "Apply changes atomically" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].program.arguments.rows).toEqual([
    { objectId: "member-0", values: { Code: "" } },
    { objectId: "member-2", values: { Code: null } },
  ]);
});

it("keeps Boolean false and exact Decimal zero unchanged when opened", async () => {
  const definitions = [
    {
      ...code,
      attribute_id: "Flag",
      display_name: "Flag",
      value_type: "Boolean",
    },
    {
      ...code,
      attribute_id: "Rate",
      display_name: "Rate",
      value_type: "Decimal",
    },
  ];
  const { props, writes } = fixture(
    [{ Flag: false, Rate: "0.00000000" }],
    false,
    definitions,
  );
  render(<MetadataMemberGrid {...props} />);
  for (const label of ["Flag for Member 0", "Rate for Member 0"]) {
    fireEvent.click(await findLoadedGridCell(label));
    expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
  }
  expect(screen.getByLabelText("Typed value")).toHaveValue("0.00000000");
  expect(writes).toHaveLength(0);
});

it("retains explicit empty text and clearing in a batch across navigation", async () => {
  const { props, writes } = fixture([{ Code: "Original" }, { Code: "" }], true);
  const first = render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByLabelText("Code for Member 1"));
  fireEvent.click(screen.getByRole("button", { name: "Clear value" }));
  first.unmount();
  render(<MetadataMemberGrid {...props} />);
  await screen.findAllByText("Empty text");
  const save = screen.getByRole("button", { name: "Apply changes atomically" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].program.arguments.rows).toEqual([
    { objectId: "member-0", values: { Code: "" } },
    { objectId: "member-1", values: { Code: null } },
  ]);
});

it("recovers the exact original signed request after its admission cache expires", async () => {
  const { props, writes } = fixture([{ Code: "Original" }]);
  const delegate = globalThis.fetch;
  let admissions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse(admissions++ === 0 ? "d" : "e");
      const response = await delegate(path, init);
      if (String(path) === "/api/metadata-action" && writes.length === 1)
        throw new Error("Response interrupted");
      return response;
    }),
  );
  const first = render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "Changed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Attribute save status" }),
    ).toHaveTextContent("unconfirmed"),
  );
  first.unmount();
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 901_000);
  render(<MetadataMemberGrid {...props} />);
  const retry = await screen.findByRole("button", {
    name: "Retry original save",
  });
  await waitFor(() => expect(retry).toBeEnabled());
  expect(
    screen.queryByRole("button", { name: "Save value" }),
  ).not.toBeInTheDocument();
  fireEvent.click(retry);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual(writes[0]);
  expect(admissions).toBe(1);
});

it("retains the original save when a successful HTTP reply names another operation", async () => {
  const { props, writes } = fixture([{ Code: "Original" }]);
  const delegate = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      const response = await delegate(path, init);
      if (String(path) !== "/api/metadata-action" || writes.length !== 1)
        return response;
      const body = await response.json();
      body.result.operationId = "different-operation";
      return Response.json(body);
    }),
  );
  render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "Changed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Attribute save status" }),
    ).toHaveTextContent("did not confirm"),
  );
  expect(props.onChanged).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Save value" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry original save" }));
  await waitFor(() => expect(props.onChanged).toHaveBeenCalledOnce());
  expect(writes[1]).toEqual(writes[0]);
});

it("requests fresh admission after a definite initial expiry even if the browser clock is behind", async () => {
  const { props, writes } = fixture([{ Code: "Original" }]);
  const delegate = globalThis.fetch;
  let admissions = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse(admissions++ === 0 ? "1" : "2");
      const response = await delegate(path, init);
      if (String(path) === "/api/metadata-action" && writes.length === 1)
        return Response.json(
          { error: "OPERATION_ADMISSION_EXPIRED" },
          { status: 400 },
        );
      return response;
    }),
  );
  render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "Changed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await screen.findByRole("alert");
  const save = screen.getByRole("button", { name: "Save value" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(props.onChanged).toHaveBeenCalledOnce());
  expect(admissions).toBe(2);
  expect(writes).toHaveLength(2);
  expect(writes[1].program).toEqual(writes[0].program);
  expect(writes[1].idempotencyKey).not.toBe(writes[0].idempotencyKey);
  expect(Object.keys(writes[1]).sort()).toEqual([
    "applicationId",
    "confirmed",
    "idempotencyKey",
    "program",
    "workspaceId",
  ]);
});

it("reviews a stale proposal against current values without silently changing or saving it", async () => {
  const { props, writes, state } = fixture([{ Code: "Original" }], true);
  let revision = 46;
  const delegate = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      const response = await delegate(path, init);
      const body = JSON.parse(String(init?.body));
      if (body.program.function !== "metadata.attribute-definition.list")
        return response;
      const reply = await response.json();
      reply.result.metadataRevision = revision;
      return Response.json(reply);
    }),
  );
  const view = render(<MetadataMemberGrid {...props} />);
  fireEvent.click(await findLoadedGridCell("Code for Member 0"));
  fireEvent.change(screen.getByLabelText("Typed value"), {
    target: { value: "Proposed" },
  });
  revision = 47;
  state.revision = revision;
  state.members[0].custom_values = { Code: "Concurrent edit" };
  view.rerender(
    <MetadataMemberGrid
      {...props}
      metadataRevision={47}
      members={props.members}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Apply changes atomically" }),
  ).toBeDisabled();
  const review = screen.getByRole("button", { name: "Review current values" });
  await waitFor(() => expect(review).toBeEnabled());
  fireEvent.click(review);
  expect(writes).toHaveLength(0);
  const changes = screen.getByRole("table", {
    name: "Pending member attribute changes",
  });
  await waitFor(() => expect(changes).toHaveTextContent("Concurrent edit"));
  expect(changes).toHaveTextContent("Proposed");
  expect(screen.getByLabelText("Typed value")).toHaveValue("Proposed");
  fireEvent.click(
    screen.getByRole("button", { name: "Apply changes atomically" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].program.arguments).toEqual({
    scope: "Member",
    dimensionId: "Account",
    expectedMetadataRevision: 47,
    rows: [{ objectId: "member-0", values: { Code: "Proposed" } }],
  });
});

it.each(["missing member", "changed type"])(
  "retains a stale proposal when review finds %s",
  async (caseName) => {
    const { props, writes, state } = fixture([{ Code: "Original" }], true);
    let revision = 46;
    const delegate = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        const response = await delegate(path, init);
        const body = JSON.parse(String(init?.body));
        if (body.program.function !== "metadata.attribute-definition.list")
          return response;
        const reply = await response.json();
        reply.result.metadataRevision = revision;
        if (revision === 47 && caseName === "changed type")
          reply.result.rows = reply.result.rows.map((item: any) => ({
            ...item,
            value_type: "Decimal",
            state_token: "f".repeat(64),
          }));
        return Response.json(reply);
      }),
    );
    const view = render(<MetadataMemberGrid {...props} />);
    fireEvent.click(await findLoadedGridCell("Code for Member 0"));
    fireEvent.change(screen.getByLabelText("Typed value"), {
      target: { value: "Proposed" },
    });
    revision = 47;
    state.revision = revision;
    if (caseName === "missing member") state.members = [];
    view.rerender(
      <MetadataMemberGrid
        {...props}
        metadataRevision={47}
        members={caseName === "missing member" ? [] : props.members}
      />,
    );
    const review = screen.getByRole("button", {
      name: "Review current values",
    });
    await waitFor(() => expect(review).toBeEnabled());
    fireEvent.click(review);
    expect(
      screen.getByRole("table", { name: "Pending member attribute changes" }),
    ).toHaveTextContent("Proposed");
    expect(
      screen.getByRole("button", { name: "Apply changes atomically" }),
    ).toBeDisabled();
    expect(
      screen
        .getAllByRole("alert")
        .some((node) =>
          node.textContent?.includes(
            caseName === "missing member"
              ? "no longer available"
              : "different value type",
          ),
        ),
    ).toBe(true);
    expect(writes).toHaveLength(0);
  },
);

it.each([false, true])(
  "selects exact permitted member text through the existing save path (batch: %s)",
  async (bulk) => {
    const value = "Line one\r\nLine two";
    const { props, writes } = fixture([{}], bulk, [
      {
        ...code,
        validation_constraints: {
          allowedValues: [value, "Line one\nLine two"],
        },
      },
    ]);
    render(<MetadataMemberGrid {...props} />);
    fireEvent.click(await findLoadedGridCell("Code for Member 0"));
    fireEvent.click(
      screen.getByRole("button", { name: "Choose allowed value" }),
    );
    expect(writes).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", {
        name: '"Line\\u0020one\\r\\nLine\\u0020two"',
      }),
    );
    expect(screen.getByLabelText("Typed value")).toHaveValue(
      "Line one\nLine two",
    );
    expect(writes).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", {
        name: bulk ? "Apply changes atomically" : "Save value",
      }),
    );
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].program.arguments).toMatchObject(
      bulk
        ? {
            scope: "Member",
            dimensionId: "Account",
            rows: [{ objectId: "member-0", values: { Code: value } }],
            expectedMetadataRevision: 46,
          }
        : {
            scope: "Member",
            dimensionId: "Account",
            objectId: "member-0",
            attributeId: "Code",
            value,
            expectedMetadataRevision: 46,
          },
    );
  },
);
