import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NativeSelectionEditor } from "./NativeSelectionEditor";
import { MemberLists } from "./MemberLists";
import type { ApplicationCatalog } from "./types";
import { resetUnsavedWorkForTests, unsavedWorkSnapshot } from "./unsaved-work";
import {
  installOperationAdmissionFixture,
  operationAdmissionResponse,
} from "./test-setup";

const app = {
  workspaceId: "ws",
  applicationId: "cube",
  name: "Cube",
  status: "Active",
};
const catalog = {
  applicationAccess: {
    role: "Editor",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "alice",
  },
  enabledCapabilities: [],
  functions: Object.fromEntries(
    [
      "save",
      "list",
      "read",
      "activate",
      "deactivate",
      "delete",
      "evaluate",
    ].map((name) => [`metadata.member_list.${name}`, {}]),
  ),
  revisions: { metadata: 7, data: 1, policy: 3, security: 1, commit: 4 },
} as ApplicationCatalog;
const definition = {
  format: "openepm-member-list-v1",
  listId: "review",
  name: "Review scope",
  dimensionId: "Product",
  parameters: [],
  expression: { kind: "explicit", memberIds: ["P1"] },
};
const selection = {
  currentMetadataRevision: 7,
  policyRevision: 3,
  listId: "review",
  name: "Review scope",
  dimensionId: "Product",
  definition,
  stateToken: "a".repeat(64),
  canonicalDigest: "d".repeat(64),
  status: "Inactive",
  valid: true,
  active: false,
  executable: false,
  sourceCurrent: true,
  source: null,
};
const response = (result: unknown) => new Response(JSON.stringify({ result }));
function editor(
  props: Partial<React.ComponentProps<typeof NativeSelectionEditor>> = {},
) {
  return (
    <NativeSelectionEditor
      app={app}
      catalog={catalog}
      current
      busy={false}
      onSave={vi.fn()}
      onDirtyChange={vi.fn()}
      {...props}
    />
  );
}
function fillIdentity() {
  fireEvent.change(screen.getByLabelText("Member list ID"), {
    target: { value: "review" },
  });
  fireEvent.change(screen.getByLabelText("Member list name"), {
    target: { value: "Review scope" },
  });
  fireEvent.change(screen.getByLabelText("Dimension"), {
    target: { value: "Product" },
  });
}
async function startNewMemberList() {
  const button = screen.getByRole("button", { name: "New member list" });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}
afterEach(() => {
  resetUnsavedWorkForTests();
  vi.unstubAllGlobals();
});

it("saves, activates and evaluates an inert named selection using exact current pins", async () => {
  const calls: any[] = [];
  let item: typeof selection | null = null;
  let policy = 3;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const fn = body.program.function;
      if (fn === "metadata.member_list.save") {
        item = {
          ...selection,
          definition: body.program.arguments.definition,
          stateToken: "b".repeat(64),
        };
        return Response.json({
          languageVersion: 2,
          function: fn,
          result: {
            operationId: body.idempotencyKey,
            listId: "review",
            stateToken: item.stateToken,
            status: "Saved",
            metadataRevision: 7,
            policyRevision: policy,
          },
        });
      }
      if (fn === "metadata.member_list.activate") {
        policy = 4;
        item = {
          ...item!,
          stateToken: "c".repeat(64),
          status: "Active",
          policyRevision: policy,
          active: true,
          executable: true,
        };
        return Response.json({
          languageVersion: 2,
          function: fn,
          result: {
            operationId: body.idempotencyKey,
            listId: "review",
            stateToken: item.stateToken,
            status: "Published",
            metadataRevision: 7,
            policyRevision: policy,
          },
        });
      }
      if (fn === "metadata.member_list.list")
        return response({
          memberLists: item ? [item] : [],
          nextAfterListId: null,
          collectionToken: "f".repeat(64),
        });
      if (fn === "metadata.member_list.read") return response(item);
      if (fn === "metadata.member_list.evaluate")
        return response({
          listId: "review",
          stateToken: item!.stateToken,
          dimensionId: "Product",
          canonicalDigest: item!.canonicalDigest,
          memberIds: ["P1", "P2"],
          memberCount: 2,
          metadataRevision: 7,
        });
      throw new Error(`Unexpected ${fn}`);
    }),
  );
  installOperationAdmissionFixture("3");
  function Workspace() {
    const [current, setCurrent] = useState(catalog);
    return (
      <MemberLists
        app={app}
        catalog={current}
        onRefreshCatalog={async () => {
          const next = {
            ...current,
            revisions: { ...current.revisions, policy },
          };
          setCurrent(next);
          return next;
        }}
      />
    );
  }
  render(<Workspace />);
  await startNewMemberList();
  fillIdentity();
  const members = screen.getByLabelText("Member IDs, one per line");
  fireEvent.change(members, { target: { value: "P1\n" } });
  expect(members).toHaveValue("P1\n");
  fireEvent.change(members, { target: { value: "P1\nP2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Activate member list" }),
    ).toBeEnabled(),
  );
  const save = calls.find(
    (body) => body.program.function === "metadata.member_list.save",
  );
  expect(save.program.arguments).toEqual({
    definition: {
      ...definition,
      expression: { kind: "explicit", memberIds: ["P1", "P2"] },
    },
    expectedMetadataRevision: 7,
    expectedPolicyRevision: 3,
  });
  await waitFor(() => expect(unsavedWorkSnapshot()).toEqual([]));
  const resultArea = screen.getByRole("region", {
    name: "Evaluate member list",
  });
  const activate = within(resultArea).getByRole("button", {
    name: "Activate member list",
  });
  expect(activate).toBeEnabled();
  expect(
    screen.getAllByRole("button", { name: "Activate member list" }),
  ).toHaveLength(1);
  expect(
    screen.queryByRole("button", { name: "Show members" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByText(
      "Activate this saved list to use it and show its members.",
    ),
  ).toBeInTheDocument();
  expect(
    calls.some(
      (body) => body.program.function === "metadata.member_list.activate",
    ),
  ).toBe(false);
  fireEvent.click(activate);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
    ).toBeEnabled(),
  );
  expect(
    calls.find((body) => body.program.function.endsWith(".activate")).program
      .arguments,
  ).toEqual({
    listId: "review",
    expectedStateToken: "b".repeat(64),
    expectedMetadataRevision: 7,
    expectedPolicyRevision: 3,
  });
  fireEvent.click(
    screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
  );
  await screen.findByText("2 selected members");
  expect(
    calls.every((body) =>
      body.program.function.startsWith("metadata.member_list."),
    ),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
  fireEvent.change(screen.getByLabelText("Member list name"), {
    target: { value: "Changed scope" },
  });
  expect(
    screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Deactivate member list" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Review member-list deletion" }),
  ).toBeDisabled();
});

