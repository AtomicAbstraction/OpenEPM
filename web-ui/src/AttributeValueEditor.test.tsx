import { parseAttributeValue } from "./attribute-value";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  AttributeValueEditor,
  collectAttributeMemberObjects,
  collectAttributeRelationshipObjects,
} from "./AttributeValueEditor";
import { resetUnsavedWorkForTests, unsavedWorkSnapshot } from "./unsaved-work";
import { operationAdmissionResponse } from "./test-setup";

afterEach(() => {
  resetUnsavedWorkForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Model",
  status: "Active",
};
const catalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {
    "metadata.attribute-value.read": {},
    "metadata.attribute-value.set": {},
  },
  revisions: { metadata: 7, data: 1, policy: 1, security: 1, commit: 7 },
};
const definition = {
  attribute_id: "Custom01",
  display_name: "External code",
  value_type: "Text" as const,
  status: "Active" as const,
};

it.each([
  {
    type: "Decimal" as const,
    original: "1.0",
    proposal: "1e3",
    corrected: "1.25000000",
    constraints: { minimum: "0.12500000", maximum: "2.50000000" },
    message: "Enter an exact decimal without exponent notation.",
  },
  {
    type: "Decimal" as const,
    original: "1.0",
    proposal: "0.00000001",
    corrected: "0.12500000",
    constraints: { minimum: "0.12500000" },
    message: "External code must be at least 0.12500000.",
  },
  {
    type: "Decimal" as const,
    original: "1.0",
    proposal: "9007199254740993.00000003",
    corrected: "9007199254740993.00000001",
    constraints: { maximum: "9007199254740993.00000002" },
    message: "External code must be at most 9007199254740993.00000002.",
  },
  {
    type: "Text" as const,
    original: "US",
    proposal: "EMEA",
    corrected: "😀A",
    constraints: { maximumLength: 2, allowedValues: ["US", "EMEA", "😀A"] },
    message: "External code supports at most 2 characters.",
  },
  {
    type: "Text" as const,
    original: "US",
    proposal: "EU",
    corrected: "😀A",
    constraints: { maximumLength: 2, allowedValues: ["US", "😀A"] },
    message: "Choose an allowed External code value.",
  },
])(
  "explains $proposal on save and sends only the corrected exact value",
  async ({ type, original, proposal, corrected, constraints, message }) => {
    const writes: Record<string, any>[] = [];
    let admissions = 0;
    const changed = vi.fn(async () => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, init) => {
        const path = String(input),
          body = JSON.parse(String(init?.body));
        if (path === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse("a");
        }
        if (body.program.function === "metadata.attribute-value.read")
          return Response.json({
            result: {
              objectId: "Entity",
              present: true,
              value: original,
              metadataRevision: 7,
            },
          });
        writes.push(body);
        return Response.json({
          languageVersion: 2,
          function: body.program.function,
          result: {
            function: body.program.function,
            operationId: body.idempotencyKey,
            metadataRevision: 8,
            committedRevision: 8,
            stateToken: "a".repeat(64),
            payloadDigest: "b".repeat(64),
            impactDigest: "c".repeat(64),
            duplicate: false,
          },
        });
      }),
    );
    render(
      <AttributeValueEditor
        app={app}
        catalog={catalog}
        scope="Dimension"
        dimensionId=""
        definitions={[
          {
            ...definition,
            value_type: type,
            validation_constraints: constraints,
          },
        ]}
        dimensions={[
          { dimension_id: "Entity", name: "Entity", status: "Active" },
        ]}
        definitionRevision={7}
        onChanged={changed}
      />,
    );
    const field = await screen.findByLabelText("Typed attribute value");
    fireEvent.change(field, { target: { value: proposal } });
    fireEvent.blur(field);
    expect(screen.queryByRole("alert")).toBeNull();
    const save = screen.getByRole("button", { name: "Save value" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(field).toHaveFocus();
    expect(field).toHaveValue(proposal);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(admissions).toBe(0);
    expect(writes).toEqual([]);
    fireEvent.change(field, { target: { value: corrected } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field).not.toHaveAttribute("aria-invalid");
    fireEvent.click(save);
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(admissions).toBe(1);
    expect(writes).toHaveLength(1);
    expect(writes[0].program.arguments.value).toBe(corrected);
  },
);

it("keeps failed input and its explanation when returning, and lets Clear remove the value explicitly", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          objectId: "Entity",
          present: true,
          value: "US",
          metadataRevision: 7,
        },
      }),
    ),
  );
  const props = {
    app,
    catalog,
    scope: "Dimension" as const,
    dimensionId: "",
    definitions: [
      { ...definition, validation_constraints: { maximumLength: 2 } },
    ],
    dimensions: [{ dimension_id: "Entity", name: "Entity", status: "Active" }],
    definitionRevision: 7,
    onChanged: async () => {},
  };
  const first = render(<AttributeValueEditor {...props} />);
  const field = await screen.findByLabelText("Typed attribute value");
  fireEvent.change(field, { target: { value: "EMEA" } });
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  expect(screen.getByRole("alert")).toHaveTextContent("at most 2 characters");
  first.unmount();
  render(<AttributeValueEditor {...props} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Typed attribute value")).toHaveValue("EMEA"),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("at most 2 characters");
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Clear value (absence)" }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText("Typed attribute value")).toHaveValue("EMEA");
  expect(screen.getByLabelText("Typed attribute value")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Save value" })).toBeEnabled();
});

