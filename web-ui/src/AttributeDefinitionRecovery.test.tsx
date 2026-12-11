import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { AttributeCatalog, type AttributeDefinition } from "./AttributeCatalog";
import { ViewMemoryProvider } from "./view-memory";
import { operationAdmissionResponse } from "./test-setup";
import { resetOperationAdmissionsForTests } from "./api";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Model",
  status: "Active",
};
const catalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    ["list", "create", "update", "status.set", "usage.read"].map((name) => [
      "metadata.attribute-definition." + name,
      {},
    ]),
  ),
  revisions: { metadata: 7, data: 1, policy: 1, security: 1, commit: 7 },
};
const row: AttributeDefinition = {
  attribute_id: "Code",
  default_name: "Code",
  display_name: "External code",
  short_description: "Original description",
  semantic_description: "Stable external identifier",
  value_type: "Text",
  validation_constraints: {},
  status: "Active",
  state_token: "a".repeat(64),
};
type Body = {
  idempotencyKey: string;
  program: { function: string; arguments: Record<string, unknown> };
};
function fixture() {
  const state = {
    rows: [
      row,
      {
        ...row,
        attribute_id: "Rate",
        default_name: "Rate",
        display_name: "Rate",
      },
    ],
    revision: 7,
    writes: [] as Body[],
    admissions: 0,
    reply: null as ((body: Body) => Promise<Response>) | null,
    listReply: null as (() => Promise<Response>) | null,
  };
  function recorded(body: Body, duplicate = false) {
    return Response.json({
      languageVersion: 2,
      function: body.program.function,
      result: {
        function: body.program.function,
        operationId: body.idempotencyKey,
        metadataRevision: state.revision,
        committedRevision: state.revision,
        stateToken: "c".repeat(64),
        payloadDigest: "d".repeat(64),
        impactDigest: "e".repeat(64),
        duplicate,
      },
    });
  }
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission") {
        state.admissions++;
        return operationAdmissionResponse(
          String(state.admissions).padStart(1, "b"),
        );
      }
      const body = JSON.parse(String(init?.body)) as Body;
      const { function: name, arguments: args } = body.program;
      if (name === "metadata.attribute-definition.list") {
        if (state.listReply) return state.listReply();
        return Response.json({
          result: {
            rows: state.rows.filter(
              (item) =>
                (!args.query ||
                  item.attribute_id.includes(String(args.query))) &&
                (!args.status || item.status === args.status),
            ),
            nextAfterAttributeId: null,
            metadataRevision: state.revision,
          },
        });
      }
      if (name === "metadata.attribute-definition.usage.read")
        return Response.json({
          result: {
            valueCount: 0,
            sampleObjectIds: [],
            sampleTruncated: false,
            metadataRevision: state.revision,
          },
        });
      state.writes.push(body);
      if (state.reply) return state.reply(body);
      if (name === "metadata.attribute-definition.create") {
        state.rows = [
          ...state.rows,
          {
            attribute_id: String(args.attributeId),
            default_name: String(args.defaultName),
            display_name: String(args.displayName),
            short_description: String(args.shortDescription),
            semantic_description: String(args.semanticDescription),
            value_type: args.valueType as AttributeDefinition["value_type"],
            validation_constraints: args.validationConstraints as Record<
              string,
              unknown
            >,
            status: "Active",
            state_token: "c".repeat(64),
          },
        ];
      } else
        state.rows = state.rows.map((item) =>
          item.attribute_id !== args.attributeId
            ? item
            : {
                ...item,
                ...(name.endsWith(".update")
                  ? {
                      display_name: String(args.displayName),
                      short_description: String(args.shortDescription),
                      semantic_description: String(args.semanticDescription),
                      value_type:
                        args.valueType as AttributeDefinition["value_type"],
                      validation_constraints:
                        args.validationConstraints as Record<string, unknown>,
                    }
                  : { status: args.status as AttributeDefinition["status"] }),
                state_token: "c".repeat(64),
              },
        );
      state.revision++;
      return recorded(body);
    }),
  );
  const onChanged = vi.fn(async () => {});
  function component(revision = 7) {
    return (
      <AttributeCatalog
        app={app}
        catalog={catalog}
        dimensions={[
          { dimension_id: "Entity", name: "Entity", status: "Active" },
        ]}
        dimensionId="Entity"
        metadataRevision={revision}
        onChanged={onChanged}
        onRequestTransition={(action, preserveDrafts) => {
          expect(preserveDrafts).toBe(true);
          action();
        }}
      />
    );
  }
  return { state, recorded, component, onChanged };
}
async function click(name: string) {
  await act(async () => fireEvent.click(screen.getByRole("button", { name })));
}
function edit(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function fillCreate() {
  fireEvent.click(screen.getByRole("button", { name: "New attribute" }));
  edit("New Attribute stable ID", "BusinessCode");
  edit("New Attribute default name", "Business code");
  edit("New Attribute display name", "Business code");
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([false, true])(
  "continues creating definitions after confirmation and parent refresh (remount=%s)",
  async (remount) => {
    const { state, onChanged } = fixture();
    function Workspace() {
      const [revision, setRevision] = useState(7);
      return (
        <ViewMemoryProvider identity="definition-creator">
          <AttributeCatalog
            app={app}
            catalog={{
              ...catalog,
              metadataViewContext: "b".repeat(64),
              accessContext: (remount ? String(revision) : "a").repeat(64),
              revisions: { ...catalog.revisions, metadata: revision },
            }}
            dimensions={[]}
            dimensionId=""
            metadataRevision={revision}
            onChanged={async () => {
              await onChanged();
              setRevision(state.revision);
            }}
          />
        </ViewMemoryProvider>
      );
    }
    render(<Workspace />);
    await screen.findByRole("button", { name: "External code (Code)" });
    await fillCreate();
    await click("Create");
    await screen.findByRole("button", { name: "Business code (BusinessCode)" });
    const identifier = screen.getByLabelText("New Attribute stable ID");
    await waitFor(() => expect(identifier).toBeEnabled());
    expect(identifier).toHaveValue("");
    expect(
      screen.getByRole("article", { name: "New attribute" }),
    ).toBeVisible();
    expect(
      state.rows.find((item) => item.attribute_id === "BusinessCode")
        ?.display_name,
    ).toBe("Business code");
    edit("New Attribute stable ID", "BudgetNotes");
    edit("New Attribute default name", "Budget notes");
    edit("New Attribute display name", "Budget notes");
    await click("Create");
    await screen.findByRole("button", { name: "Budget notes (BudgetNotes)" });
    await waitFor(() =>
      expect(screen.getByLabelText("New Attribute stable ID")).toBeEnabled(),
    );
    expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue("");
    expect(
      state.writes.map((body) => [
        body.program.function,
        body.program.arguments.attributeId,
        body.program.arguments.expectedMetadataRevision,
      ]),
    ).toEqual([
      ["metadata.attribute-definition.create", "BusinessCode", 7],
      ["metadata.attribute-definition.create", "BudgetNotes", 8],
    ]);
    expect(state.admissions).toBe(2);
    expect(onChanged).toHaveBeenCalledTimes(2);
  },
);

it.each(["current", "unavailable", "older"])(
  "keeps the confirmed edit until its current definition arrives (%s read)",
  async (readOutcome) => {
    const { state, component, onChanged } = fixture();
    let finishContext!: () => void;
    onChanged.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishContext = resolve;
        }),
    );
    render(component());
    await screen.findByLabelText("Code short description");
    edit(
      "Code short description",
      "Saved business description\nwith a second line.",
    );
    expect(
      screen.getByRole("status", { name: "Attribute draft status" }),
    ).toHaveTextContent("1 unsaved");
    await click("Save");
    await waitFor(() => expect(finishContext).toBeTypeOf("function"));
    try {
      expect(state.rows[0].short_description).toBe(
        "Saved business description\nwith a second line.",
      );
      expect(screen.getByLabelText("Code short description")).toHaveValue(
        "Saved business description\nwith a second line.",
      );
      expect(screen.getByLabelText("Code short description")).toBeDisabled();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(
        screen.queryByRole("status", { name: "Attribute draft status" }),
      ).toBeNull();
      expect(state.writes).toHaveLength(1);
      expect(state.admissions).toBe(1);
      if (readOutcome !== "current") {
        state.listReply = async () =>
          readOutcome === "unavailable"
            ? Response.json(
                { code: "READ_TEMPORARILY_UNAVAILABLE" },
                { status: 503 },
              )
            : Response.json({
                result: {
                  rows: [row],
                  nextAfterAttributeId: null,
                  metadataRevision: 7,
                },
              });
      }
    } finally {
      await act(async () => finishContext());
    }
    if (readOutcome !== "current") {
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Recheck attribute definitions" }),
        ).toBeEnabled(),
      );
      expect(screen.queryByLabelText("Code short description")).toBeNull();
      state.listReply = null;
      await click("Recheck attribute definitions");
    }
    await waitFor(() =>
      expect(screen.getByLabelText("Code short description")).toBeEnabled(),
    );
    expect(screen.getByLabelText("Code short description")).toHaveValue(
      "Saved business description\nwith a second line.",
    );
    expect(state.writes).toHaveLength(1);
    expect(state.admissions).toBe(1);
  },
);