it.each(["parents", "base", "children"])(
  "builds the %s selector through domain controls without Python",
  async (kind) => {
    const save = vi.fn(async (_value: unknown) => {});
    render(editor({ onSave: save }));
    fillIdentity();
    fireEvent.change(screen.getByLabelText("Selection method"), {
      target: { value: kind },
    });
    fireEvent.change(screen.getByLabelText("Hierarchy"), {
      target: { value: "main" },
    });
    fireEvent.change(screen.getByLabelText("Starting member ID"), {
      target: { value: "Total" },
    });
    if (kind === "base")
      expect(
        screen.queryByLabelText("Include starting member"),
      ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0]).toEqual({
      ...definition,
      expression: {
        kind,
        hierarchyId: "main",
        memberId: "Total",
        includeSelf: false,
      },
    });
  },
);

it("reads attributes only in the selected dimension and preserves Boolean values", async () => {
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      expect(body.program.function).toBe("metadata.attribute-definition.list");
      expect(body.program.arguments.dimensionId).toBe("Product");
      return response({
        rows: [
          {
            attribute_id: "Enabled",
            display_name: "Enabled",
            value_type: "Boolean",
            status: "Active",
          },
        ],
        hasMore: false,
        nextAfterAttributeId: null,
        metadataRevision: 7,
      });
    }),
  );
  const save = vi.fn(async (_value: unknown) => {});
  render(
    editor({
      onSave: save,
      catalog: {
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.attribute-definition.list": {} as never,
        },
      },
    }),
  );
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Selection method"), {
    target: { value: "attribute" },
  });
  await screen.findByText("Enabled (Boolean)");
  fireEvent.change(screen.getByLabelText("Member attribute"), {
    target: { value: "Enabled" },
  });
  fireEvent.change(screen.getByLabelText("Attribute value"), {
    target: { value: "false" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...definition,
    expression: {
      kind: "attribute",
      attributeId: "Enabled",
      operator: "eq",
      value: false,
    },
  });
  expect(calls).toHaveLength(1);
});

it("opens compound expressions in controls and preserves them through JSON switching", async () => {
  const initial = {
    ...definition,
    parameters: [{ name: "Chosen", type: "Member", required: true }],
    expression: {
      kind: "order",
      source: {
        kind: "union",
        items: [
          { kind: "explicit", memberIds: ["P1"] },
          { kind: "parameter", name: "Chosen" },
        ],
      },
      by: "member_id",
      direction: "descending",
      attributeId: null,
    },
    limits: { nodeCount: 4, memberReferenceCount: 1 },
  };
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ initial, onSave: save }));
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
  expect(
    screen.getByRole("navigation", { name: "Selection structure" }),
  ).toHaveTextContent("Member input · Chosen");
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  expect(
    JSON.parse(
      (
        screen.getByLabelText(
          "Selection expression JSON",
        ) as HTMLTextAreaElement
      ).value,
    ),
  ).toEqual(initial.expression);
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
  fireEvent.change(screen.getByLabelText("Member list name"), {
    target: { value: "Changed scope" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  const { limits: _limits, ...expected } = initial;
  expect(save.mock.calls[0][0]).toEqual({ ...expected, name: "Changed scope" });
});

it("rejects inexact advanced expression and parameter numbers before save", async () => {
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ onSave: save }));
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1" },
  });
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  const inexactExpression =
    '{"kind":"attribute","attributeId":"Rate","operator":"eq","value":0.99999999999999999}';
  fireEvent.change(screen.getByLabelText("Selection expression JSON"), {
    target: { value: inexactExpression },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "exact safe integers",
  );
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Selection expression JSON")).toHaveValue(
    inexactExpression,
  );
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  expect(screen.getByLabelText("Edit expression JSON")).toBeChecked();
  expect(screen.getByLabelText("Selection expression JSON")).toHaveValue(
    inexactExpression,
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);

  const exactExpression =
    '{"kind":"attribute","attributeId":"Rate","operator":"eq","value":"0.99999999999999999"}';
  fireEvent.change(screen.getByLabelText("Selection expression JSON"), {
    target: { value: exactExpression },
  });
  fireEvent.change(screen.getByLabelText("Parameter declarations JSON"), {
    target: {
      value: '[{"name":"Count","type":"Integer","default":9007199254740993}]',
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "exact safe integers",
  );
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Selection expression JSON")).toHaveValue(
    exactExpression,
  );
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Parameter declarations JSON"), {
    target: { value: "[]" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...definition,
    expression: {
      kind: "attribute",
      attributeId: "Rate",
      operator: "eq",
      value: "0.99999999999999999",
    },
  });
});