it("shows an attribute save in progress and offers recovery only after a lost reply", async () => {
  let loseReply!: (reason: Error) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      if (String(input) === "/api/operation-admission")
        return operationAdmissionResponse("a");
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.attribute-value.read")
        return Response.json({
          result: {
            objectId: "Entity",
            present: true,
            value: "Original",
            metadataRevision: 7,
          },
        });
      return new Promise<Response>((_resolve, reject) => {
        loseReply = reject;
      });
    }),
  );
  render(
    <AttributeValueEditor
      app={app}
      catalog={catalog}
      scope="Dimension"
      dimensionId=""
      definitions={[definition]}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      definitionRevision={7}
      onChanged={vi.fn(async () => undefined)}
    />,
  );
  fireEvent.change(await screen.findByLabelText("Typed attribute value"), {
    target: { value: "Changed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(loseReply).toBeDefined());
  expect(screen.getByText("Saving attribute changes…")).toHaveAttribute(
    "role",
    "status",
  );
  expect(
    screen.queryByRole("heading", { name: "Save awaiting confirmation" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Retry original save" }),
  ).toBeNull();
  await act(async () => loseReply(new Error("Reply interrupted")));
  await waitFor(() =>
    expect(
      screen.getByRole("heading", { name: "Save awaiting confirmation" }),
    ).toHaveFocus(),
  );
  expect(
    screen.getByRole("button", { name: "Retry original save" }),
  ).toBeEnabled();
});

it("reads complete member and relationship object catalogues", async () => {
  let memberPage = 0;
  const tokenFor = (page: number) =>
    "2000000000." + page.toString(16).padStart(64, "0");
  const members = await collectAttributeMemberObjects(
    "Entity",
    7,
    async (arguments_) => {
      const current = memberPage++;
      if (current) {
        expect(arguments_.expectedMetadataRevision).toBe(7);
        expect(arguments_.expectedPageToken).toBe(tokenFor(current - 1));
      }
      return {
        rows: Array.from({ length: 100 }, (_unused, row) => ({
          member_id: `m-${current}-${row}`,
          name: "Member",
        })),
        nextAfterMemberId: current === 100 ? null : `m-cursor-${current + 1}`,
        nextPageToken: current === 100 ? null : tokenFor(current),
        metadataRevision: 7,
      };
    },
  );
  expect(members.rows).toHaveLength(10100);

  let relationshipPage = 0;
  const relationships = await collectAttributeRelationshipObjects(
    "Entity",
    7,
    async () => {
      const current = relationshipPage++;
      return {
        rows: Array.from({ length: 100 }, (_unused, row) => ({
          relationship_id: `r-${current}-${row}`,
        })),
        nextCursor: current === 100 ? null : `r-cursor-${current + 1}`,
        metadataRevision: 7,
      };
    },
  );
  expect(relationships.rows).toHaveLength(10100);
});

it("rejects malformed, repeated, duplicate, and stale object continuations", async () => {
  await expect(
    collectAttributeMemberObjects("Entity", 7, async () => ({
      rows: [],
      nextAfterMemberId: "" as never,
      metadataRevision: 7,
    })),
  ).rejects.toThrow("cursor is invalid");
  let page = 0;
  await expect(
    collectAttributeRelationshipObjects("Entity", 7, async () => ({
      rows: [],
      nextCursor: page++ < 1 ? "same" : "same",
      metadataRevision: 7,
    })),
  ).rejects.toThrow("cursor repeated");
  let duplicatePage = 0;
  await expect(
    collectAttributeMemberObjects("Entity", 7, async () => ({
      rows: [{ member_id: "same", name: "Member" }],
      nextAfterMemberId: duplicatePage++ < 1 ? "more" : null,
      metadataRevision: 7,
    })),
  ).rejects.toThrow("repeated a row");
  await expect(
    collectAttributeRelationshipObjects("Entity", 7, async () => ({
      rows: [],
      nextCursor: null,
      metadataRevision: 8,
    })),
  ).rejects.toThrow("Metadata changed");
});

it("preserves exact scalar types and clear as distinct absence", () => {
  expect(parseAttributeValue("Text", "", false)).toBe("");
  expect(parseAttributeValue("Text", "ignored", true)).toBeNull();
  expect(parseAttributeValue("Boolean", "false", false)).toBe(false);
  expect(parseAttributeValue("Decimal", "-12.50", false)).toBe("-12.50");
  expect(() => parseAttributeValue("Decimal", "1e3", false)).toThrow(
    "exact decimal",
  );
  expect(() => parseAttributeValue("MemberReference", "", false)).toThrow(
    "stable member ID",
  );
});

it.each([
  { source: "ERP", next: "" },
  { source: "First\r\nSecond\rThird", next: "First\r\nSecond\rThird appended" },
])(
  "reads and writes exact dimension text through the governed contracts: $source",
  async ({ source, next }) => {
    const calls: Array<{
      path: string;
      body: {
        program: { function: string; arguments: Record<string, unknown> };
      };
    }> = [];
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const body = JSON.parse(String(init?.body));
        calls.push({ path, body });
        if (path === "/api/operation-admission")
          return operationAdmissionResponse("1");
        if (body.program.function === "metadata.attribute-value.read")
          return new Response(
            JSON.stringify({
              result: {
                objectId: "Entity",
                present: true,
                value: source,
                metadataRevision: 7,
              },
            }),
          );
        return Response.json({
          languageVersion: 2,
          function: body.program.function,
          result: {
            function: body.program.function,
            operationId: body.idempotencyKey,
            metadataRevision: 8,
            committedRevision: 8,
            stateToken: "a".repeat(64),
            payloadDigest: "b".repeat(64),
            impactDigest: "c".repeat(64),
            duplicate: false,
          },
        });
      }),
    );
    const changed = vi.fn(async () => undefined);
    render(
      <AttributeValueEditor
        app={app}
        catalog={catalog}
        scope="Dimension"
        dimensionId=""
        definitions={[definition]}
        dimensions={[
          { dimension_id: "Entity", name: "Entity", status: "Active" },
        ]}
        definitionRevision={7}
        onChanged={changed}
      />,
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Attribute object")).toHaveValue("Entity"),
    );
    const input = await screen.findByLabelText("Typed attribute value");
    expect(input).toHaveValue(source.replace(/\r\n?/g, "\n"));
    fireEvent.change(input, {
      target: { value: next.replace(/\r\n?/g, "\n") },
    });
    expect(unsavedWorkSnapshot()).toEqual([
      expect.objectContaining({ label: "Unsaved metadata attribute value" }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Save value" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.path === "/api/metadata-action" &&
            call.body.program.function === "metadata.attribute-value.set" &&
            call.body.program.arguments.scope === "Dimension" &&
            call.body.program.arguments.objectId === "Entity" &&
            call.body.program.arguments.attributeId === "Custom01" &&
            call.body.program.arguments.value === next &&
            call.body.program.arguments.expectedMetadataRevision === 7,
        ),
      ).toBe(true),
    );
    expect(changed).toHaveBeenCalledOnce();
    await waitFor(() => expect(unsavedWorkSnapshot()).toEqual([]));
  },
);

