import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ViewMemoryProvider } from "./view-memory";
import {
  AttributeCatalog,
  attributeListArguments,
  attributeMutationBody,
  parseAttributeConstraints,
  validAttributeId,
} from "./AttributeCatalog";

afterEach(() => {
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
    "metadata.attribute-definition.list": {},
    "metadata.attribute-definition.create": {},
    "metadata.attribute-definition.update": {},
    "metadata.attribute-definition.status.set": {},
    "metadata.attribute-definition.usage.read": {},
  },
  revisions: { metadata: 7, data: 1, policy: 1, security: 1, commit: 7 },
};

const row = {
  attribute_id: "Custom01",
  default_name: "Custom01",
  display_name: "External code",
  short_description: "Source code",
  semantic_description: "Stable external identifier",
  value_type: "Text" as const,
  validation_constraints: { maximumLength: 20 },
  status: "Active" as const,
  state_token: "a".repeat(64),
};

it("opens and returns from new attribute work without losing the draft or catalogue context", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body.program.function);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      return Response.json({
        result: {
          rows: [row],
          nextAfterAttributeId: null,
          metadataRevision: 7,
        },
      });
    }),
  );
  render(
    <ViewMemoryProvider identity="creator">
      <AttributeCatalog
        app={app}
        catalog={catalog}
        dimensions={[
          { dimension_id: "Account", name: "Account", status: "Active" },
        ]}
        dimensionId="Account"
        initialScope="Member"
        contextLocked
        metadataRevision={7}
        onChanged={async () => undefined}
      />
    </ViewMemoryProvider>,
  );
  const original = await screen.findByRole("button", {
    name: "External code (Custom01)",
  });
  fireEvent.click(original);
  fireEvent.change(screen.getByLabelText("Search attributes"), {
    target: { value: "External" },
  });
  const create = screen.getByRole("button", { name: "New attribute" });
  fireEvent.click(create);
  expect(screen.getByRole("heading", { name: "New attribute" })).toHaveFocus();
  expect(original).not.toHaveAttribute("aria-current");
  const identifier = screen.getByLabelText("New Attribute stable ID");
  expect(identifier).toBeVisible();
  fireEvent.change(identifier, { target: { value: "BusinessCode" } });
  fireEvent.change(screen.getByLabelText("New Attribute default name"), {
    target: { value: "Business code" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Close new attribute" }));
  expect(create).toHaveFocus();
  expect(screen.queryByLabelText("New Attribute stable ID")).toBeNull();
  expect(screen.getByLabelText("Search attributes")).toHaveValue("External");
  expect(original).toHaveAttribute("aria-current", "true");
  fireEvent.click(create);
  expect(screen.getByLabelText("New Attribute stable ID")).toHaveValue(
    "BusinessCode",
  );
  expect(screen.getByLabelText("New Attribute default name")).toHaveValue(
    "Business code",
  );
  expect(
    requests.every((name) => name === "metadata.attribute-definition.list"),
  ).toBe(true);
});

it.each([7, 8])(
  "replaces an initial definition read when the model advances (new reply revision %s)",
  async (replyRevision) => {
    const reads: {
      signal?: AbortSignal | null;
      finish: (reply: Response) => void;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        expect(JSON.parse(String(init?.body)).program.function).toBe(
          "metadata.attribute-definition.list",
        );
        return new Promise<Response>((finish) =>
          reads.push({ signal: init?.signal, finish }),
        );
      }),
    );
    const response = (revision: number, displayName: string) =>
      Response.json({
        result: {
          rows: [{ ...row, display_name: displayName }],
          nextAfterAttributeId: null,
          metadataRevision: revision,
        },
      });
    const component = (revision: number) => (
      <AttributeCatalog
        app={app}
        catalog={catalog}
        dimensions={[]}
        dimensionId=""
        metadataRevision={revision}
        onChanged={async () => undefined}
      />
    );
    const view = render(component(7));
    await waitFor(() => expect(reads).toHaveLength(1));
    view.rerender(component(8));
    await waitFor(() => expect(reads).toHaveLength(2));
    expect(reads[0].signal?.aborted).toBe(true);
    await act(async () => reads[0].finish(response(7, "Previous code")));
    expect(screen.queryByLabelText("Custom01 display name")).toBeNull();
    await act(async () =>
      reads[1].finish(response(replyRevision, "Current code")),
    );
    if (replyRevision === 8) {
      expect(await screen.findByLabelText("Custom01 display name")).toHaveValue(
        "Current code",
      );
      expect(screen.getByLabelText("Custom01 display name")).toBeEnabled();
    } else {
      expect(screen.queryByLabelText("Custom01 display name")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent("current model");
      expect(
        screen.getByRole("button", { name: "Recheck attribute definitions" }),
      ).toBeEnabled();
    }
    expect(reads).toHaveLength(2);
  },
);