it("keeps an existing list's exact unfinished editor through unrelated metadata changes", async () => {
  let metadata = 7;
  const reads: string[] = [];
  const saves: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      const fn = body.program.function;
      reads.push(fn);
      if (fn === "metadata.member_list.save") {
        saves.push(body);
        return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
      }
      const item = { ...selection, currentMetadataRevision: metadata };
      return response(
        fn.endsWith(".list")
          ? {
              memberLists: [item],
              nextAfterListId: null,
              collectionToken: "f".repeat(64),
            }
          : item,
      );
    }),
  );
  installOperationAdmissionFixture("4");
  const view = render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review scope" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit definition" }),
  );
  fireEvent.change(screen.getByLabelText("Member list name"), {
    target: { value: "My unfinished list" },
  });
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  fireEvent.change(screen.getByLabelText("Selection expression JSON"), {
    target: { value: '{"kind": "explicit", "memberIds": [' },
  });
  metadata = 8;
  reads.length = 0;
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, metadata },
      }}
    />,
  );
  expect(screen.getByLabelText("Member list name")).toHaveValue(
    "My unfinished list",
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Selection expression JSON")).toHaveValue(
    '{"kind": "explicit", "memberIds": [',
  );
  expect(reads).toContain("metadata.member_list.read");
  expect(
    reads.every((fn) => fn.endsWith(".read") || fn.endsWith(".list")),
  ).toBe(true);
  expect(unsavedWorkSnapshot()).toContainEqual({
    id: "native-selection-definition",
    label: "Unsaved member list",
  });
  fireEvent.change(screen.getByLabelText("Selection expression JSON"), {
    target: { value: JSON.stringify(definition.expression) },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0].program.arguments).toEqual({
    definition: { ...definition, name: "My unfinished list" },
    expectedStateToken: selection.stateToken,
    expectedMetadataRevision: 8,
    expectedPolicyRevision: 3,
  });
});

it.each(["replaced", "forbidden", "unavailable"])(
  "retains edited criteria without rebasing when the current list is %s",
  async (outcome) => {
    let metadata = 7;
    let refused = true;
    const requests: any[] = [];
    const transition = vi.fn((action: () => void) => action());
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(init.body);
        requests.push(body);
        const item = {
          ...selection,
          currentMetadataRevision: metadata,
          ...(metadata === 8 && outcome === "replaced"
            ? {
                stateToken: "b".repeat(64),
                canonicalDigest: "c".repeat(64),
                name: "Changed by a colleague",
                definition: { ...definition, name: "Changed by a colleague" },
              }
            : {}),
        };
        if (body.program.function.endsWith(".list"))
          return response({
            memberLists: [item],
            nextAfterListId: null,
            collectionToken: "f".repeat(64),
          });
        if (metadata === 8 && refused && outcome !== "replaced")
          return Response.json(
            {
              code:
                outcome === "forbidden" ? "FORBIDDEN" : "SERVICE_UNAVAILABLE",
            },
            { status: outcome === "forbidden" ? 403 : 503 },
          );
        return response(item);
      }),
    );
    const view = render(
      <MemberLists
        app={app}
        catalog={catalog}
        onRequestTransition={transition}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Review scope" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit definition" }),
    );
    fireEvent.change(screen.getByLabelText("Member list name"), {
      target: { value: "Unsaved personal edit" },
    });
    metadata = 8;
    requests.length = 0;
    view.rerender(
      <MemberLists
        app={app}
        catalog={{
          ...catalog,
          revisions: { ...catalog.revisions, metadata },
        }}
        onRequestTransition={transition}
      />,
    );
    const retry = await screen.findByRole("button", {
      name: "Retry loading current list",
    });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(screen.getByLabelText("Member list name")).toHaveValue(
      "Unsaved personal edit",
    );
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeDisabled();
    expect(
      screen.queryByText("Saved criteria", { selector: "summary" }),
    ).toBeNull();
    expect(
      requests.every((body) => /\.(read|list)$/.test(body.program.function)),
    ).toBe(true);
    if (outcome === "replaced") {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The saved member list changed.",
      );
      transition.mockClear();
      fireEvent.click(
        screen.getByRole("button", { name: "Reload saved list" }),
      );
      expect(transition).toHaveBeenCalledOnce();
      await screen.findByRole("heading", { name: "Changed by a colleague" });
      expect(screen.queryByLabelText("Member-list editor")).toBeNull();
    } else {
      refused = false;
      fireEvent.click(retry);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Save member list" }),
        ).toBeEnabled(),
      );
      expect(screen.getByLabelText("Member list name")).toHaveValue(
        "Unsaved personal edit",
      );
    }
    view.rerender(
      <MemberLists
        app={app}
        catalog={{
          ...catalog,
          applicationAccess: { ...catalog.applicationAccess, subjectId: "bob" },
        }}
      />,
    );
    expect(screen.queryByLabelText("Member-list editor")).toBeNull();
    expect(screen.queryByDisplayValue("Unsaved personal edit")).toBeNull();
  },
);

it("keeps invalid structured input and ignores a late context read", async () => {
  let metadata = 7;
  let finishOld!: (response: Response) => void;
  let oldSignal: AbortSignal | undefined;
  const item = {
    ...selection,
    definition: {
      ...definition,
      expression: {
        kind: "attribute",
        attributeId: "Rank",
        operator: "eq",
        value: 3,
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      if (fn.endsWith(".list"))
        return response({
          memberLists: [item],
          nextAfterListId: null,
          collectionToken: "f".repeat(64),
        });
      if (metadata === 8) {
        oldSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finishOld = resolve;
        });
      }
      return response({ ...item, currentMetadataRevision: metadata });
    }),
  );
  const view = render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review scope" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit definition" }),
  );
  const input = screen.getByLabelText("Attribute value");
  fireEvent.change(input, { target: { value: "9007199254740993" } });
  metadata = 8;
  view.rerender(
    <MemberLists
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, metadata } }}
    />,
  );
  await waitFor(() => expect(finishOld).toBeDefined());
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  metadata = 9;
  view.rerender(
    <MemberLists
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, metadata } }}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
  expect(oldSignal?.aborted).toBe(true);
  await act(async () =>
    finishOld(
      response({
        ...item,
        stateToken: "b".repeat(64),
        currentMetadataRevision: 8,
      }),
    ),
  );
  expect(screen.getByLabelText("Attribute value")).toBe(input);
  expect(input).toHaveValue("9007199254740993");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(input).toBeInvalid();
  expect(screen.getByLabelText("Member-list editor")).toBeInTheDocument();
});