it("does not carry a confirmed edit or its late refresh into another application", async () => {
  const { state, component, onChanged } = fixture();
  let finishContext!: () => void;
  onChanged.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishContext = resolve;
      }),
  );
  const view = render(component());
  await screen.findByLabelText("Code short description");
  edit("Code short description", "Saved in the original application");
  await click("Save");
  await waitFor(() => expect(finishContext).toBeTypeOf("function"));
  state.rows = [
    { ...row, short_description: "Other application's definition" },
  ];
  view.rerender(
    <AttributeCatalog
      app={{ ...app, applicationId: "other" }}
      catalog={catalog}
      dimensions={[]}
      dimensionId=""
      metadataRevision={8}
      onChanged={async () => undefined}
    />,
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Code short description")).toHaveValue(
      "Other application's definition",
    ),
  );
  expect(screen.getByLabelText("Code short description")).toBeEnabled();
  const readsBeforeCompletion = vi.mocked(fetch).mock.calls.length;
  await act(async () => finishContext());
  expect(vi.mocked(fetch).mock.calls).toHaveLength(readsBeforeCompletion);
  expect(screen.getByLabelText("Code short description")).toHaveValue(
    "Other application's definition",
  );
  expect(screen.getByLabelText("Code short description")).toBeEnabled();
});