it("returns focus during metadata catch-up without losing the attribute draft", async () => {
  let reads = 0;
  let finishRead!: (response: Response) => void;
  const result = (revision: number) =>
    Response.json({
      result: {
        rows: [row],
        nextAfterAttributeId: null,
        metadataRevision: revision,
      },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      ++reads === 1
        ? Promise.resolve(result(7))
        : new Promise<Response>((resolve) => {
            finishRead = resolve;
          }),
    ),
  );
  const component = (revision: number) => (
    <AttributeCatalog
      app={app}
      catalog={catalog}
      dimensions={[]}
      dimensionId=""
      metadataRevision={revision}
      onChanged={async () => undefined}
    />
  );
  const view = render(component(7));
  const origin = await screen.findByRole("button", {
    name: "External code (Custom01)",
  });
  fireEvent.click(origin);
  fireEvent.click(screen.getByRole("button", { name: "All attributes" }));
  expect(origin).toHaveFocus();
  fireEvent.click(origin);
  fireEvent.change(screen.getByLabelText("Custom01 display name"), {
    target: { value: "Unsaved business code" },
  });
  view.rerender(component(8));
  await waitFor(() => expect(finishRead).toBeTypeOf("function"));
  expect(origin).toBeDisabled();
  const catalogue = screen.getByRole("region", { name: "Attribute catalogue" });
  try {
    fireEvent.click(screen.getByRole("button", { name: "All attributes" }));
    expect(catalogue).toHaveFocus();
  } finally {
    await act(async () => finishRead(result(8)));
  }
  expect(catalogue).toHaveFocus();
  expect(origin).toBeEnabled();
  fireEvent.click(origin);
  expect(screen.getByLabelText("Custom01 display name")).toHaveValue(
    "Unsaved business code",
  );
  expect(reads).toBe(2);
});

it("keeps the selected attribute and filter through a metadata refresh without retaining old records", async () => {
  const notes = {
    ...row,
    attribute_id: "PlanningNotes",
    default_name: "PlanningNotes",
    display_name: "Planning notes",
    semantic_description: "Previous planning assumptions",
  };
  let finishRead: ((response: Response) => void) | undefined;
  let deferRead = false;
  const page = (rows: (typeof row)[], revision: number) =>
    Response.json({
      result: {
        rows,
        nextAfterAttributeId: null,
        metadataRevision: revision,
      },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      if (deferRead)
        return new Promise<Response>((resolve) => {
          finishRead = resolve;
        });
      const args = JSON.parse(init.body).program.arguments;
      return page(args.query ? [notes] : [row, notes], 7);
    }),
  );
  function component(show: boolean, revision = 7, authority = 1) {
    return (
      <ViewMemoryProvider identity="signed-in-user">
        {show && (
          <AttributeCatalog
            app={app}
            catalog={{
              ...catalog,
              revisions: {
                ...catalog.revisions,
                metadata: revision,
                security: authority,
              },
            }}
            dimensions={[]}
            dimensionId=""
            metadataRevision={revision}
            onChanged={async () => {}}
          />
        )}
      </ViewMemoryProvider>
    );
  }
  const view = render(component(true));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Planning notes (PlanningNotes)",
    }),
  );
  fireEvent.change(screen.getByLabelText("Search attributes"), {
    target: { value: "Planning" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await waitFor(() =>
    expect(screen.queryByLabelText("Custom01 display name")).toBeNull(),
  );
  expect(
    screen.getByLabelText("PlanningNotes semantic description"),
  ).toHaveValue(notes.semantic_description);
  view.rerender(component(false));
  deferRead = true;
  view.rerender(component(true, 8));
  expect(screen.getByLabelText("Search attributes")).toHaveValue("Planning");
  expect(
    screen.queryByLabelText("PlanningNotes semantic description"),
  ).toBeNull();
  await waitFor(() => expect(finishRead).toBeTypeOf("function"));
  await act(async () =>
    finishRead!(
      page(
        [{ ...notes, semantic_description: "Saved planning assumptions" }],
        8,
      ),
    ),
  );
  expect(
    screen.getByLabelText("PlanningNotes semantic description"),
  ).toHaveValue("Saved planning assumptions");
  expect(
    screen
      .getByLabelText("PlanningNotes semantic description")
      .closest(".catalog-list-detail"),
  ).toHaveAttribute("data-detail-open", "true");
  // A new authority must not inherit the old filter/selection or cached records.
  finishRead = undefined;
  view.rerender(component(true, 8, 2));
  expect(screen.getByLabelText("Search attributes")).toHaveValue("");
  expect(
    screen.queryByLabelText("PlanningNotes semantic description"),
  ).toBeNull();
  await waitFor(() => expect(finishRead).toBeTypeOf("function"));
  await act(async () => finishRead!(page([row], 8)));
  expect(screen.getByLabelText("Custom01 display name")).toBeVisible();
});

it("returns to the list when the remembered attribute is absent from the fresh read", async () => {
  let rows = [row, { ...row, attribute_id: "Other", display_name: "Other" }];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          rows,
          nextAfterAttributeId: null,
          metadataRevision: 7,
        },
      }),
    ),
  );
  function component(show: boolean) {
    return (
      <ViewMemoryProvider identity="signed-in-user">
        {show && (
          <AttributeCatalog
            app={app}
            catalog={catalog}
            dimensions={[]}
            dimensionId=""
            metadataRevision={7}
            onChanged={async () => {}}
          />
        )}
      </ViewMemoryProvider>
    );
  }
  const view = render(component(true));
  fireEvent.click(await screen.findByRole("button", { name: "Other" }));
  view.rerender(component(false));
  rows = [row];
  view.rerender(component(true));
  const field = await screen.findByLabelText("Custom01 display name");
  expect(screen.queryByLabelText("Other display name")).toBeNull();
  expect(field.closest(".catalog-list-detail")).toHaveAttribute(
    "data-detail-open",
    "false",
  );
});