it("loads member objects under the exact dimension and revision", async () => {
  const bodies: Array<{
    program: { function: string; arguments: Record<string, unknown> };
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.program.function === "metadata.attribute-value.read")
        return new Response(
          JSON.stringify({
            result: {
              objectId: "North",
              present: false,
              value: null,
              metadataRevision: 7,
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            rows: [{ member_id: "North", name: "North" }],
            nextAfterMemberId: null,
            metadataRevision: 7,
          },
        }),
      );
    }),
  );
  render(
    <AttributeValueEditor
      app={app}
      catalog={catalog}
      scope="Member"
      dimensionId="Entity"
      definitions={[definition]}
      dimensions={[]}
      definitionRevision={7}
      onChanged={async () => undefined}
    />,
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Attribute object")).toHaveValue("North"),
  );
  expect(bodies[0].program).toEqual({
    languageVersion: 2,
    function: "metadata.member.list",
    arguments: { dimension: "Entity", limit: 100 },
  });
});

it("ignores a delayed value from the previous application", async () => {
  let finishOld: ((response: Response) => void) | undefined;
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      reads.push(body.applicationId);
      if (body.applicationId === "app")
        return new Promise<Response>((resolve) => {
          finishOld = resolve;
        });
      return new Response(
        JSON.stringify({
          result: {
            objectId: "Entity",
            present: true,
            value: "New application value",
            metadataRevision: 7,
          },
        }),
      );
    }),
  );
  const props = {
    app,
    catalog,
    scope: "Dimension" as const,
    dimensionId: "",
    definitions: [definition],
    dimensions: [{ dimension_id: "Entity", name: "Entity", status: "Active" }],
    definitionRevision: 7,
    onChanged: async () => {},
  };
  const view = render(<AttributeValueEditor {...props} />);
  const manual = screen.queryByRole("button", { name: "Read value" });
  if (manual) {
    await waitFor(() => expect(manual).toBeEnabled());
    fireEvent.click(manual);
  }
  await waitFor(() => expect(reads).toContain("app"));
  view.rerender(
    <AttributeValueEditor
      {...props}
      app={{ ...app, applicationId: "other-app" }}
    />,
  );
  const nextManual = screen.queryByRole("button", { name: "Read value" });
  if (nextManual) {
    await waitFor(() => expect(nextManual).toBeEnabled());
    fireEvent.click(nextManual);
  }
  await waitFor(() =>
    expect(screen.getByLabelText("Typed attribute value")).toHaveValue(
      "New application value",
    ),
  );
  await act(async () =>
    finishOld!(
      new Response(
        JSON.stringify({
          result: {
            objectId: "Entity",
            present: true,
            value: "Old application value",
            metadataRevision: 7,
          },
        }),
      ),
    ),
  );
  expect(screen.getByLabelText("Typed attribute value")).toHaveValue(
    "New application value",
  );
});