it("keeps another definition and a new draft, then reviews only edited fields against current state", async () => {
  const { state, component } = fixture();
  const view = render(component());
  await screen.findByLabelText("Code display name");
  await fillCreate();
  await click("Close new attribute");
  edit("Code display name", "Saved code");
  await click("Rate");
  edit("Rate display name", "Proposed rate");
  await click("External code (Code)");
  await click("Save");
  await screen.findByRole("button", { name: "Saved code (Code)" });
  await click("New attribute");
  expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue(
    "BusinessCode",
  );
  await click("Close new attribute");
  await click("Rate");
  expect(screen.getByLabelText("Rate display name")).toHaveValue(
    "Proposed rate",
  );
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  state.rows = state.rows.map((item) =>
    item.attribute_id === "Rate"
      ? {
          ...item,
          short_description: "Concurrent description",
          state_token: "f".repeat(64),
        }
      : item,
  );
  state.revision = 9;
  view.rerender(component(9));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Review current definition" }),
    ).toBeEnabled(),
  );
  const comparison = screen.getByRole("region", {
    name: "Proposed changes to Rate",
  });
  expect(comparison.querySelector("details")).toHaveAttribute("open");
  expect(within(comparison).getByRole("table")).toBeVisible();
  await click("Review current definition");
  expect(comparison.querySelector("details")).toHaveAttribute("open");
  expect(state.writes).toHaveLength(1);
  expect(state.admissions).toBe(1);
  expect(screen.getByLabelText("Rate short description")).toHaveValue(
    "Concurrent description",
  );
  expect(screen.getByLabelText("Rate display name")).toHaveValue(
    "Proposed rate",
  );
  await click("Save");
  expect(state.writes[1].program.arguments).toMatchObject({
    expectedStateToken: "f".repeat(64),
    expectedMetadataRevision: 9,
    displayName: "Proposed rate",
    shortDescription: "Concurrent description",
  });
  expect(state.writes[1].idempotencyKey).not.toBe(
    state.writes[0].idempotencyKey,
  );
  await click("New attribute");
  expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue(
    "BusinessCode",
  );
});