it("continues a new list after metadata changes without replacing its unfinished input", async () => {
  const saves: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.program.function === "metadata.member_list.save") {
        saves.push(body);
        return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
      }
      return response({
        memberLists: [],
        nextAfterListId: null,
        collectionToken: "f".repeat(64),
      });
    }),
  );
  installOperationAdmissionFixture("4");
  const view = render(<MemberLists app={app} catalog={catalog} />);
  await startNewMemberList();
  fillIdentity();
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  const raw = screen.getByLabelText("Selection expression JSON");
  fireEvent.change(raw, {
    target: { value: '{"kind":"explicit","memberIds":[' },
  });
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, metadata: 8, policy: 4 },
      }}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Selection expression JSON")).toBe(raw);
  expect(raw).toHaveValue('{"kind":"explicit","memberIds":[');
  expect(screen.getByLabelText("Member list name")).toHaveValue("Review scope");
  expect(saves).toEqual([]);
  fireEvent.change(raw, {
    target: { value: JSON.stringify(definition.expression) },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(saves[0].program.arguments).toEqual({
    definition,
    expectedMetadataRevision: 8,
    expectedPolicyRevision: 4,
  });
  expect(saves[0].program.arguments).not.toHaveProperty("expectedStateToken");
});

it("continues a same-user new draft only while current access permits saving", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body).program.function);
      return response({
        memberLists: [],
        nextAfterListId: null,
        collectionToken: "f".repeat(64),
      });
    }),
  );
  const view = render(<MemberLists app={app} catalog={catalog} />);
  await startNewMemberList();
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1" },
  });
  view.rerender(
    <MemberLists
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 2 } }}
    />,
  );
  expect(screen.getByLabelText("Member list name")).toHaveValue("Review scope");
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeEnabled();
  expect(unsavedWorkSnapshot()).toEqual([
    { id: "native-selection-definition", label: "Unsaved member list" },
  ]);
  const revoked = { ...catalog.functions };
  delete revoked["metadata.member_list.save"];
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: revoked,
        revisions: { ...catalog.revisions, security: 3 },
      }}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  expect(
    screen.getByText(/Your current access does not allow saving member lists/),
  ).toBeVisible();
  expect(screen.getByLabelText("Member IDs, one per line")).toHaveValue("P1");
  view.rerender(
    <MemberLists
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, security: 4 } }}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Member list name")).toHaveValue("Review scope");
  expect(requests.every((fn) => fn === "metadata.member_list.list")).toBe(true);
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        applicationAccess: { ...catalog.applicationAccess, subjectId: "bob" },
      }}
    />,
  );
  expect(screen.queryByLabelText("Member-list editor")).not.toBeInTheDocument();
  expect(unsavedWorkSnapshot()).toEqual([]);
});

it("does not replace an admitted new-list save when its outcome is unknown and metadata changes", async () => {
  const saves: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.program.function === "metadata.member_list.save") {
        saves.push(body);
        return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
      }
      return response({
        memberLists: [],
        nextAfterListId: null,
        collectionToken: "f".repeat(64),
      });
    }),
  );
  installOperationAdmissionFixture("4");
  const view = render(<MemberLists app={app} catalog={catalog} />);
  await startNewMemberList();
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await screen.findByText(
    "The original member-list change is still unconfirmed.",
  );
  expect(saves).toHaveLength(1);
  const original = structuredClone(saves[0]);
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, metadata: 8, policy: 4 },
      }}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  expect(screen.getByLabelText("Member list name")).toHaveValue("Review scope");
  expect(
    screen.getByRole("region", { name: "Member-list change outcome" }),
  ).toHaveTextContent(original.idempotencyKey);
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(saves).toEqual([original]);
  expect(original.program.arguments).toEqual({
    definition,
    expectedMetadataRevision: 7,
    expectedPolicyRevision: 3,
  });
});

it("does not expose a late list response to a different identity in the same application", async () => {
  const resolves: ((value: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolves.push(done);
        }),
    ),
  );
  const view = render(<MemberLists app={app} catalog={catalog} />);
  await waitFor(() => expect(resolves).toHaveLength(1));
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        applicationAccess: {
          ...catalog.applicationAccess,
          issuer: "other-issuer",
        },
      }}
    />,
  );
  await waitFor(() => expect(resolves).toHaveLength(2));
  await act(async () =>
    resolves[0](
      response({
        memberLists: [selection],
        nextAfterListId: null,
        collectionToken: "f".repeat(64),
      }),
    ),
  );
  expect(
    screen.queryByRole("button", { name: "Review scope" }),
  ).not.toBeInTheDocument();
  await act(async () =>
    resolves[1](
      response({
        memberLists: [],
        nextAfterListId: null,
        collectionToken: "e".repeat(64),
      }),
    ),
  );
  await waitFor(() =>
    expect(screen.queryByText("Working…")).not.toBeInTheDocument(),
  );
});

it("opens a legacy draft with no compiled payload without enabling native editing or execution", async () => {
  const item = {
    ...selection,
    definition: null,
    sourceCurrent: false,
    valid: false,
    source: { programId: "legacy", sourceDigest: "f".repeat(64) },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) =>
      response(
        JSON.parse(init.body).program.function.endsWith(".list")
          ? {
              memberLists: [item],
              nextAfterListId: null,
              collectionToken: "f".repeat(64),
            }
          : item,
      ),
    ),
  );
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review scope" }));
  await screen.findByText(/This selection is managed by its Python source/);
  expect(screen.queryByLabelText("Member-list editor")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Review member-list deletion" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
  ).toBeDisabled();
});