it("retains a typed value through metadata changes and requires a fresh explicit review", async () => {
  let revision = 7;
  const readCalls: string[] = [];
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      readCalls.push(body.program.arguments.objectId);
      return new Response(
        JSON.stringify({
          result: {
            objectId: body.program.arguments.objectId,
            present: true,
            value: "Stored paragraph.\n\nSecond paragraph.",
            metadataRevision: revision,
          },
        }),
      );
    }),
  );
  const props = {
    app,
    catalog,
    scope: "Dimension" as const,
    dimensionId: "",
    definitions: [definition],
    dimensions: [
      { dimension_id: "Entity", name: "Entity", status: "Active" },
      { dimension_id: "Account", name: "Account", status: "Active" },
    ],
    definitionRevision: 7,
    onChanged: async () => {},
  };
  const view = render(<AttributeValueEditor {...props} />);
  const input = await screen.findByLabelText("Typed attribute value");
  expect(input.tagName).toBe("TEXTAREA");
  expect(input).toHaveValue("Stored paragraph.\n\nSecond paragraph.");
  expect(readCalls).toEqual(["Entity"]);
  fireEvent.change(input, {
    target: { value: "Draft paragraph.\n\nRetain this meaning." },
  });
  fireEvent.change(screen.getByLabelText("Attribute object"), {
    target: { value: "Account" },
  });
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Attribute object")).toHaveValue("Entity");
  revision = 8;
  view.rerender(<AttributeValueEditor {...props} definitionRevision={8} />);
  const review = screen.getByRole("button", { name: "Save value" });
  expect(review).toBeDisabled();
  expect(input).toHaveValue("Draft paragraph.\n\nRetain this meaning.");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Refresh value" })).toBeEnabled(),
  );
  expect(readCalls).toEqual(["Entity"]);
  fireEvent.click(screen.getByRole("button", { name: "Refresh value" }));
  await waitFor(() => expect(review).toBeEnabled());

  expect(input).toHaveValue("Draft paragraph.\n\nRetain this meaning.");
  expect(readCalls).toEqual(["Entity", "Entity"]);
  confirm.mockReturnValue(true);
  fireEvent.change(screen.getByLabelText("Attribute object"), {
    target: { value: "Account" },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Typed attribute value")).toHaveValue(
      "Stored paragraph.\n\nSecond paragraph.",
    ),
  );
  expect(screen.getByLabelText("Attribute object")).toHaveValue("Account");
  expect(readCalls).toEqual(["Entity", "Entity", "Account"]);
});