it("retains an unrelated reply as unknown and recovers only the original signed request after navigation", async () => {
  const { state, component, recorded, onChanged } = fixture();
  state.reply = async () =>
    Response.json({
      languageVersion: 2,
      function: "metadata.member.create",
      result: {
        operationId: "another-operation",
        metadataRevision: 8,
        committedRevision: 8,
      },
    });
  const first = render(component());
  await screen.findByLabelText("Code display name");
  edit("Code display name", "Keep this separate edit");
  await fillCreate();
  await click("Create");
  expect(onChanged).not.toHaveBeenCalled();
  expect(
    screen.queryByText("The attribute change was applied."),
  ).not.toBeInTheDocument();
  expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue(
    "BusinessCode",
  );
  expect(screen.getByLabelText("New Attribute stable ID")).toBeDisabled();
  expect(
    screen.getByRole("region", { name: "Attribute save status" }),
  ).toHaveTextContent("did not confirm");
  first.unmount();
  resetOperationAdmissionsForTests();
  state.revision = 8;
  state.reply = async (body) => recorded(body, true);
  render(component(8));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Retry original save" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Code display name")).toHaveValue(
    "Keep this separate edit",
  );
  await click("New attribute");
  expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue(
    "BusinessCode",
  );
  expect(screen.getByLabelText("New Attribute stable ID")).toBeDisabled();
  await click("Retry original save");
  expect(state.writes[1]).toEqual(state.writes[0]);
  expect(state.admissions).toBe(1);
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue("");
  await click("Close new attribute");
  expect(screen.getByLabelText("Code display name")).toHaveValue(
    "Keep this separate edit",
  );
});

it.each([
  [400, "ATTRIBUTE_CONSTRAINTS_INVALID", "Validation constraints are invalid."],
  [400, "ATTRIBUTE_DISPLAY_NAME_EXISTS", "Enter a different display name."],
  [413, "REQUEST_TOO_LARGE", "This request is too large."],
])(
  "allows correction after initial %s %s, but retains an earlier unknown outcome",
  async (status, code, message) => {
    const { state, component } = fixture();
    const refused = () =>
      Response.json(
        {
          error: message,
          code,
          retryable: false,
        },
        { status },
      );
    state.reply = async () => refused();
    render(component());
    await screen.findByLabelText("Code display name");
    await fillCreate();
    await click("Create");
    expect(screen.getByLabelText("New Attribute constraints")).toBeEnabled();
    expect(
      screen.queryByRole("region", { name: "Attribute save status" }),
    ).not.toBeInTheDocument();
    state.reply = async () => {
      throw new TypeError("Network interruption");
    };
    edit("New Attribute constraints", '{"maximumLength":20}');
    await click("Create");
    const original = state.writes[1];
    state.reply = async () => refused();
    await click("Retry original save");
    expect(state.writes[2]).toEqual(original);
    expect(screen.getByLabelText("New Attribute constraints")).toBeDisabled();
    expect(
      screen.getByRole("region", { name: "Attribute save status" }),
    ).toHaveTextContent("still unconfirmed");
  },
);

it.each([
  ["REQUEST_TOO_LARGE", true],
  ["UNKNOWN_PROXY_FAILURE", false],
])(
  "retains the original request for ambiguous 413 %s retryable=%s",
  async (code, retryable) => {
    const { state, component } = fixture();
    state.reply = async () =>
      Response.json({ code, error: code, retryable }, { status: 413 });
    render(component());
    await screen.findByLabelText("Code display name");
    await fillCreate();
    await click("Create");
    expect(screen.getByLabelText("New Attribute constraints")).toBeDisabled();
    expect(
      screen.getByRole("region", { name: "Attribute save status" }),
    ).toBeInTheDocument();
    const original = state.writes[0];
    await click("Retry original save");
    expect(state.writes[1]).toEqual(original);
    expect(state.admissions).toBe(1);
  },
);