it("rejects an evaluation response for a replaced saved definition", async () => {
  const item = {
    ...selection,
    status: "Active",
    active: true,
    executable: true,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      if (fn.endsWith(".list"))
        return response({
          memberLists: [item],
          nextAfterListId: null,
          collectionToken: "f".repeat(64),
        });
      if (fn.endsWith(".read")) return response(item);
      return response({
        listId: item.listId,
        stateToken: "b".repeat(64),
        canonicalDigest: item.canonicalDigest,
        memberCount: 1,
        memberIds: ["Unexpected"],
        metadataRevision: 7,
      });
    }),
  );
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review scope" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: /^(Show|Refresh|Loading) members/,
    }),
  );
  await screen.findByText(
    "The saved selection changed. Reopen it before evaluating again.",
  );
  expect(screen.queryByText("Unexpected")).not.toBeInTheDocument();
});

it("retains the draft and checks the original before retrying an interrupted Save", async () => {
  const saves: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.program.function.endsWith(".save")) {
        saves.push(body);
        if (saves.length === 1)
          return new Response(JSON.stringify({ code: "SERVICE_UNAVAILABLE" }), {
            status: 503,
          });
        return Response.json({
          languageVersion: 2,
          function: body.program.function,
          result: {
            operationId: body.idempotencyKey,
            listId: "review",
            stateToken: selection.stateToken,
            status: "Saved",
            metadataRevision: 7,
            policyRevision: 3,
          },
        });
      }
      if (body.program.function === "application.operation.receipt.read") {
        expect(body.program.arguments.operationId).toBe(
          saves[0].idempotencyKey,
        );
        return Response.json(
          { code: "OPERATION_RECEIPT_NOT_FOUND" },
          { status: 404 },
        );
      }
      if (body.program.function.endsWith(".list"))
        return response({
          memberLists: [selection],
          nextAfterListId: null,
          collectionToken: "f".repeat(64),
        });
      return response(selection);
    }),
  );
  installOperationAdmissionFixture("4");
  render(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "application.operation.receipt.read": {},
        },
      }}
    />,
  );
  await startNewMemberList();
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await screen.findByText(
    "The original member-list change is still unconfirmed.",
  );
  expect(screen.getByLabelText("Member list name")).toHaveValue("Review scope");
  expect(unsavedWorkSnapshot().map(({ label }) => label)).toEqual(
    expect.arrayContaining([
      "Unsaved member list",
      "Member-list change with an unconfirmed outcome",
    ]),
  );
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Read original member-list outcome" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry original member-list request",
    }),
  );
  await screen.findByRole("button", { name: "Activate member list" });
  expect(saves).toHaveLength(2);
  expect(saves[0]).toEqual(saves[1]);
});

it("cancels an obsolete admission before any effect and continues the same draft from current context", async () => {
  let resolveAdmission!: (value: Response) => void;
  let admissionSignal: AbortSignal | undefined;
  const admissions: any[] = [];
  const effects: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (String(_url) === "/api/operation-admission") {
        admissions.push(body);
        if (admissions.length > 1) return operationAdmissionResponse("5");
        admissionSignal = init.signal;
        return new Promise<Response>((done) => {
          resolveAdmission = done;
        });
      }
      if (body.program.function.endsWith(".list"))
        return response({
          memberLists: [],
          nextAfterListId: null,
          collectionToken: "f".repeat(64),
        });
      effects.push(body);
      return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
    }),
  );
  const view = render(<MemberLists app={app} catalog={catalog} />);
  await startNewMemberList();
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(resolveAdmission).toBeDefined());
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, metadata: 8, security: 2 },
      }}
    />,
  );
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  expect(admissionSignal?.aborted).toBe(true);
  await act(async () => resolveAdmission(operationAdmissionResponse("4")));
  expect(effects).toEqual([]);
  expect(screen.getByLabelText("Member list name")).toHaveValue("Review scope");
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeEnabled();
  expect(unsavedWorkSnapshot()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(effects).toHaveLength(1));
  expect(admissions).toHaveLength(2);
  expect(admissions[0].program.arguments.expectedMetadataRevision).toBe(7);
  expect(admissions[1].program.arguments.expectedMetadataRevision).toBe(8);
  expect(effects[0].program).toEqual(admissions[1].program);
  expect(effects[0].idempotencyKey).toContain("5".repeat(32));
});

it("refuses to combine a newer definition metadata cut with the displayed application context", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) =>
      response(
        JSON.parse(init.body).program.function.endsWith(".list")
          ? {
              memberLists: [selection],
              nextAfterListId: null,
              collectionToken: "f".repeat(64),
            }
          : { ...selection, currentMetadataRevision: 8 },
      ),
    ),
  );
  render(<MemberLists app={app} catalog={catalog} />);
  fireEvent.click(await screen.findByRole("button", { name: "Review scope" }));
  await screen.findByText(
    "The application changed while opening this selection. Refresh the application and try again.",
  );
  expect(screen.queryByLabelText("Member-list editor")).not.toBeInTheDocument();
});