it("rejects an attribute response naming another object", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              objectId: "Wrong",
              present: true,
              value: "Not this object",
              metadataRevision: 7,
            },
          }),
        ),
    ),
  );
  render(
    <AttributeValueEditor
      app={app}
      catalog={catalog}
      scope="Dimension"
      dimensionId=""
      definitions={[definition]}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      definitionRevision={7}
      onChanged={async () => {}}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "does not match the selected object",
  );
  expect(screen.queryByLabelText("Typed attribute value")).toBeNull();
});

it("cancels a pending value when the selection changes within the same application", async () => {
  let finishOld: ((value: Response) => void) | undefined;
  let oldSignal: AbortSignal | undefined;
  const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.program.arguments.objectId === "Entity") {
      oldSignal = init?.signal as AbortSignal;
      return new Promise<Response>((resolve) => {
        finishOld = resolve;
      });
    }
    return new Response(
      JSON.stringify({
        result: {
          objectId: "Account",
          present: true,
          value: "Account classification",
          metadataRevision: 7,
        },
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <AttributeValueEditor
      app={app}
      catalog={catalog}
      scope="Dimension"
      dimensionId=""
      definitions={[definition]}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
        { dimension_id: "Account", name: "Account", status: "Active" },
      ]}
      definitionRevision={7}
      onChanged={async () => {}}
    />,
  );
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  const chooser = screen.getByLabelText("Attribute object");
  expect(chooser).toBeEnabled();
  fireEvent.change(chooser, { target: { value: "Account" } });
  await waitFor(() =>
    expect(screen.getByLabelText("Typed attribute value")).toHaveValue(
      "Account classification",
    ),
  );
  expect(oldSignal?.aborted).toBe(true);
  await act(async () =>
    finishOld!(
      new Response(
        JSON.stringify({
          result: {
            objectId: "Entity",
            present: true,
            value: "Old entity classification",
            metadataRevision: 7,
          },
        }),
      ),
    ),
  );
  expect(screen.getByLabelText("Typed attribute value")).toHaveValue(
    "Account classification",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("restores an interrupted attribute save after navigation and checks its original request after expiry", async () => {
  const writes: Record<string, any>[] = [];
  let admissions = 0;
  let revision = 7;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const path = String(input);
      const body = JSON.parse(String(init?.body));
      if (path === "/api/operation-admission")
        return operationAdmissionResponse(admissions++ === 0 ? "a" : "b");
      if (body.program.function === "metadata.attribute-value.read")
        return Response.json({
          result: {
            objectId: "Entity",
            present: true,
            value: revision === 7 ? "Original" : "Changed",
            metadataRevision: revision,
          },
        });
      writes.push(body);
      if (writes.length === 1) throw new Error("Lost reply");
      return Response.json({
        languageVersion: 2,
        function: body.program.function,
        result: {
          function: body.program.function,
          operationId: body.idempotencyKey,
          metadataRevision: 8,
          committedRevision: 8,
          stateToken: "a".repeat(64),
          payloadDigest: "b".repeat(64),
          impactDigest: "c".repeat(64),
          duplicate: true,
        },
      });
    }),
  );
  const changed = vi.fn(async () => {});
  const props = {
    app,
    catalog,
    scope: "Dimension" as const,
    dimensionId: "",
    definitions: [definition],
    dimensions: [{ dimension_id: "Entity", name: "Entity", status: "Active" }],
    definitionRevision: 7,
    onChanged: changed,
  };
  const first = render(<AttributeValueEditor {...props} />);
  fireEvent.change(await screen.findByLabelText("Typed attribute value"), {
    target: { value: "Changed" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() =>
    expect(
      screen.getByRole("region", { name: "Attribute save status" }),
    ).toHaveTextContent("unconfirmed"),
  );
  first.unmount();
  revision = 8;
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 901_000);
  render(<AttributeValueEditor {...props} definitionRevision={8} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Typed attribute value")).toHaveValue(
      "Changed",
    ),
  );
  expect(screen.getByRole("button", { name: "Save value" })).toBeDisabled();
  const retry = screen.getByRole("button", { name: "Retry original save" });
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(admissions).toBe(1);
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Attribute save status" }),
    ).toBeNull(),
  );
});