it("keeps drafts through filters and status changes, with no personal acknowledgement", async () => {
  const { state, component } = fixture();
  render(component());
  await screen.findByLabelText("Code display name");
  edit("Code display name", "Retained code");
  edit("Search attributes", "Rate");
  await click("Search");
  expect(screen.queryByLabelText("Code display name")).not.toBeInTheDocument();
  edit("Search attributes", "");
  await click("Search");
  expect(screen.getByLabelText("Code display name")).toHaveValue(
    "Retained code",
  );
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  await click("Usage");
  expect(screen.getByLabelText("Attribute usage")).toHaveTextContent(
    "populated on 0 objects",
  );
  await click("Inactivate");
  expect(state.writes[0].program.function).toBe(
    "metadata.attribute-definition.status.set",
  );
  expect(screen.getByLabelText("Code display name")).toHaveValue(
    "Retained code",
  );
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Reactivate" })).toBeEnabled();
});

it("keeps ordinary fields primary and lets comparison, save and discard act independently", async () => {
  const { state, component } = fixture();
  render(component());
  const field = await screen.findByLabelText("Code display name");
  edit("Code display name", "Proposed code");
  const comparison = screen.getByRole("region", {
    name: "Proposed changes to Code",
  });
  const details = comparison.querySelector("details")!;
  expect(details).not.toHaveAttribute("open");
  expect(within(comparison).getByRole("table")).not.toBeVisible();
  expect(
    field.compareDocumentPosition(comparison) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByText("Compare 1 changed field")).toBeVisible();
  fireEvent.click(screen.getByText("Compare 1 changed field"));
  await waitFor(() => expect(details).toHaveAttribute("open"));
  expect(
    within(comparison).getByLabelText("Current Display name"),
  ).toHaveTextContent("External code");
  expect(
    within(comparison).getByLabelText("Proposed Display name"),
  ).toHaveTextContent("Proposed code");
  expect(state.writes).toHaveLength(0);
  expect(state.admissions).toBe(0);
  await click("Discard edit");
  expect(field).toHaveValue("External code");
  expect(
    screen.queryByRole("region", { name: "Proposed changes to Code" }),
  ).toBeNull();
  edit("Code display name", "Saved without opening comparison");
  expect(
    screen.getByText("Compare 1 changed field").closest("details"),
  ).not.toHaveAttribute("open");
  await click("Save");
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].program.arguments.displayName).toBe(
    "Saved without opening comparison",
  );
});

it("preserves existing mixed line endings when editing attribute descriptions", async () => {
  const { state, component } = fixture();
  state.rows = state.rows.map((item) => ({
    ...item,
    short_description: "North\r\nSouth\rEast",
    semantic_description: "Owner\r\nPurpose\rScope",
  }));
  render(component());
  await screen.findByLabelText("Code short description");
  edit("Code short description", "North\nSouth\nEast updated");
  edit("Code semantic description", "Owner\nPurpose\nScope updated");
  await click("Save");
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].program.arguments).toMatchObject({
    shortDescription: "North\r\nSouth\rEast updated",
    semanticDescription: "Owner\r\nPurpose\rScope updated",
  });
  expect(state.rows[0].short_description).toBe("North\r\nSouth\rEast updated");
  expect(state.rows[0].semantic_description).toBe(
    "Owner\r\nPurpose\rScope updated",
  );
});

it("lets a definition reader find values while the catalogue grants no update function", async () => {
  const { state } = fixture();
  state.rows = state.rows.map((item) => ({
    ...item,
    validation_constraints: {
      allowedValues: Array.from({ length: 30 }, (_, i) => `Choice ${i + 1}`),
    },
  }));
  render(
    <AttributeCatalog
      app={app}
      catalog={{
        ...catalog,
        functions: { "metadata.attribute-definition.list": {} },
      }}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      dimensionId="Entity"
      metadataRevision={7}
      onChanged={async () => {}}
    />,
  );
  const search = await screen.findByLabelText("Code find a value");
  expect(search).toBeEnabled();
  edit("Code find a value", "Choice 30");
  fireEvent.keyDown(search, { key: "Enter" });
  const field = screen.getByLabelText("Code allowed value 30");
  expect(field).toHaveFocus();
  expect(field).toHaveAttribute("readonly");
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(state.writes).toHaveLength(0);
  expect(state.admissions).toBe(0);
});