it("builds scope-aware bounded reads and unchanged mutation envelopes", () => {
  expect(attributeListArguments("Dimension", "Entity", "", "All")).toEqual({
    scope: "Dimension",
    limit: 100,
  });
  expect(attributeListArguments("Member", "Entity", "ERP", "Active")).toEqual({
    scope: "Member",
    dimensionId: "Entity",
    query: "ERP",
    status: "Active",
    limit: 100,
  });
  expect(
    attributeMutationBody(
      app,
      "metadata.attribute-definition.status.set",
      { scope: "Dimension", attributeId: "Custom01" },
      "attribute-1",
    ),
  ).toEqual({
    workspaceId: "ws",
    applicationId: "app",
    confirmed: true,
    idempotencyKey: "attribute-1",
    program: {
      languageVersion: 2,
      function: "metadata.attribute-definition.status.set",
      arguments: { scope: "Dimension", attributeId: "Custom01" },
    },
  });
});

it("validates stable IDs and JSON objects before fixed-core submission", () => {
  expect(validAttributeId("External.Code-1")).toBe(true);
  expect(validAttributeId("1External")).toBe(false);
  expect(validAttributeId("External code")).toBe(false);
  expect(parseAttributeConstraints('{"maximumLength":20}')).toEqual({
    maximumLength: 20,
  });
  expect(() => parseAttributeConstraints("[]")).toThrow(
    "Validation constraints must be a JSON object",
  );
});

it("renders the authoritative Attribute Catalog as an editable grid", async () => {
  const calls: Array<{
    program: { function: string; arguments: Record<string, unknown> };
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      return new Response(
        JSON.stringify({
          result: {
            rows: [row],
            nextAfterAttributeId: null,
            metadataRevision: 7,
          },
        }),
      );
    }),
  );
  render(
    <AttributeCatalog
      app={app}
      catalog={catalog}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      dimensionId="Entity"
      metadataRevision={7}
      onChanged={async () => undefined}
    />,
  );
  await screen.findByRole("article", { name: "Attribute Custom01" });
  expect(screen.getByLabelText("Custom01 display name")).toHaveValue(
    "External code",
  );
  expect(screen.getByText("1 attribute")).toBeInTheDocument();
  expect(calls[0]).toEqual(
    expect.objectContaining({
      program: {
        languageVersion: 2,
        function: "metadata.attribute-definition.list",
        arguments: { scope: "Dimension", limit: 100 },
      },
    }),
  );
});