it("creates a compound member list with a typed input without entering JSON", async () => {
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ onSave: save }));
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1\nP2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add input" }));
  fireEvent.change(screen.getByLabelText("Input 1 name"), {
    target: { value: "Target" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Keep in common with…" }));
  fireEvent.change(screen.getByLabelText("Selection method"), {
    target: { value: "parameter" },
  });
  fireEvent.change(screen.getByLabelText("Member input"), {
    target: { value: "Target" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...definition,
    parameters: [{ name: "Target", type: "Member", required: true }],
    expression: {
      kind: "intersection",
      items: [
        { kind: "explicit", memberIds: ["P1", "P2"] },
        { kind: "parameter", name: "Target" },
      ],
    },
  });
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
});

it("edits ordering while preserving nested operations, placements, scalar types and all input types", async () => {
  const children = [
    "parents",
    "base",
    "children",
    "descendants",
    "ancestors",
    "siblings",
    "leaves",
  ].map((kind) => ({
    kind,
    hierarchyId: "Management",
    memberId: "P1",
    includeSelf: false,
  }));
  const expression = {
    kind: "order",
    by: "attribute",
    attributeId: "SortCode",
    direction: "descending",
    source: {
      kind: "difference",
      source: {
        kind: "intersection",
        items: [
          {
            kind: "union",
            items: [
              ...children,
              {
                kind: "navigation",
                operation: "ancestors",
                scope: "hierarchy",
                hierarchyId: "Management",
                anchor: {
                  memberId: "P2",
                  pathRelationshipIds: ["world-p1", "p1-p2"],
                },
                includeSelf: true,
                allParents: false,
              },
            ],
          },
          {
            kind: "attribute",
            attributeId: "Segment",
            operator: "in",
            value: [null, false, "0.1234567890123456789", 9007199254740991, ""],
          },
        ],
      },
      subtract: { kind: "parameter", name: "Omit" },
    },
  };
  const parameters = ["Member", "String", "Decimal", "Boolean", "Date"].map(
    (type, i) => ({ name: i ? `Input${i}` : "Omit", type, required: i === 0 }),
  );
  const save = vi.fn(async (_value: unknown) => {});
  render(
    editor({
      initial: { ...definition, expression, parameters },
      onSave: save,
    }),
  );
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
  fireEvent.change(screen.getByLabelText("Order by"), {
    target: { value: "name" },
  });
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...definition,
    parameters,
    expression: { ...expression, by: "name", attributeId: null },
  });
});

it("keeps invalid numeric edits visible across authority changes and blocks saving or switching parts", async () => {
  const save = vi.fn(async (_value: unknown) => {});
  const initial = {
    ...definition,
    expression: {
      kind: "attribute",
      attributeId: "Rank",
      operator: "eq",
      value: 3,
    },
  };
  const view = render(editor({ initial, onSave: save }));
  fireEvent.change(screen.getByLabelText("Attribute value"), {
    target: { value: "9007199254740993" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Combine with…" }));
  expect(
    screen.queryByRole("navigation", { name: "Selection structure" }),
  ).toBeNull();
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
  view.rerender(editor({ initial, onSave: save, current: false }));
  view.rerender(editor({ initial, onSave: save, current: true }));
  expect(screen.getByLabelText("Attribute value")).toHaveValue(
    "9007199254740993",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Attribute value"), {
    target: { value: "9007199254740991" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...initial,
    expression: { ...initial.expression, value: 9007199254740991 },
  });
});

it("renames a referenced input without capturing another input's references", async () => {
  const initial = {
    ...definition,
    parameters: [
      { name: "Target", type: "Member", required: true },
      { name: "Other", type: "Member", required: false },
    ],
    expression: {
      kind: "difference",
      source: { kind: "parameter", name: "Target" },
      subtract: { kind: "parameter", name: "Other" },
    },
  };
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ initial, onSave: save }));
  fireEvent.change(screen.getByLabelText("Input 1 name"), {
    target: { value: "Other" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(save).not.toHaveBeenCalled();
  expect(
    screen.getByRole("navigation", { name: "Selection structure" }),
  ).toHaveTextContent("Member input · Target");
  fireEvent.change(screen.getByLabelText("Input 1 name"), {
    target: { value: "Chosen" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...initial,
    parameters: [
      { ...initial.parameters[0], name: "Chosen" },
      initial.parameters[1],
    ],
    expression: {
      ...initial.expression,
      source: { kind: "parameter", name: "Chosen" },
    },
  });
});

it("returns an unfinished selection from JSON to controls without inventing members", async () => {
  render(editor());
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  expect(screen.getByLabelText("Edit expression JSON")).not.toBeChecked();
  expect(screen.getByLabelText("Member IDs, one per line")).toHaveValue("");
});

it("shows the actual saved scope-top operation and retains the native depth limit", async () => {
  const top = {
    kind: "navigation",
    operation: "top",
    scope: "dimension",
    hierarchyId: null,
    anchor: null,
    includeSelf: false,
    allParents: false,
  };
  const view = render(editor({ initial: { ...definition, expression: top } }));
  expect(screen.getByLabelText("Members to include")).toHaveValue("top");
  expect(screen.getByRole("option", { name: "Scope top" })).toBeInTheDocument();
  view.unmount();
  let expression: Record<string, unknown> = {
    kind: "explicit",
    memberIds: ["P1"],
  };
  for (let i = 0; i < 15; i++)
    expression = {
      kind: "order",
      source: expression,
      by: "name",
      direction: "ascending",
      attributeId: null,
    };
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ initial: { ...definition, expression }, onSave: save }));
  fireEvent.click(screen.getByRole("button", { name: "Order…" }));
  expect(screen.getByRole("alert")).toHaveTextContent("structure limit");
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({ ...definition, expression });
});

it("does not drop another row's unfinished number when removing an attribute value", async () => {
  const initial = {
    ...definition,
    expression: {
      kind: "attribute",
      attributeId: "Rank",
      operator: "in",
      value: [1, 2],
    },
  };
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ initial, onSave: save }));
  fireEvent.change(screen.getByLabelText("Value 2"), {
    target: { value: "-" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Remove value 1" }));
  expect(screen.getByLabelText("Value 2")).toHaveValue("-");
  expect(screen.getByLabelText("Value 1")).toHaveValue("1");
  fireEvent.click(screen.getByRole("button", { name: "Remove value 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...initial,
    expression: { ...initial.expression, value: [1] },
  });
});

it("reorders and removes compound parts without changing remaining membership or order", async () => {
  const save = vi.fn(async (_value: unknown) => {});
  const items = ["P1", "P2", "P3"].map((id) => ({
    kind: "explicit",
    memberIds: [id],
  }));
  render(
    editor({
      initial: { ...definition, expression: { kind: "union", items } },
      onSave: save,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Move part 3 up" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove part 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove part 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...definition,
    expression: items[2],
  });
});

it("lets a creator replace an unfinished member-input part without first declaring an input", async () => {
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ onSave: save }));
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Selection method"), {
    target: { value: "parameter" },
  });
  expect(screen.getByLabelText(/^Member input/)).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Selection method"), {
    target: { value: "explicit" },
  });
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...definition,
    expression: { kind: "explicit", memberIds: ["P2"] },
  });
});