it.each(["ATTRIBUTE_TEXT_INVALID", "ATTRIBUTE_VALUE_ABOVE_MAXIMUM"])(
  "keeps a rejected value editable after a definite native %s response",
  async (code) => {
    const type = code === "ATTRIBUTE_TEXT_INVALID" ? "Text" : "Decimal";
    const original = type === "Text" ? "Original" : "1.00000000";
    const proposal =
      type === "Text" ? "Over the native limit" : "9999.00000000";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path, init) => {
        if (String(path) === "/api/operation-admission")
          return operationAdmissionResponse("b");
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.attribute-value.read")
          return Response.json({
            result: {
              objectId: "Entity",
              present: true,
              value: original,
              metadataRevision: 7,
            },
          });
        return Response.json(
          { error: code, code, message: code, retryable: false },
          { status: 400 },
        );
      }),
    );
    render(
      <AttributeValueEditor
        app={app}
        catalog={catalog}
        scope="Dimension"
        dimensionId=""
        definitions={[{ ...definition, value_type: type }]}
        dimensions={[
          { dimension_id: "Entity", name: "Entity", status: "Active" },
        ]}
        definitionRevision={7}
        onChanged={async () => {}}
      />,
    );
    const input = await screen.findByLabelText("Typed attribute value");
    await waitFor(() => expect(input).toHaveValue(original));
    fireEvent.change(input, { target: { value: proposal } });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Save value" })),
    );
    expect(input).toHaveValue(proposal);
    expect(input).toBeEnabled();
    expect(
      screen.queryByRole("region", { name: "Attribute save status" }),
    ).not.toBeInTheDocument();
  },
);

it("keeps the original save after an unknown result followed by a validation refusal", async () => {
  const writes: any[] = [];
  const changed = vi.fn(async () => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse("b");
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.attribute-value.read")
        return Response.json({
          result: {
            objectId: "Entity",
            present: true,
            value: "Original",
            metadataRevision: 7,
          },
        });
      writes.push(body);
      if (writes.length === 1) throw new TypeError("Reply lost");
      return Response.json(
        { error: "ATTRIBUTE_TEXT_INVALID", retryable: false },
        { status: 400 },
      );
    }),
  );
  render(
    <AttributeValueEditor
      app={app}
      catalog={catalog}
      scope="Dimension"
      dimensionId=""
      definitions={[definition]}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      definitionRevision={7}
      onChanged={changed}
    />,
  );
  const input = await screen.findByLabelText("Typed attribute value");
  await waitFor(() => expect(input).toHaveValue("Original"));
  fireEvent.change(input, { target: { value: "Proposed" } });
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Save value" })),
  );
  const retry = screen.getByRole("button", { name: "Retry original save" });
  await waitFor(() => expect(retry).toBeEnabled());
  await act(async () => fireEvent.click(retry));
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(
    screen.getByRole("region", { name: "Attribute save status" }),
  ).toBeVisible();
  expect(input).toHaveValue("Proposed");
  expect(input).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it("selects exact permitted dimension text without treating choice exploration as an unsaved edit", async () => {
  const value = "First\r\nSecond";
  const writes: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      if (String(input) === "/api/operation-admission")
        return operationAdmissionResponse("1");
      if (body.program.function === "metadata.attribute-value.read")
        return Response.json({
          result: {
            objectId: "Entity",
            present: false,
            value: null,
            metadataRevision: 7,
          },
        });
      writes.push(body);
      return Response.json({
        languageVersion: 2,
        function: body.program.function,
        result: {
          function: body.program.function,
          operationId: body.idempotencyKey,
          metadataRevision: 8,
          committedRevision: 8,
          stateToken: "a".repeat(64),
          payloadDigest: "b".repeat(64),
          impactDigest: "c".repeat(64),
          duplicate: false,
        },
      });
    }),
  );
  render(
    <AttributeValueEditor
      app={app}
      catalog={catalog}
      scope="Dimension"
      dimensionId=""
      definitions={[
        {
          ...definition,
          validation_constraints: { allowedValues: [value, "First\nSecond"] },
        },
      ]}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      definitionRevision={7}
      onChanged={vi.fn(async () => undefined)}
    />,
  );
  await screen.findByLabelText("Typed attribute value");
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "First" },
  });
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(unsavedWorkSnapshot()).toEqual([]);
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  fireEvent.click(screen.getByRole("button", { name: JSON.stringify(value) }));
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  expect(writes).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save value" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].program.arguments).toEqual({
    scope: "Dimension",
    objectId: "Entity",
    attributeId: "Custom01",
    value,
    expectedMetadataRevision: 7,
  });
});
