import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NativeSelectionEditor } from "./NativeSelectionEditor";
import { MemberLists } from "./MemberLists";
import { resetUnsavedWorkForTests } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";

const app = {
  workspaceId: "ux",
  applicationId: "one",
  name: "One",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Editor",
    workspaceAdministrator: false,
    issuer: "fixture",
    subjectId: "owner",
  },
  functions: { "metadata.member_list.save": {}, "metadata.member.select": {} },
  enabledCapabilities: [],
  revisions: { metadata: 7, policy: 3, security: 1, data: 2, commit: 8 },
};
const definition = {
  format: "openepm-member-list-v1",
  listId: "operating",
  name: "Operating members",
  dimensionId: "Product",
  parameters: [],
  expression: { kind: "explicit", memberIds: ["P2"] },
};
const reply = (result: unknown) =>
  new Response(JSON.stringify({ result }), {
    headers: { "Content-Type": "application/json" },
  });
afterEach(() => {
  vi.unstubAllGlobals();
  resetUnsavedWorkForTests();
});

function nativeFixture() {
  const calls: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      calls.push(body);
      expect(body.workspaceId).toBe("ux");
      expect(body.applicationId).toBe("one");
      expect(body.program.function).toBe("metadata.member.select");
      const args = body.program.arguments,
        expression = args.expression;
      const ids =
        expression.kind === "explicit"
          ? expression.memberIds
          : expression.operation === "top"
            ? []
            : ["P1", "P2"];
      return reply({
        dimensionId: "Product",
        metadataRevision: 7,
        selectionContextToken: "a".repeat(64),
        resultKind: expression.operation === "top" ? "scope" : "unique_member",
        hasMore: false,
        nextCursor: null,
        rows: ids.map((id: string) => ({
          memberId: id,
          name: id === "P1" ? "Production one" : "Production two",
          status: "Active",
          shortDescription: "",
        })),
        scope: {
          kind: "scope",
          scope: "dimension",
          dimensionId: "Product",
          hierarchyId: null,
          name: "Product",
          shortDescription: "",
          semanticDescription: "",
          businessCoordinate: false,
          supportedOperations: ["top", "all", "leaves"],
        },
      });
    }),
  );
  return calls;
}