it.each(["rename the other input", "swap the names"])(
  "settles linked input names when a creator chooses to %s",
  async (action) => {
    const initial = {
      ...definition,
      parameters: [
        { name: "Target", type: "Member", required: true },
        { name: "Omit", type: "Member", required: false },
      ],
      expression: {
        kind: "difference",
        source: { kind: "parameter", name: "Target" },
        subtract: { kind: "parameter", name: "Omit" },
      },
    };
    const save = vi.fn(async (_value: unknown) => {});
    render(editor({ initial, onSave: save }));
    const first = screen.getByLabelText("Input 1 name");
    const second = screen.getByLabelText("Input 2 name");
    fireEvent.change(first, { target: { value: "Omit" } });
    expect(first).toBeInvalid();
    fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
    expect(save).not.toHaveBeenCalled();
    const secondName = action === "swap the names" ? "Target" : "Excluded";
    fireEvent.change(second, { target: { value: secondName } });
    expect(first).toBeValid();
    expect(second).toBeValid();
    fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0]).toEqual({
      ...initial,
      parameters: [
        { ...initial.parameters[0], name: "Omit" },
        { ...initial.parameters[1], name: secondName },
      ],
      expression: {
        kind: "difference",
        source: { kind: "parameter", name: "Omit" },
        subtract: { kind: "parameter", name: secondName },
      },
    });
  },
);

it("settles a pending name when the conflicting unused input is removed", async () => {
  const initial = {
    ...definition,
    parameters: [
      { name: "Target", type: "Member", required: true },
      { name: "Spare", type: "String", required: false },
    ],
    expression: { kind: "parameter", name: "Target" },
  };
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ initial, onSave: save }));
  const first = screen.getByLabelText("Input 1 name");
  fireEvent.change(first, { target: { value: "Spare" } });
  expect(first).toBeInvalid();
  fireEvent.click(screen.getByRole("button", { name: "Remove input 2" }));
  expect(screen.queryByLabelText("Input 2 name")).toBeNull();
  expect(first).toBeValid();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...initial,
    parameters: [{ ...initial.parameters[0], name: "Spare" }],
    expression: { kind: "parameter", name: "Spare" },
  });
});