it("switches to the selected member context and inspects usage", async () => {
  const functions: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      functions.push(body.program.function);
      if (body.program.function === "metadata.attribute-definition.usage.read")
        return new Response(
          JSON.stringify({
            result: {
              valueCount: 1,
              sampleObjectIds: ["EntityA"],
              sampleTruncated: false,
              metadataRevision: 7,
            },
          }),
        );
      return new Response(
        JSON.stringify({
          result: {
            rows: [row],
            nextAfterAttributeId: null,
            metadataRevision: 7,
          },
        }),
      );
    }),
  );
  render(
    <AttributeCatalog
      app={app}
      catalog={catalog}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      dimensionId="Entity"
      metadataRevision={7}
      onChanged={async () => undefined}
    />,
  );
  await screen.findByRole("article", { name: "Attribute Custom01" });
  fireEvent.change(screen.getByLabelText("Attribute scope"), {
    target: { value: "Member" },
  });
  await waitFor(() =>
    expect(screen.getByLabelText("Attribute dimension")).toHaveValue("Entity"),
  );
  expect(
    screen.queryByRole("heading", { name: "Object value editor" }),
  ).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent(
    "Member attribute values are edited in the inline member grid",
  );
  await waitFor(() => expect(functions.length).toBeGreaterThan(1));
  fireEvent.click(screen.getByRole("button", { name: "Usage" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Attribute usage")).toHaveTextContent(
      "populated on 1 object",
    ),
  );
  expect(functions).toContain("metadata.attribute-definition.usage.read");
});

it("withdraws a loading definition page when current application authority changes", async () => {
  let finishOld!: (result: Response) => void;
  let oldSignal: AbortSignal | null | undefined;
  const requests = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!finishOld) {
        oldSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          finishOld = resolve;
        });
      }
      return Response.json({
        result: {
          rows: [
            {
              ...row,
              attribute_id: "Public01",
              default_name: "Current definition",
            },
          ],
          nextAfterAttributeId: null,
          metadataRevision: 7,
        },
      });
    },
  );
  vi.stubGlobal("fetch", requests);
  const props = {
    app,
    dimensions: [],
    dimensionId: "",
    metadataRevision: 7,
    onChanged: async () => undefined,
  };
  const view = render(<AttributeCatalog {...props} catalog={catalog} />);
  await waitFor(() => expect(finishOld).toBeTypeOf("function"));
  view.rerender(
    <AttributeCatalog
      {...props}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  expect(await screen.findByLabelText("Public01 display name")).toBeVisible();
  expect(oldSignal?.aborted).toBe(true);
  await act(async () =>
    finishOld(
      Response.json({
        result: {
          rows: [row],
          nextAfterAttributeId: "Custom01",
          metadataRevision: 7,
        },
      }),
    ),
  );
  expect(screen.queryByLabelText("Custom01 display name")).toBeNull();
  expect(screen.getByLabelText("Public01 display name")).toBeVisible();
  expect(requests).toHaveBeenCalledTimes(2);
});