it("authors an ordered member list through the native available/chosen picker", async () => {
  nativeFixture();
  const save = vi.fn(async () => undefined);
  render(
    <NativeSelectionEditor
      app={app}
      catalog={catalog}
      initial={definition}
      current
      busy={false}
      onSave={save}
      onDirtyChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose members" }));
  const picker = screen.getByRole("dialog", {
    name: "Choose selection members",
  });
  fireEvent.click(
    await within(picker).findByRole("button", { name: "All active members" }),
  );
  const first = await within(picker).findByRole("checkbox", {
    name: /^Check Production one/,
  });
  await waitFor(() => expect(first).toBeEnabled());
  fireEvent.click(first);
  fireEvent.click(
    within(picker).getByRole("button", { name: "Add checked members" }),
  );
  fireEvent.click(
    within(picker).getByRole("button", { name: "Move Production one up" }),
  );
  fireEvent.click(
    within(picker).getByRole("button", { name: "Apply selection" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save member list" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledExactlyOnceWith({
      ...definition,
      expression: { kind: "explicit", memberIds: ["P1", "P2"] },
    }),
  );
});

it("closes an open selector on changed scope without rewriting the retained member IDs", async () => {
  nativeFixture();
  const save = vi.fn(async () => undefined),
    dirty = vi.fn();
  const view = render(
    <NativeSelectionEditor
      app={app}
      catalog={catalog}
      initial={definition}
      current
      busy={false}
      onSave={save}
      onDirtyChange={dirty}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose members" }));
  await screen.findByRole("dialog");
  view.rerender(
    <NativeSelectionEditor
      app={app}
      catalog={{ ...catalog, revisions: { ...catalog.revisions, metadata: 8 } }}
      initial={definition}
      current={false}
      busy={false}
      onSave={save}
      onDirtyChange={dirty}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByLabelText("Member IDs, one per line")).toHaveValue("P2");
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  expect(save).not.toHaveBeenCalled();
});

it("distinguishes no matching lists from an empty catalogue and does not offer an inert read action", async () => {
  const fetch = vi.fn(async (_url, init) => {
    expect(JSON.parse(String(init.body)).program.function).toBe(
      "metadata.member_list.list",
    );
    return reply({
      memberLists: [
        {
          listId: "operating",
          name: "Operating members",
          dimensionId: "Product",
          status: "Active",
          stateToken: "b".repeat(64),
          canonicalDigest: "c".repeat(64),
          definition,
        },
      ],
      collectionToken: "a".repeat(64),
      nextAfterListId: null,
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <MemberLists
      app={app}
      catalog={{ ...catalog, functions: { "metadata.member_list.list": {} } }}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Operating members" }),
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Find member list"), {
    target: { value: "no-match" },
  });
  expect(screen.getByText("No member lists match “no-match”.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(
    screen.getByRole("button", { name: "Operating members" }),
  ).toBeDisabled();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "opens only the exact owning member-list source (changed binding: %s)",
  async (changedBinding) => {
    const binding = {
      programId: "list-source",
      programSourceToken: "c".repeat(64),
      sourceDigest: "d".repeat(64),
      buildId: null,
      active: true,
    };
    const item = {
      ...definition,
      currentMetadataRevision: 7,
      policyRevision: 3,
      stateToken: "b".repeat(64),
      status: "Active",
      definition,
      source: binding,
      sourceCurrent: true,
      active: true,
      valid: true,
      executable: true,
      canonicalDigest: "e".repeat(64),
    };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        const body = JSON.parse(String(init.body));
        expect([body.workspaceId, body.applicationId]).toEqual(["ux", "one"]);
        calls.push(body.program.function);
        switch (body.program.function) {
          case "metadata.member_list.list":
            return reply({
              memberLists: [item],
              collectionToken: "a".repeat(64),
              nextAfterListId: null,
            });
          case "metadata.member_list.read":
            expect(body.program.arguments.listId).toBe("operating");
            return reply(item);
          case "python.program.read":
            expect(String(url)).toBe("/api/python-program");
            expect(body.program.arguments).toEqual({
              programId: "list-source",
            });
            return reply({
              defined: true,
              valid: true,
              active: true,
              executable: true,
              sourceCurrent: true,
              reason: null,
              programId: "list-source",
              stateToken: "b".repeat(64),
              sourceToken: (changedBinding ? "f" : "c").repeat(64),
              sourceDigest: binding.sourceDigest,
              status: "Active",
              sourceText:
                "def build(context, parameters):\n    return members\n",
              entryPoint: "build",
              environmentId: "approved",
              environmentStateToken: "a".repeat(64),
              parameterSchema: { type: "object" },
            });
          default:
            throw new Error(
              `Unexpected source handoff ${body.program.function}`,
            );
        }
      }),
    );
    render(
      <MemberLists
        app={app}
        catalog={{
          ...catalog,
          functions: {
            "metadata.member_list.list": {},
            "metadata.member_list.read": {},
            "python.program.read": {},
          },
        }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Operating members" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open source list-source" }),
    );
    const source = await screen.findByRole("region", {
      name: "MemberList Python source",
    });
    if (changedBinding) {
      expect(await within(source).findByRole("alert")).toHaveTextContent(
        "The saved source no longer matches this definition",
      );
      expect(
        within(source).queryByRole("region", {
          name: "MemberList Python source editor",
        }),
      ).toBeNull();
    } else {
      expect(
        await within(source).findByRole("region", {
          name: "MemberList Python source editor",
        }),
      ).toHaveTextContent("return members");
    }
    expect(
      screen.queryByRole("button", { name: "Save and validate source" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Save member list" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close source" }));
    expect(
      screen.queryByRole("region", { name: "MemberList Python source" }),
    ).toBeNull();
    expect(calls).toEqual([
      "metadata.member_list.list",
      "metadata.member_list.read",
      "python.program.read",
    ]);
  },
);