it("retains unfinished names through input edits, additions and removal of a preceding row", async () => {
  const initial = {
    ...definition,
    parameters: [
      { name: "Extra", type: "String", required: false },
      { name: "Target", type: "Member", required: true },
    ],
    expression: { kind: "parameter", name: "Target" },
  };
  const save = vi.fn(async (_value: unknown) => {});
  render(editor({ initial, onSave: save }));
  fireEvent.change(screen.getByLabelText("Input 2 name"), {
    target: { value: "unfinished name" },
  });
  fireEvent.change(screen.getByLabelText("Input 1 type"), {
    target: { value: "Boolean" },
  });
  fireEvent.click(screen.getAllByRole("checkbox", { name: "Required" })[1]);
  fireEvent.click(screen.getByRole("button", { name: "Add input" }));
  expect(screen.getByRole("button", { name: "Remove input 2" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Remove input 1" }));
  const name = screen.getByLabelText("Input 1 name");
  expect(name).toHaveValue("unfinished name");
  expect(name).toBeInvalid();
  expect(name).toHaveAccessibleDescription(/starting with a letter or digit/);
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(name, { target: { value: "Selected" } });
  expect(name).toBeValid();
  expect(screen.getByRole("button", { name: "Remove input 1" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(save.mock.calls[0][0]).toEqual({
    ...initial,
    parameters: [
      { name: "Selected", type: "Member", required: false },
      { name: "Input1", type: "Member", required: true },
    ],
    expression: { kind: "parameter", name: "Selected" },
  });
});

it("blocks saving when its metadata read proves the authoring catalog is stale", async () => {
  const save = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      response({
        rows: [
          {
            dimension_id: "Product",
            name: "Product",
            model_role: "custom",
            status: "Active",
          },
        ],
        metadataRevision: 8,
        nextAfterDimensionId: null,
      }),
    ),
  );
  render(
    editor({
      initial: definition,
      onSave: save,
      catalog: {
        ...catalog,
        functions: { ...catalog.functions, "metadata.dimension.list": {} },
      },
    }),
  );
  await screen.findByText(
    "Application metadata changed. Reopen this editor before saving.",
  );
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(save).not.toHaveBeenCalled();
});

const dimensionPage = (revision: number) => ({
  rows: [
    {
      dimension_id: "Product",
      name: "Product",
      model_role: "custom",
      status: "Active",
    },
  ],
  metadataRevision: revision,
  nextAfterDimensionId: null,
});
const dimensionCatalog = {
  ...catalog,
  functions: { ...catalog.functions, "metadata.dimension.list": {} },
};

it("refreshes stale authoring context in the background, retains the draft and saves with published current pins", async () => {
  const fresh = {
    ...dimensionCatalog,
    revisions: { ...catalog.revisions, metadata: 8 },
  };
  let finishRead!: (value: Response) => void;
  let finishRefresh!: () => void;
  const refreshes: { signal: AbortSignal; background: boolean }[] = [];
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { program } = JSON.parse(init.body);
      calls.push(program);
      if (program.function === "metadata.member_list.list")
        return response({
          memberLists: [],
          nextAfterListId: null,
          collectionToken: "f".repeat(64),
        });
      if (program.function === "metadata.dimension.list") {
        if (program.arguments.expectedMetadataRevision === 7)
          return new Promise<Response>((resolve) => {
            finishRead = resolve;
          });
        return response(dimensionPage(8));
      }
      if (program.function === "metadata.member_list.save")
        return new Response("Unavailable", { status: 503 });
      throw new Error(`Unexpected ${program.function}`);
    }),
  );
  installOperationAdmissionFixture();
  function Workspace() {
    const [current, setCurrent] = useState(dimensionCatalog);
    return (
      <MemberLists
        app={app}
        catalog={current}
        onRefreshCatalog={(signal, background) => {
          refreshes.push({ signal: signal!, background: background! });
          return new Promise((resolve) => {
            finishRefresh = () => {
              setCurrent(fresh);
              resolve(fresh);
            };
          });
        }}
      />
    );
  }
  render(<Workspace />);
  await startNewMemberList();
  fillIdentity();
  fireEvent.change(screen.getByLabelText("Member IDs, one per line"), {
    target: { value: "P1" },
  });
  fireEvent.click(screen.getByLabelText("Edit expression JSON"));
  const raw = screen.getByLabelText("Selection expression JSON");
  const unfinished = '{"kind":"explicit","memberIds":[';
  fireEvent.change(raw, { target: { value: unfinished } });
  await waitFor(() => expect(finishRead).toBeTypeOf("function"));
  await act(async () => finishRead(response(dimensionPage(8))));
  await screen.findByText("Updating application metadata…");
  expect(refreshes).toHaveLength(1);
  expect(refreshes[0].background).toBe(true);
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  expect(raw).toHaveValue(unfinished);
  expect(raw).not.toBeDisabled();
  expect(calls.some((c) => c.function === "metadata.member_list.save")).toBe(
    false,
  );
  await act(async () => finishRefresh());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Selection expression JSON")).toBe(raw);
  expect(raw).toHaveValue(unfinished);
  fireEvent.change(raw, {
    target: { value: '{"kind":"explicit","memberIds":["P1"]}' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() =>
    expect(calls.some((c) => c.function === "metadata.member_list.save")).toBe(
      true,
    ),
  );
  const saves = calls.filter((c) => c.function === "metadata.member_list.save");
  expect(saves).toHaveLength(1);
  expect(saves[0].arguments).toMatchObject({
    expectedMetadataRevision: 8,
    expectedPolicyRevision: 3,
    definition: {
      listId: "review",
      expression: { kind: "explicit", memberIds: ["P1"] },
    },
  });
  expect(saves[0].arguments).not.toHaveProperty("expectedStateToken");
  expect(
    calls
      .filter((c) => c.function === "metadata.dimension.list")
      .map((c) => c.arguments.expectedMetadataRevision),
  ).toEqual([7, 8]);
});

it.each(["failed read", "unchanged context"])(
  "keeps stale saving blocked after %s and retries only when requested",
  async (failure) => {
    const fresh = {
      ...dimensionCatalog,
      revisions: { ...catalog.revisions, metadata: 8 },
    };
    const refresh = vi
      .fn()
      .mockImplementationOnce(() =>
        failure === "failed read"
          ? Promise.reject(new Error("Unavailable"))
          : Promise.resolve(dimensionCatalog),
      )
      .mockResolvedValue(fresh);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(dimensionPage(8))),
    );
    const props = {
      initial: definition,
      catalog: dimensionCatalog,
      onRefreshCatalog: refresh,
    };
    const view = render(editor(props));
    await screen.findByText(
      "Application metadata could not be updated. Try again before saving.",
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Member list name"), {
      target: { value: "Retained name" },
    });
    view.rerender(editor({ ...props, catalog: { ...dimensionCatalog } }));
    expect(refresh).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry metadata update" }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    view.rerender(editor({ ...props, catalog: fresh }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save member list" }),
      ).toBeEnabled(),
    );
    expect(screen.getByLabelText("Member list name")).toHaveValue(
      "Retained name",
    );
  },
);

it("cancels an in-flight authoring context update when its editor unmounts", async () => {
  let signal!: AbortSignal;
  let reject!: (reason: unknown) => void;
  const refresh = vi.fn((current?: AbortSignal) => {
    signal = current!;
    return new Promise<ApplicationCatalog>((_resolve, fail) => {
      reject = fail;
    });
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response(dimensionPage(8))),
  );
  const view = render(
    editor({
      initial: definition,
      catalog: dimensionCatalog,
      onRefreshCatalog: refresh,
    }),
  );
  await screen.findByText("Updating application metadata…");
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => reject(new Error("Late failure")));
  expect(screen.queryByText(/Application metadata could not/)).toBeNull();
});

it("waits for the first metadata read before allowing a save", async () => {
  let finish!: (value: Response) => void;
  const save = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    ),
  );
  render(
    editor({ initial: definition, catalog: dimensionCatalog, onSave: save }),
  );
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Member list name"), {
    target: { value: "Keep editing during the read" },
  });
  expect(screen.getByLabelText("Member list name")).not.toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  expect(save).not.toHaveBeenCalled();
  await act(async () => finish(response(dimensionPage(7))));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
});

it("keeps Save waiting for the new dimension when an old attribute read arrives late", async () => {
  const reads: { signal: AbortSignal; finish: (value: Response) => void }[] =
    [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, init) =>
        new Promise<Response>((finish) =>
          reads.push({ signal: init.signal, finish }),
        ),
    ),
  );
  render(
    editor({
      catalog: {
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.attribute-definition.list": {},
        },
      },
    }),
  );
  fillIdentity();
  await waitFor(() => expect(reads).toHaveLength(1));
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Dimension"), {
    target: { value: "Other" },
  });
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads[0].signal.aborted).toBe(true);
  const page = { rows: [], metadataRevision: 7, nextAfterAttributeId: null };
  await act(async () => reads[0].finish(response(page)));
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  await act(async () => reads[1].finish(response(page)));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeEnabled(),
  );
  expect(screen.getByLabelText("Dimension")).toHaveValue("Other");
});