it.each([
  [403, "APPLICATION_GRANT_REQUIRED"],
  [409, "METADATA_ATTRIBUTE_READ_AUTHORIZATION_STALE"],
] as const)(
  "clears a visible definition and usage after a %s usage refusal",
  async (status, code) => {
    let refuseUsage = false;
    let restored = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const { program } = JSON.parse(String(init?.body));
        if (program.function === "metadata.attribute-definition.usage.read") {
          if (refuseUsage) return Response.json({ code }, { status });
          return Response.json({
            result: {
              valueCount: 1,
              sampleObjectIds: ["Restricted object"],
              sampleTruncated: false,
            },
          });
        }
        expect(program.function).toBe("metadata.attribute-definition.list");
        return Response.json({
          result: {
            rows: [restored ? { ...row, attribute_id: "Public02" } : row],
            nextAfterAttributeId: null,
            metadataRevision: 7,
          },
        });
      }),
    );
    render(
      <AttributeCatalog
        app={app}
        catalog={catalog}
        dimensions={[]}
        dimensionId=""
        metadataRevision={7}
        onChanged={async () => undefined}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Usage" }));
    expect(await screen.findByLabelText("Attribute usage")).toHaveTextContent(
      "Restricted object",
    );
    refuseUsage = true;
    fireEvent.click(screen.getByRole("button", { name: "Usage" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(code);
    expect(screen.queryByLabelText("Custom01 display name")).toBeNull();
    expect(screen.queryByText("Restricted object")).toBeNull();
    restored = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Recheck attribute definitions" }),
    );
    expect(await screen.findByLabelText("Public02 display name")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("discards an earlier definition page when the protected continuation is refused", async () => {
  const token = `1890000000.${"e".repeat(64)}`;
  let finishContinuation!: (response: Response) => void;
  const requests = vi.fn(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.arguments.afterAttributeId) {
        expect(program.arguments).toEqual({
          scope: "Dimension",
          limit: 100,
          afterAttributeId: row.attribute_id,
          expectedMetadataRevision: 7,
          expectedPageToken: token,
        });
        return new Promise<Response>((resolve) => {
          finishContinuation = resolve;
        });
      }
      return Response.json({
        result: {
          rows: [row],
          hasMore: true,
          nextAfterAttributeId: row.attribute_id,
          nextPageToken: token,
          metadataRevision: 7,
        },
      });
    },
  );
  vi.stubGlobal("fetch", requests);
  render(
    <AttributeCatalog
      app={app}
      catalog={catalog}
      dimensions={[]}
      dimensionId=""
      metadataRevision={7}
      onChanged={async () => undefined}
    />,
  );
  await waitFor(() => expect(finishContinuation).toBeTypeOf("function"));
  expect(screen.queryByLabelText("Custom01 display name")).toBeNull();
  await act(async () =>
    finishContinuation(
      Response.json(
        { code: "METADATA_DIRECTORY_CURSOR_STALE" },
        { status: 409 },
      ),
    ),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "METADATA_DIRECTORY_CURSOR_STALE",
  );
  expect(screen.queryByLabelText("Custom01 display name")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Recheck attribute definitions" }),
  ).toBeEnabled();
  expect(requests).toHaveBeenCalledTimes(2);
});

it("drops a late usage result after switching attribute scope", async () => {
  let finishUsage!: (result: Response) => void;
  let usageSignal: AbortSignal | null | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { program } = JSON.parse(String(init?.body));
      if (program.function === "metadata.attribute-definition.usage.read") {
        usageSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          finishUsage = resolve;
        });
      }
      return Response.json({
        result: {
          rows: [
            program.arguments.scope === "Member"
              ? { ...row, attribute_id: "Member01" }
              : row,
          ],
          nextAfterAttributeId: null,
          metadataRevision: 7,
        },
      });
    }),
  );
  render(
    <AttributeCatalog
      app={app}
      catalog={catalog}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      dimensionId="Entity"
      metadataRevision={7}
      onChanged={async () => undefined}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Usage" }));
  await waitFor(() => expect(finishUsage).toBeTypeOf("function"));
  fireEvent.change(screen.getByLabelText("Attribute scope"), {
    target: { value: "Member" },
  });
  expect(await screen.findByLabelText("Member01 display name")).toBeVisible();
  expect(usageSignal?.aborted).toBe(true);
  await act(async () =>
    finishUsage(
      Response.json({
        result: {
          valueCount: 1,
          sampleObjectIds: ["Prior scope object"],
          sampleTruncated: false,
        },
      }),
    ),
  );
  expect(screen.queryByText("Prior scope object")).toBeNull();
  expect(screen.queryByLabelText("Attribute usage")).toBeNull();
  expect(screen.getByLabelText("Member01 display name")).toBeVisible();
});

it("keeps the workspace dimension and edited values until a scope transition is accepted", async () => {
  const reads: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      reads.push(body.program.arguments);
      return new Response(
        JSON.stringify({
          result: {
            rows: [row],
            nextAfterAttributeId: null,
            metadataRevision: 7,
          },
        }),
      );
    }),
  );
  let accept: (() => void) | undefined;
  render(
    <AttributeCatalog
      app={app}
      catalog={catalog}
      dimensions={[
        { dimension_id: "Entity", name: "Entity", status: "Active" },
      ]}
      dimensionId="Entity"
      metadataRevision={7}
      onChanged={async () => undefined}
      contextLocked
      initialScope="Member"
      onRequestTransition={(action) => {
        accept = action;
      }}
    />,
  );
  const label = await screen.findByLabelText("Custom01 display name");
  fireEvent.change(label, { target: { value: "Preserve my draft" } });
  expect(
    screen.queryByLabelText("Attribute dimension"),
  ).not.toBeInTheDocument();
  expect(reads[0]).toEqual({
    scope: "Member",
    dimensionId: "Entity",
    limit: 100,
  });
  fireEvent.change(screen.getByLabelText("Attribute scope"), {
    target: { value: "Dimension" },
  });
  expect(screen.getByLabelText("Attribute scope")).toHaveValue("Member");
  expect(label).toHaveValue("Preserve my draft");
  expect(reads).toHaveLength(1);
  expect(accept).toBeTypeOf("function");
  // The coordinator invokes this only after explicit discard or with no draft.
  act(() => accept?.());
  await waitFor(() =>
    expect(reads.at(-1)).toEqual({ scope: "Dimension", limit: 100 }),
  );
});
