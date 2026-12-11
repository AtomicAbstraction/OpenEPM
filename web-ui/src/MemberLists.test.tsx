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
  MemberLists,
  collectMemberLists,
  memberListArguments,
  memberListMutationBody,
  parseMemberListJson,
} from "./MemberLists";
import { operationAdmissionResponse } from "./test-setup";
import { canonicalProgramDigest } from "./canonical-program-digest";
import { ViewMemoryProvider } from "./view-memory";
import type { ApplicationCatalog } from "./types";
import { checkedMemberListDetail } from "./member-list-data";
import { useState } from "react";
import {
  discardUnsavedWork,
  resetUnsavedWorkForTests,
  setUnsavedWork,
  unsavedWorkSnapshot,
} from "./unsaved-work";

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
  functions: {
    "metadata.member_list.save": {},
    "metadata.member_list.list": {},
    "metadata.member_list.activate": {},
    "metadata.member_list.deactivate": {},
    "metadata.member_list.delete": {},
    "metadata.member_list.evaluate": {},
  },
  revisions: { metadata: 7, data: 1, policy: 3, security: 1, commit: 4 },
};

afterEach(() => {
  resetUnsavedWorkForTests();
  vi.unstubAllGlobals();
});

const returnCatalog = {
  ...catalog,
  functions: {
    "metadata.member_list.list": {},
    "metadata.member_list.read": {},
    "metadata.member_list.evaluate": {},
  },
};
const returnItem = {
  listId: "products-70",
  stateToken: "a".repeat(64),
  canonicalDigest: "b".repeat(64),
  dimensionId: "Product",
  name: "Products 70",
  status: "Active",
  active: true,
  valid: true,
  executable: true,
  sourceCurrent: true,
  currentMetadataRevision: 7,
  policyRevision: 3,
  definition: {
    format: "openepm-member-list-v1",
    listId: "products-70",
    name: "Products 70",
    dimensionId: "Product",
    parameters: [{ name: "region", type: "String", required: true }],
    expression: { kind: "explicit", memberIds: ["P1"] },
  },
};
function memberListReturn(
  shown: boolean,
  current: ApplicationCatalog = returnCatalog,
) {
  return (
    <ViewMemoryProvider identity="alice">
      <button>Another workspace action</button>
      {shown && <MemberLists app={app} catalog={current} />}
    </ViewMemoryProvider>
  );
}
function returnInventory(item = returnItem) {
  return Response.json({
    result: {
      memberLists: Array.from({ length: 80 }, (_, i) =>
        i === 70
          ? item
          : { ...item, listId: `products-${i}`, name: `Products ${i}` },
      ),
      nextAfterListId: null,
      collectionToken: "c".repeat(64),
    },
  });
}

it("opens the current member-list location directly and rereads only when its context changes", async () => {
  const requests: string[] = [];
  let metadata = 7;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      requests.push(fn);
      if (fn === "metadata.member_list.list") return returnInventory();
      if (fn === "metadata.member_list.read")
        return Response.json({
          result: { ...returnItem, currentMetadataRevision: metadata },
        });
      throw new Error(`Unexpected ${fn}`);
    }),
  );
  const view = render(
    <MemberLists
      app={app}
      catalog={returnCatalog}
      currentMemberListId={returnItem.listId}
    />,
  );
  await screen.findByRole("heading", { name: returnItem.name });
  expect(
    requests.filter((fn) => fn === "metadata.member_list.read"),
  ).toHaveLength(1);
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...returnCatalog,
        revisions: { ...returnCatalog.revisions, data: 2, commit: 5 },
      }}
      currentMemberListId={returnItem.listId}
    />,
  );
  expect(
    requests.filter((fn) => fn === "metadata.member_list.read"),
  ).toHaveLength(1);
  metadata = 8;
  view.rerender(
    <MemberLists
      app={app}
      catalog={{
        ...returnCatalog,
        revisions: { ...returnCatalog.revisions, metadata },
      }}
      currentMemberListId={returnItem.listId}
    />,
  );
  await waitFor(() =>
    expect(
      requests.filter((fn) => fn === "metadata.member_list.read"),
    ).toHaveLength(2),
  );
  expect(await screen.findByLabelText("region")).toBeEnabled();
});

it("publishes a member-list location after exact row validation and follows collection/detail history", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      requests.push(fn);
      if (fn === "metadata.member_list.list") return returnInventory();
      if (fn === "metadata.member_list.read")
        return Response.json({ result: returnItem });
      throw new Error(`Unexpected ${fn}`);
    }),
  );
  function Location() {
    const [id, setId] = useState<string>();
    return (
      <ViewMemoryProvider identity="alice">
        <output aria-label="Location">{id || "collection"}</output>
        <button onClick={() => setId(undefined)}>Browser back</button>
        <button onClick={() => setId(returnItem.listId)}>
          Browser forward
        </button>
        <MemberLists
          app={app}
          catalog={returnCatalog}
          currentMemberListId={id}
          onMemberListLocationChange={setId}
        />
      </ViewMemoryProvider>
    );
  }
  render(<Location />);
  const search = await screen.findByRole("searchbox", {
    name: "Find member list",
  });
  fireEvent.change(search, { target: { value: returnItem.name } });
  fireEvent.click(await screen.findByRole("button", { name: returnItem.name }));
  await screen.findByRole("heading", { name: returnItem.name });
  expect(screen.getByLabelText("Location")).toHaveTextContent(
    returnItem.listId,
  );
  expect(
    requests.filter((fn) => fn === "metadata.member_list.read"),
  ).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("article", { name: "Member list detail" }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.getByRole("searchbox", { name: "Find member list" }),
  ).toHaveValue(returnItem.name);
  fireEvent.click(screen.getByRole("button", { name: "Browser forward" }));
  await screen.findByRole("heading", { name: returnItem.name });
  expect(
    requests.filter((fn) => fn === "metadata.member_list.read"),
  ).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Close member list" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Location")).toHaveTextContent("collection"),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: returnItem.name })).toHaveFocus(),
  );
});

it.each(["MEMBER_LIST_NOT_FOUND", "FORBIDDEN"])(
  "does not substitute a remembered list for an unavailable location: %s",
  async (code) => {
    const reads: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { function: fn, arguments: args } = JSON.parse(init.body).program;
        if (fn === "metadata.member_list.list") return returnInventory();
        expect(fn).toBe("metadata.member_list.read");
        reads.push(args.listId);
        return args.listId === "unavailable"
          ? Response.json({ code }, { status: 400 })
          : Response.json({ result: returnItem });
      }),
    );
    const content = (id?: string) => (
      <ViewMemoryProvider identity="alice">
        <MemberLists
          app={app}
          catalog={returnCatalog}
          currentMemberListId={id}
        />
      </ViewMemoryProvider>
    );
    const view = render(content(returnItem.listId));
    await screen.findByRole("heading", { name: returnItem.name });
    view.rerender(content("unavailable"));
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("article", { name: "Member list detail" }),
    ).not.toBeInTheDocument();
    expect(reads).toEqual([returnItem.listId, "unavailable"]);
    view.rerender(content());
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    expect(
      await screen.findByRole("searchbox", { name: "Find member list" }),
    ).toBeVisible();
    expect(reads).toEqual([returnItem.listId, "unavailable"]);
  },
);

it("cancels a superseded member-list location and ignores its late response", async () => {
  let finish: (value: Response) => void = () => undefined;
  let previousSignal: AbortSignal | undefined;
  const current = {
    ...returnItem,
    listId: "current",
    name: "Current list",
    definition: {
      ...returnItem.definition,
      listId: "current",
      name: "Current list",
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const { function: fn, arguments: args } = JSON.parse(init.body).program;
      if (fn === "metadata.member_list.list") return returnInventory();
      expect(fn).toBe("metadata.member_list.read");
      if (args.listId === returnItem.listId) {
        previousSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json({ result: current });
    }),
  );
  const view = render(
    <MemberLists
      app={app}
      catalog={returnCatalog}
      currentMemberListId={returnItem.listId}
    />,
  );
  await waitFor(() => expect(previousSignal).toBeDefined());
  view.rerender(
    <MemberLists
      app={app}
      catalog={returnCatalog}
      currentMemberListId="current"
    />,
  );
  await screen.findByRole("heading", { name: "Current list" });
  expect(previousSignal?.aborted).toBe(true);
  await act(async () => finish(Response.json({ result: returnItem })));
  expect(screen.getByRole("heading", { name: "Current list" })).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: returnItem.name }),
  ).not.toBeInTheDocument();
});

it("withdraws a current member-list location when detail-read capability is removed", async () => {
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      reads.push(fn);
      return fn === "metadata.member_list.list"
        ? returnInventory()
        : Response.json({ result: returnItem });
    }),
  );
  const view = render(
    <MemberLists
      app={app}
      catalog={returnCatalog}
      currentMemberListId={returnItem.listId}
    />,
  );
  await screen.findByRole("heading", { name: returnItem.name });
  const denied = {
    ...returnCatalog,
    functions: {
      "metadata.member_list.list": {},
      "metadata.member_list.evaluate": {},
    },
  };
  view.rerender(
    <MemberLists
      app={app}
      catalog={denied}
      currentMemberListId={returnItem.listId}
    />,
  );
  await screen.findByText(
    "This member list is not available with your current access.",
  );
  expect(
    screen.queryByRole("article", { name: "Member list detail" }),
  ).not.toBeInTheDocument();
  expect(reads.filter((fn) => fn === "metadata.member_list.read")).toHaveLength(
    1,
  );
});

it("reads a saved definition without authoring controls or metadata reads and retains consumer input", async () => {
  const requests: string[] = [];
  const definition = {
    ...returnItem.definition,
    parameters: [
      { name: "region", type: "String", required: true },
      { name: "Target", type: "Member", required: false },
      { name: "Rate", type: "Decimal", required: false },
      { name: "IncludeInactive", type: "Boolean", required: false },
      { name: "AsOf", type: "Date", required: false },
    ],
  };
  const item = { ...returnItem, definition };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      requests.push(fn);
      if (fn === "metadata.member_list.list") return returnInventory(item);
      if (fn === "metadata.member_list.read")
        return Response.json({ result: item });
      throw new Error(`Unexpected ${fn}`);
    }),
  );
  render(
    memberListReturn(true, {
      ...returnCatalog,
      functions: {
        ...returnCatalog.functions,
        "metadata.dimension.list": {},
        "metadata.hierarchy.list": {},
        "metadata.attribute-definition.list": {},
      },
    }),
  );
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  const input = await screen.findByLabelText("region");
  fireEvent.change(input, { target: { value: "Europe" } });
  fireEvent.click(screen.getByRole("button", { name: "View definition" }));
  expect(
    screen.queryByRole("region", { name: "Member-list editor" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Save member list" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("region", { name: "Saved selection criteria" }),
  ).toBeVisible();
  const table = screen.getByRole("table", { name: "Saved input declarations" });
  expect(within(table).getAllByRole("row")).toHaveLength(6);
  expect(table).toHaveTextContent("TargetMemberNo");
  expect(table).toHaveTextContent("AsOfDateNo");
  const source = screen
    .getByText("Complete definition as JSON")
    .closest("details")!;
  expect(source.querySelector("pre")).toBeNull();
  source.open = true;
  fireEvent(source, new Event("toggle"));
  expect(JSON.parse(source.querySelector("pre")!.textContent!)).toEqual(
    definition,
  );
  fireEvent.click(screen.getByRole("button", { name: "Return to saved list" }));
  expect(screen.getByLabelText("region")).toBe(input);
  expect(input).toHaveValue("Europe");
  expect(requests).toEqual([
    "metadata.member_list.list",
    "metadata.member_list.read",
  ]);
});

it("keeps readable inspection during a current read and withdraws it when that read denies access", async () => {
  let revision = 7;
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      if (fn === "metadata.member_list.list") return returnInventory();
      expect(fn).toBe("metadata.member_list.read");
      if (revision === 8)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return Response.json({ result: returnItem });
    }),
  );
  const rendered = render(memberListReturn(true));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "View definition" }),
  );
  const definition = screen.getByRole("region", {
    name: "Member-list definition",
  });
  revision = 8;
  rendered.rerender(
    memberListReturn(true, {
      ...returnCatalog,
      revisions: { ...returnCatalog.revisions, metadata: revision },
    }),
  );
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole("region", { name: "Member-list definition" })).toBe(
    definition,
  );
  expect(
    screen.getByRole("region", { name: "Saved selection criteria" }),
  ).toBeVisible();
  expect(screen.getByText("Checking the saved definition…")).toBeVisible();
  await act(async () =>
    finish(
      Response.json(
        { code: "ACCESS_DENIED", message: "Member-list access was removed." },
        { status: 403 },
      ),
    ),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Member-list definition" }),
    ).not.toBeInTheDocument(),
  );
  expect(
    screen.queryByRole("region", { name: "Saved selection criteria" }),
  ).not.toBeInTheDocument();
});

it("retains actual definition edits when save authority is withdrawn", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const fn = JSON.parse(init.body).program.function;
      if (fn === "metadata.member_list.list") return returnInventory();
      if (fn === "metadata.member_list.read")
        return Response.json({ result: returnItem });
      throw new Error(`Unexpected ${fn}`);
    }),
  );
  const author = {
    ...returnCatalog,
    functions: { ...returnCatalog.functions, "metadata.member_list.save": {} },
  };
  const rendered = render(memberListReturn(true, author));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit definition" }),
  );
  const name = screen.getByRole("textbox", { name: "Member list name" });
  fireEvent.change(name, { target: { value: "Unsubmitted definition" } });
  rendered.rerender(memberListReturn(true));
  expect(screen.getByRole("textbox", { name: "Member list name" })).toBe(name);
  expect(name).toHaveValue("Unsubmitted definition");
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeDisabled();
  expect(
    screen.queryByRole("table", { name: "Saved input declarations" }),
  ).not.toBeInTheDocument();
  expect(
    unsavedWorkSnapshot().some(
      (item) => item.id === "native-selection-definition",
    ),
  ).toBe(true);
});

it("deactivates the selected member list directly and preserves the server refusal", async () => {
  const changes: any[] = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => false),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path, init) => {
      if (String(path) === "/api/operation-admission")
        return operationAdmissionResponse("f");
      const body = JSON.parse(init.body);
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      if (body.program.function === "metadata.member_list.read")
        return Response.json({ result: returnItem });
      if (body.program.function === "metadata.member_list.deactivate") {
        changes.push(body);
        return Response.json(
          {
            code: "MEMBER_LIST_AUTHORIZATION_STALE",
            message: "The current member-list permissions changed.",
          },
          { status: 409 },
        );
      }
      throw new Error(`Unexpected ${body.program.function}`);
    }),
  );
  render(
    <MemberLists
      app={app}
      catalog={{
        ...returnCatalog,
        functions: {
          ...returnCatalog.functions,
          "metadata.member_list.deactivate": {},
        },
      }}
    />,
  );
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Products 70" }));
  fireEvent.click(await screen.findByText("Manage member list"));
  fireEvent.click(
    await screen.findByRole("button", { name: "Deactivate member list" }),
  );
  await screen.findByText("The current member-list permissions changed.");
  expect(changes).toHaveLength(1);
  expect(changes[0]).toMatchObject({
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    confirmed: true,
    program: {
      function: "metadata.member_list.deactivate",
      arguments: {
        listId: returnItem.listId,
        expectedStateToken: returnItem.stateToken,
        expectedMetadataRevision: 7,
        expectedPolicyRevision: 3,
      },
    },
  });
  expect(window.confirm).not.toHaveBeenCalled();
  expect(
    screen.queryByText(`Member list ${returnItem.listId} deactivated.`),
  ).not.toBeInTheDocument();
});

it("distinguishes identical list names before opening the exact selected definition", async () => {
  const items = ["region-input", "region-review"].map((listId) => ({
    ...returnItem,
    listId,
    name: "Regional accounts",
    definition: { ...returnItem.definition, listId, name: "Regional accounts" },
  }));
  const requests: { function: string; arguments: Record<string, unknown> }[] =
    [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const program = JSON.parse(init.body).program;
      requests.push(program);
      if (program.function === "metadata.member_list.list")
        return Response.json({
          result: {
            memberLists: items,
            nextAfterListId: null,
            collectionToken: "c".repeat(64),
          },
        });
      expect(program.function).toBe("metadata.member_list.read");
      return Response.json({
        result: items.find((item) => item.listId === program.arguments.listId),
      });
    }),
  );
  render(<MemberLists app={app} catalog={returnCatalog} />);
  const choices = await screen.findAllByRole("button", {
    name: "Regional accounts",
  });
  expect(choices[0]).toHaveAccessibleDescription("region-input");
  expect(choices[1]).toHaveAccessibleDescription("region-review");
  fireEvent.click(choices[1]);
  await screen.findByRole("heading", { name: "Regional accounts" });
  expect(
    requests.filter(
      (request) => request.function === "metadata.member_list.read",
    ),
  ).toEqual([
    expect.objectContaining({
      arguments: expect.objectContaining({ listId: "region-review" }),
    }),
  ]);
  expect(
    screen.getAllByRole("button", { name: "Regional accounts" })[1],
  ).toHaveAccessibleDescription("region-review · Product · Active");
  fireEvent.click(screen.getByRole("button", { name: "Close member list" }));
  expect(
    screen.getAllByRole("button", { name: "Regional accounts" })[1],
  ).toHaveFocus();
});

it("restores a current selection before its catalogue, keeps the page and allows evaluation without replaying prior inputs", async () => {
  let item = returnItem;
  let returning = false;
  let finishList!: (response: Response) => void;
  let listSignal: AbortSignal | undefined;
  const requests: { function: string; arguments: Record<string, unknown> }[] =
    [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const { program } = JSON.parse(init.body);
      requests.push(program);
      if (program.function === "metadata.member_list.list") {
        if (returning) {
          listSignal = init.signal;
          return new Promise<Response>((done) => {
            finishList = done;
          });
        }
        return returnInventory(item);
      }
      if (program.function === "metadata.member_list.read")
        return Response.json({ result: item });
      expect(program.function).toBe("metadata.member_list.evaluate");
      return Response.json({
        result: {
          listId: item.listId,
          stateToken: item.stateToken,
          canonicalDigest: item.canonicalDigest,
          dimensionId: item.dimensionId,
          memberIds: [returning ? "P2" : "P1"],
          memberCount: 1,
          metadataRevision: 7,
          status: "Published",
        },
      });
    }),
  );
  const workspace = render(memberListReturn(true));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Next member lists" }));
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  await screen.findByRole("heading", { name: "Products 70" });
  fireEvent.change(screen.getByLabelText("region"), {
    target: { value: "Europe" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
  );
  await screen.findByText("1 selected member");
  workspace.rerender(memberListReturn(false));
  item = {
    ...returnItem,
    name: "Current products 70",
    stateToken: "d".repeat(64),
    canonicalDigest: "e".repeat(64),
  };
  returning = true;
  requests.length = 0;
  workspace.rerender(memberListReturn(true));
  await screen.findByRole("heading", { name: "Current products 70" });
  await waitFor(() => expect(finishList).toBeDefined());
  expect(requests.map((r) => r.function)).toEqual([
    "metadata.member_list.read",
    "metadata.member_list.list",
  ]);
  expect(screen.getByLabelText("region")).toHaveValue("");
  expect(screen.queryByText("1 selected member")).not.toBeInTheDocument();
  const evaluate = screen.getByRole("button", {
    name: /^(Show|Refresh|Loading) members/,
  });
  expect(evaluate).toBeEnabled();
  fireEvent.change(screen.getByLabelText("region"), {
    target: { value: "Asia" },
  });
  fireEvent.click(evaluate);
  await screen.findByText("1 selected member");
  expect(listSignal?.aborted).toBe(false);
  expect(requests.at(-1)?.arguments).toEqual({
    listId: item.listId,
    parameters: { region: "Asia" },
    expectedMetadataRevision: 7,
  });
  fireEvent.click(screen.getByRole("button", { name: "Close member list" }));
  const other = screen.getByRole("button", {
    name: "Another workspace action",
  });
  other.focus();
  await act(async () => finishList(returnInventory(item)));
  expect(
    screen.getByRole("searchbox", { name: "Find member list" }),
  ).toHaveValue("Products");
  expect(
    screen.getByRole("button", { name: "Current products 70" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Products 0" }),
  ).not.toBeInTheDocument();
  expect(other).toHaveFocus();
  workspace.rerender(memberListReturn(false));
  returning = false;
  requests.length = 0;
  workspace.rerender(memberListReturn(true));
  await screen.findByRole("button", { name: "Current products 70" });
  expect(requests.map((r) => r.function)).toEqual([
    "metadata.member_list.list",
  ]);
});

it("keeps exact row pins and context checks while allowing an explicitly current-ID read", () => {
  const changed = {
    ...returnItem,
    stateToken: "d".repeat(64),
    canonicalDigest: "e".repeat(64),
  };
  expect(
    checkedMemberListDetail(changed, returnItem.listId, catalog.revisions),
  ).toBe(changed);
  expect(() =>
    checkedMemberListDetail(changed, returnItem, catalog.revisions),
  ).toThrow("changed while it was opening");
  expect(() =>
    checkedMemberListDetail(
      { ...changed, listId: "substitute" },
      returnItem.listId,
      catalog.revisions,
    ),
  ).toThrow("changed while it was opening");
  expect(() =>
    checkedMemberListDetail(
      { ...changed, stateToken: "invalid" },
      returnItem.listId,
      catalog.revisions,
    ),
  ).toThrow("response is invalid");
  expect(() =>
    checkedMemberListDetail(
      { ...changed, currentMetadataRevision: 8 },
      returnItem.listId,
      catalog.revisions,
    ),
  ).toThrow("application changed");
});

it.each(["missing", "malformed"] as const)(
  "handles a %s remembered selection without reinstating its old record",
  async (outcome) => {
    let returning = false;
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_path, init) => {
        const fn = JSON.parse(init.body).program.function;
        requests.push(fn);
        if (fn.endsWith(".list"))
          return returning
            ? Response.json({
                result: {
                  memberLists: [],
                  nextAfterListId: null,
                  collectionToken: "c".repeat(64),
                },
              })
            : returnInventory();
        if (!returning) return Response.json({ result: returnItem });
        return outcome === "missing"
          ? Response.json({ code: "MEMBER_LIST_NOT_FOUND" }, { status: 400 })
          : Response.json({ result: { ...returnItem, stateToken: "invalid" } });
      }),
    );
    const workspace = render(memberListReturn(true));
    await screen.findByRole("button", { name: "Products 0" });
    fireEvent.click(screen.getByRole("button", { name: "Next member lists" }));
    fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
    await screen.findByRole("heading", { name: "Products 70" });
    workspace.rerender(memberListReturn(false));
    returning = true;
    requests.length = 0;
    workspace.rerender(memberListReturn(true));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      outcome === "missing"
        ? "This member list is no longer available"
        : "response is invalid",
    );
    expect(
      screen.queryByRole("heading", { name: "Products 70" }),
    ).not.toBeInTheDocument();
    if (outcome === "malformed")
      expect(requests).toEqual(["metadata.member_list.read"]);
    else {
      await waitFor(() =>
        expect(requests).toEqual([
          "metadata.member_list.read",
          "metadata.member_list.list",
        ]),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("searchbox", { name: "Find member list" }),
        ).toBeEnabled(),
      );
      workspace.rerender(memberListReturn(false));
      requests.length = 0;
      workspace.rerender(memberListReturn(true));
      await waitFor(() =>
        expect(
          screen.getByRole("searchbox", { name: "Find member list" }),
        ).toBeEnabled(),
      );
      expect(requests).toEqual(["metadata.member_list.list"]);
    }
  },
);

it("isolates member-list hints after changed read authority and cancels the former background catalogue", async () => {
  let delayList = false;
  let finish!: (response: Response) => void;
  let oldSignal: AbortSignal | undefined;
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const fn = JSON.parse(init.body).program.function;
      requests.push(fn);
      if (fn.endsWith(".read")) return Response.json({ result: returnItem });
      if (delayList) {
        oldSignal = init.signal;
        return new Promise<Response>((done) => {
          finish = done;
        });
      }
      return returnInventory();
    }),
  );
  const workspace = render(memberListReturn(true));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  await screen.findByRole("heading", { name: "Products 70" });
  workspace.rerender(memberListReturn(false));
  delayList = true;
  workspace.rerender(memberListReturn(true));
  await screen.findByRole("heading", { name: "Products 70" });
  await waitFor(() => expect(finish).toBeDefined());
  delayList = false;
  requests.length = 0;
  workspace.rerender(
    memberListReturn(true, {
      ...returnCatalog,
      revisions: { ...returnCatalog.revisions, security: 2 },
    }),
  );
  await screen.findByRole("button", { name: "Products 0" });
  expect(
    screen.getByRole("searchbox", { name: "Find member list" }),
  ).toHaveValue("");
  expect(
    screen.queryByRole("heading", { name: "Products 70" }),
  ).not.toBeInTheDocument();
  expect(requests).toEqual(["metadata.member_list.list"]);
  expect(oldSignal?.aborted).toBe(true);
  await act(async () =>
    finish(returnInventory({ ...returnItem, name: "Former private list" })),
  );
  expect(screen.queryByText("Former private list")).not.toBeInTheDocument();
});

it("repopulates a changed catalogue automatically, fences late reads and withdraws revoked access", async () => {
  const calls: any[] = [];
  let finishOld!: (value: Response) => void;
  let oldSignal: AbortSignal | undefined;
  const result = (name: string) =>
    Response.json({
      result: {
        memberLists: [
          {
            listId: "products",
            name,
            dimensionId: "Product",
            stateToken: "a".repeat(64),
            canonicalDigest: "b".repeat(64),
            status: "Active",
            definition: {},
          },
        ],
        nextAfterListId: null,
        collectionToken: "c".repeat(64),
      },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      expect(body.program.function).toBe("metadata.member_list.list");
      if (calls.length === 1) {
        oldSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finishOld = resolve;
        });
      }
      return result(
        body.applicationId === "other"
          ? "Other application products"
          : "Current products",
      );
    }),
  );
  const view = render(<MemberLists app={app} catalog={catalog} />);
  await waitFor(() => expect(calls).toHaveLength(1));
  const changed = {
    ...catalog,
    revisions: { ...catalog.revisions, metadata: 8 },
  };
  view.rerender(<MemberLists app={app} catalog={changed} />);
  await screen.findByRole("button", { name: "Current products" });
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => finishOld(result("Old products")));
  expect(screen.queryByText("Old products")).not.toBeInTheDocument();
  view.rerender(<MemberLists app={app} catalog={structuredClone(changed)} />);
  expect(calls).toHaveLength(2);
  view.rerender(
    <MemberLists app={app} catalog={{ ...changed, functions: {} }} />,
  );
  expect(screen.queryByText("Current products")).not.toBeInTheDocument();
  expect(calls).toHaveLength(2);
  view.rerender(<MemberLists app={app} catalog={changed} />);
  await screen.findByRole("button", { name: "Current products" });
  expect(calls).toHaveLength(3);
  view.rerender(
    <MemberLists app={{ ...app, applicationId: "other" }} catalog={changed} />,
  );
  await screen.findByRole("button", {
    name: "Other application products",
  });
  expect(screen.queryByText("Current products")).not.toBeInTheDocument();
  expect(calls.map((body) => body.applicationId)).toEqual([
    "cube",
    "cube",
    "cube",
    "other",
  ]);
});

it("reads every member list beyond the former catalogue cap", async () => {
  expect(memberListArguments("list-a", "b".repeat(64))).toEqual({
    limit: 100,
    afterListId: "list-a",
    expectedCollectionToken: "b".repeat(64),
  });
  let page = 0;
  const result = await collectMemberLists(async (arguments_) => {
    const current = page++;
    if (current) {
      expect(arguments_.expectedCollectionToken).toBe("b".repeat(64));
    }
    return {
      memberLists: Array.from({ length: 100 }, (_unused, row) => ({
        listId: `list-${current}-${row}`,
        stateToken: "a".repeat(64),
        dimensionId: "Product",
        name: "List",
        definition: {},
        canonicalDigest: "a".repeat(64),
        status: "Saved" as const,
      })),
      nextAfterListId: current === 10 ? null : `cursor-${current + 1}`,
      collectionToken: "b".repeat(64),
    };
  });
  expect(result.rows).toHaveLength(1100);
});

it("rejects malformed, repeated, duplicate, and drifting member-list pages", async () => {
  await expect(
    collectMemberLists(async () => ({
      memberLists: [],
      nextAfterListId: "" as never,
      collectionToken: "b".repeat(64),
    })),
  ).rejects.toThrow("cursor is invalid");
  let page = 0;
  await expect(
    collectMemberLists(async () => ({
      memberLists: [],
      nextAfterListId: page++ < 1 ? "same" : "same",
      collectionToken: "b".repeat(64),
    })),
  ).rejects.toThrow("cursor repeated");
  let duplicatePage = 0;
  await expect(
    collectMemberLists(async () => ({
      memberLists: [
        {
          listId: "same",
          stateToken: "a".repeat(64),
          dimensionId: "Product",
          name: "List",
          definition: {},
          canonicalDigest: "a".repeat(64),
          status: "Saved",
        },
      ],
      nextAfterListId: duplicatePage++ < 1 ? "more" : null,
      collectionToken: "b".repeat(64),
    })),
  ).rejects.toThrow("repeated a row");
  let revisionPage = 0;
  await expect(
    collectMemberLists(async () => ({
      memberLists: [],
      nextAfterListId: revisionPage++ < 1 ? "more" : null,
      collectionToken: (revisionPage === 1 ? "b" : "c").repeat(64),
    })),
  ).rejects.toThrow("changed while reading");
});

it("constructs only the existing confirmed metadata-action envelope", () => {
  expect(
    memberListMutationBody(
      app,
      "metadata.member_list.activate",
      { listId: "active", expectedStateToken: "a".repeat(64) },
      "member-list-123",
    ),
  ).toEqual({
    workspaceId: "ws",
    applicationId: "cube",
    program: {
      languageVersion: 2,
      function: "metadata.member_list.activate",
      arguments: { listId: "active", expectedStateToken: "a".repeat(64) },
    },
    idempotencyKey: "member-list-123",
    confirmed: true,
  });
});

it("rejects malformed JSON before any governed request", () => {
  expect(() => parseMemberListJson("[]", "Expression", "object")).toThrow(
    "Expression must be a JSON object.",
  );
  expect(() => parseMemberListJson("{}", "Parameters", "array")).toThrow(
    "Parameters must be a JSON array.",
  );
  expect(() =>
    parseMemberListJson(
      '{"unsafe":9007199254740993}',
      "Evaluation parameters",
      "object",
    ),
  ).toThrow("exact safe integers");
});

it("opens a legacy source-owned current selection read-only and evaluates its saved definition", async () => {
  const item = {
    currentMetadataRevision: 7,
    policyRevision: 3,
    listId: "selection",
    stateToken: "a".repeat(64),
    dimensionId: "Product",
    name: "Products",
    definition: {
      parameters: [
        { name: "region", type: "String", required: true },
        { name: "rate", type: "Decimal", required: true },
        { name: "enabled", type: "Boolean", required: false },
      ],
    },
    canonicalDigest: "a".repeat(64),
    status: "Active",
    active: true,
    valid: true,
    executable: true,
    sourceCurrent: true,
    source: {
      programId: "selection-source",
      sourceToken: "c".repeat(64),
      sourceDigest: "b".repeat(64),
      buildId: "build",
      active: true,
    },
  };
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("9");
      const body = JSON.parse(init.body);
      calls.push(body);
      const result = body.program.function.endsWith(".list")
        ? {
            memberLists: [item],
            nextAfterListId: null,
            collectionToken: "b".repeat(64),
          }
        : body.program.function.endsWith(".read")
          ? item
          : {
              currentMetadataRevision: 7,
              policyRevision: 3,
              listId: "selection",
              stateToken: "a".repeat(64),
              dimensionId: "Product",
              memberIds: Array.from(
                { length: 101 },
                (_, index) => `member-${index}`,
              ),
              memberCount: 101,
              metadataRevision: 7,
              canonicalDigest: "a".repeat(64),
            };
      return new Response(JSON.stringify({ result }));
    }),
  );
  render(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.member_list.read": {},
        },
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Products" }));
  await screen.findByText(/This selection is managed by its Python source/);
  expect(screen.queryByLabelText("Member-list editor")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Save member list" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Selection definition inspection"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByLabelText("Member-list definition"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Deactivate historical member list" }),
  ).not.toBeInTheDocument();
  fireEvent.click(
    screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
  );
  await screen.findByText("Parameters.region: provide a value.");
  fireEvent.change(screen.getByLabelText("region"), {
    target: { value: "Europe" },
  });
  fireEvent.change(screen.getByLabelText("rate"), {
    target: { value: "1.123456789012" },
  });
  fireEvent.change(screen.getByLabelText("enabled"), {
    target: { value: "false" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: /^(Show|Refresh|Loading) members/ }),
  );
  await screen.findByText("101 selected members");
  expect(screen.queryByText(/metadata revision/i)).not.toBeInTheDocument();
  expect(calls[2].program.arguments).toEqual({
    listId: "selection",
    parameters: { region: "Europe", rate: "1.123456789012", enabled: false },
    expectedMetadataRevision: 7,
  });
  expect(
    within(
      screen.getByRole("region", { name: "Selected members" }),
    ).getAllByRole("row"),
  ).toHaveLength(101);
  fireEvent.click(
    screen.getByRole("button", { name: "Next selected members" }),
  );
  expect(screen.getByText("member-100")).toBeInTheDocument();
});
it("guards opening native selection authoring through the existing transition handler", async () => {
  const transition = vi.fn();
  render(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "python.program.save": {},
          "python.environment.list": {},
        },
      }}
      onRequestTransition={transition}
    />,
  );
  const newList = screen.getByRole("button", { name: "New member list" });
  await waitFor(() => expect(newList).toBeEnabled());
  fireEvent.click(newList);
  expect(
    screen.queryByLabelText("Inline Python source"),
  ).not.toBeInTheDocument();
  await act(async () => transition.mock.calls[0][0]());
  expect(screen.getByLabelText("Member-list editor")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Save member list" }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Selection method")).toHaveValue("explicit");
  expect(
    screen.queryByRole("button", { name: /Save immutable member/ }),
  ).not.toBeInTheDocument();
});

it("clears saved definitions and evaluated members when a catalogue refresh loses access", async () => {
  const item = {
    listId: "prior-selection",
    dimensionId: "Product",
    name: "Prior selection",
    stateToken: "a".repeat(64),
    canonicalDigest: "b".repeat(64),
    definition: null,
    status: "Active",
    executable: true,
    currentMetadataRevision: 7,
    policyRevision: 3,
  };
  let allowed = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const { function: name } = JSON.parse(init.body).program;
      if (!allowed)
        return new Response(
          JSON.stringify({
            code: "MEMBER_LIST_SCOPE_UNAVAILABLE",
            message:
              "The saved selections catalogue is unavailable under your current dimensional access.",
          }),
          { status: 403 },
        );
      const result = name.endsWith(".list")
        ? {
            memberLists: [item],
            nextAfterListId: null,
            collectionToken: "c".repeat(64),
          }
        : name.endsWith(".read")
          ? item
          : {
              ...item,
              memberIds: ["formerly-readable-member"],
              memberCount: 1,
              metadataRevision: 7,
            };
      return new Response(JSON.stringify({ result }));
    }),
  );
  render(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.member_list.read": {},
        },
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Prior selection" }),
  );
  const previewMembers = await screen.findByRole("button", {
    name: /^(Show|Refresh|Loading) members/,
  });
  await waitFor(() => expect(previewMembers).toBeEnabled());
  fireEvent.click(previewMembers);
  await screen.findByText("formerly-readable-member");
  allowed = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh member lists" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "current dimensional access",
  );
  expect(screen.queryByText("Prior selection")).not.toBeInTheDocument();
  expect(
    screen.queryByText("formerly-readable-member"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("article", { name: "Member list detail" }),
  ).not.toBeInTheDocument();
});

it.each([
  "acknowledged",
  "lost after commit",
  "lost before commit",
  "refused",
  "authority changed",
])(
  "deletes an unbound current member list with its exact state token when %s",
  async (outcome) => {
    const item = {
      currentMetadataRevision: 7,
      policyRevision: 3,
      listId: "temporary-selection",
      stateToken: "a".repeat(64),
      dimensionId: "Product",
      name: "Temporary products",
      definition: {
        parameters: [],
        expression: { kind: "explicit", memberIds: ["P1"] },
      },
      canonicalDigest: "c".repeat(64),
      status: "Inactive" as const,
    };
    const calls: any[] = [];
    let deleted = false;
    let admissions = 0;
    let tries = 0;
    let checks = 0;
    let first: any;
    const staleMessage =
      "Member-list access changed during the request. Refresh the application and review the current list.";
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (String(url) === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse("f");
        }
        const body = JSON.parse(init.body);
        calls.push(body);
        if (body.program.function === "metadata.member_list.delete") {
          tries++;
          first ??= body;
          expect(body).toEqual(first);
          if (outcome === "refused")
            return Response.json(
              {
                code: "DEFINITION_REFERENCES_BLOCK_REMOVAL",
                message: "Current definitions still use this list.",
              },
              { status: 400 },
            );
          if (outcome === "authority changed")
            return Response.json(
              {
                code: "MEMBER_LIST_AUTHORIZATION_STALE",
                message: staleMessage,
              },
              { status: 409 },
            );
          if (outcome === "lost before commit" && tries === 1)
            throw new TypeError("Network interruption");
          deleted = true;
          if (outcome === "lost after commit" && tries === 1)
            throw new TypeError("Network interruption");
          return new Response(
            JSON.stringify({
              languageVersion: 2,
              function: body.program.function,
              result: {
                operationId: body.idempotencyKey,
                listId: item.listId,
                stateToken: null,
                status: "Deleted",
                metadataRevision: 7,
                policyRevision: 4,
              },
            }),
          );
        }
        if (body.program.function === "application.operation.receipt.read") {
          checks++;
          expect(body.program.arguments).toEqual({
            operationId: first.idempotencyKey,
          });
          if (!deleted)
            return Response.json(
              { code: "OPERATION_RECEIPT_NOT_FOUND" },
              { status: 404 },
            );
          return Response.json({
            result: {
              operationId: first.idempotencyKey,
              actorId: "alice",
              commandDigest:
                checks === 1
                  ? "a".repeat(64)
                  : await canonicalProgramDigest({
                      scope: [app.workspaceId, app.applicationId],
                      identity: ["issuer", "alice"],
                      program: first.program,
                    }),
              committedAt: "2026-11-21T06:00:00Z",
              committedRevision: 5,
              outcome: { status: "Deleted" },
            },
          });
        }
        if (body.program.function === "application.state.read")
          return Response.json({
            result: { metadataRevision: 7, policyRevision: 4 },
          });
        if (body.program.function === "metadata.member_list.read")
          return new Response(
            JSON.stringify({
              result: body.program.arguments.retirementConsumers
                ? {
                    ...item,
                    retirementConsumers: {
                      items: [],
                      nextAfter: null,
                      collectionToken: "b".repeat(64),
                    },
                  }
                : item,
            }),
          );
        return new Response(
          JSON.stringify({
            result: {
              memberLists: deleted ? [] : [item],
              nextAfterListId: null,
              collectionToken: (deleted ? "d" : "b").repeat(64),
            },
          }),
        );
      }),
    );
    const functions = {
      ...catalog.functions,
      "metadata.member_list.read": {},
      "application.operation.receipt.read": {},
    };
    let view: ReturnType<typeof render>;
    const onRefreshCatalog: (() => Promise<typeof catalog>) | undefined =
      outcome === "acknowledged"
        ? async () => {
            const refreshed = {
              ...catalog,
              functions,
              revisions: { ...catalog.revisions, policy: 4 },
            };
            view.rerender(
              <MemberLists
                app={app}
                catalog={refreshed}
                onRefreshCatalog={onRefreshCatalog}
              />,
            );
            // Let the context effect run while the confirmed change still owns the refresh.
            await new Promise((resolve) => setTimeout(resolve, 0));
            return refreshed;
          }
        : undefined;
    view = render(
      <MemberLists
        app={app}
        catalog={{ ...catalog, functions }}
        onRefreshCatalog={onRefreshCatalog}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Temporary products" }),
    );
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review member-list deletion",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete member list" }),
    );
    if (outcome === "refused" || outcome === "authority changed") {
      await screen.findByText(
        outcome === "refused"
          ? "Current definitions still use this list."
          : staleMessage,
      );
      expect(
        screen.queryByRole("region", { name: "Member-list change outcome" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Review member-list deletion" }),
      ).toBeEnabled();
      expect(admissions).toBe(1);
      expect(tries).toBe(1);
      return;
    }
    if (outcome !== "acknowledged") {
      const read = await screen.findByRole("button", {
        name: "Read original member-list outcome",
      });
      expect(
        screen.queryByRole("button", {
          name: "Retry original member-list request",
        }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "New member list" }),
      ).toBeDisabled();
      fireEvent.click(read);
      if (outcome === "lost before commit") {
        fireEvent.click(
          await screen.findByRole("button", {
            name: "Retry original member-list request",
          }),
        );
      } else {
        await screen.findByText(
          "The receipt could not confirm the original member-list change.",
        );
        expect(
          screen.queryByRole("button", {
            name: "Retry original member-list request",
          }),
        ).not.toBeInTheDocument();
        const readable = {
          "metadata.member_list.read": {},
          "metadata.member_list.list": {},
          "application.operation.receipt.read": {},
        };
        view.rerender(
          <MemberLists
            app={app}
            catalog={{
              ...catalog,
              functions: readable,
              revisions: { ...catalog.revisions, security: 2 },
            }}
          />,
        );
        expect(
          screen.queryByRole("button", {
            name: "Copy original member-list request for MCP",
          }),
        ).not.toBeInTheDocument();
        await waitFor(() =>
          expect(
            screen.getByRole("button", {
              name: "Read original member-list outcome",
            }),
          ).toBeEnabled(),
        );
        fireEvent.click(
          screen.getByRole("button", {
            name: "Read original member-list outcome",
          }),
        );
      }
    }
    await screen.findByText("Member list temporary-selection deleted.");
    await waitFor(() =>
      expect(screen.queryByText("Temporary products")).not.toBeInTheDocument(),
    );
    if (outcome === "acknowledged")
      expect(
        calls.filter(
          (body) => body.program.function === "metadata.member_list.list",
        ),
      ).toHaveLength(2);
    const request = calls.find(
      (body) => body.program.function === "metadata.member_list.delete",
    );
    expect(request.program.arguments).toEqual({
      listId: item.listId,
      expectedStateToken: item.stateToken,
      expectedMetadataRevision: 7,
      expectedPolicyRevision: 3,
    });
    expect(admissions).toBe(1);
    expect(tries).toBe(outcome === "lost before commit" ? 2 : 1);
  },
);

it("names the current consumers and pages them without offering deletion", async () => {
  const item = {
    currentMetadataRevision: 7,
    policyRevision: 3,
    listId: "branch",
    stateToken: "a".repeat(64),
    dimensionId: "Product",
    name: "Reporting branch",
    definition: null,
    canonicalDigest: "c".repeat(64),
    status: "Active",
  };
  const view = { kind: "saved-view", id: "margin-review" };
  const schedule = { kind: "schedule", id: "monthly-margin" };
  const first = { kind: "workflow", id: "branch/@" + "x".repeat(292) };
  const second = { kind: "workflow", id: "quarter-close" };
  const token = "d".repeat(64);
  const requests: string[] = [];
  const confirm = vi.fn();
  let finishNext!: () => void;
  const nextPage = new Promise<void>((resolve) => (finishNext = resolve));
  vi.stubGlobal("confirm", confirm);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      requests.push(String(url));
      const { program } = JSON.parse(init.body);
      if (program.function === "metadata.member_list.list")
        return Response.json({
          result: {
            memberLists: [item],
            nextAfterListId: null,
            collectionToken: "b".repeat(64),
          },
        });
      expect(program.function).toBe("metadata.member_list.read");
      const page = program.arguments.retirementConsumers;
      if (!page) return Response.json({ result: item });
      if (page.after) {
        expect(page).toEqual({ after: first, expectedCollectionToken: token });
        await nextPage;
      }
      return Response.json({
        result: {
          ...item,
          retirementConsumers: {
            items: page.after ? [second] : [view, schedule, first],
            nextAfter: page.after ? null : first,
            collectionToken: token,
          },
        },
      });
    }),
  );
  render(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.member_list.read": {},
        },
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: item.name }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Review member-list deletion" }),
  );
  expect(
    await screen.findByText("Saved view margin-review"),
  ).toBeInTheDocument();
  expect(screen.getByText("Schedule monthly-margin")).toBeInTheDocument();
  expect(screen.getByText(`Workflow ${first.id}`)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Delete member list" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next dependencies" }));
  const region = screen.getByRole("region", { name: "Member-list retirement" });
  expect(region).toHaveFocus();
  expect(within(region).getByRole("status")).toHaveTextContent(
    "Checking current dependencies",
  );
  finishNext();
  expect(await screen.findByText("Workflow quarter-close")).toBeInTheDocument();
  expect(region).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Delete member list" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Next dependencies" }),
  ).not.toBeInTheDocument();
  expect(requests).toEqual(Array(4).fill("/api/read"));
  expect(confirm).not.toHaveBeenCalled();
});

it("requires a complete first dependency page before enabling deletion", async () => {
  const item = {
    currentMetadataRevision: 7,
    policyRevision: 3,
    listId: "branch",
    stateToken: "a".repeat(64),
    dimensionId: "Product",
    name: "Reporting branch",
    definition: null,
    canonicalDigest: "c".repeat(64),
    status: "Active",
  };
  const first = { kind: "workflow", id: "branch/@review" };
  const token = "d".repeat(64);
  const pages = [
    { items: [], collectionToken: token },
    { items: [first], nextAfter: first, collectionToken: token },
    { items: [], nextAfter: null, collectionToken: token },
    { items: [], nextAfter: null, collectionToken: token },
  ];
  const cursors: unknown[] = [];
  const fetch = vi.fn(async (_url, init) => {
    const { program } = JSON.parse(init.body);
    if (program.function === "metadata.member_list.list")
      return Response.json({
        result: {
          memberLists: [item],
          nextAfterListId: null,
          collectionToken: token,
        },
      });
    expect(program.function).toBe("metadata.member_list.read");
    const cursor = program.arguments.retirementConsumers;
    if (!cursor) return Response.json({ result: item });
    cursors.push(cursor);
    return Response.json({
      result: { ...item, retirementConsumers: pages.shift() },
    });
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <MemberLists
      app={app}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.member_list.read": {},
        },
      }}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: item.name }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Review member-list deletion" }),
  );
  const region = screen.getByRole("region", { name: "Member-list retirement" });
  expect(await within(region).findByRole("alert")).toHaveTextContent(
    "The dependency review is incomplete.",
  );
  expect(region).toHaveFocus();
  expect(
    within(region).queryByRole("button", { name: "Delete member list" }),
  ).toBeNull();

  fireEvent.click(
    within(region).getByRole("button", { name: "Check dependencies again" }),
  );
  fireEvent.click(
    await within(region).findByRole("button", { name: "Next dependencies" }),
  );
  expect(await within(region).findByRole("alert")).toHaveTextContent(
    "Dependencies changed.",
  );
  expect(region).toHaveFocus();
  expect(
    within(region).queryByRole("button", { name: "Delete member list" }),
  ).toBeNull();

  fireEvent.click(
    within(region).getByRole("button", { name: "Check dependencies again" }),
  );
  expect(
    await within(region).findByRole("button", { name: "Delete member list" }),
  ).toBeEnabled();
  expect(cursors).toEqual([
    {},
    {},
    { after: first, expectedCollectionToken: token },
    {},
  ]);
  expect(fetch.mock.calls.every(([path]) => path === "/api/read")).toBe(true);
});

it("filters the complete catalogue by explicit dimension without changing native read scope", async () => {
  const calls: string[] = [];
  const choose = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const fn = body.program.function;
      calls.push(fn);
      expect(fn).toBe("metadata.member_list.list");
      expect(body.program.arguments).toEqual({ limit: 100 });
      return Response.json({
        result: {
          memberLists: [
            returnItem,
            {
              ...returnItem,
              listId: "entities",
              name: "Operating entities",
              dimensionId: "Entity",
            },
          ],
          nextAfterListId: null,
          collectionToken: "c".repeat(64),
        },
      });
    }),
  );
  render(
    <MemberLists
      app={app}
      catalog={returnCatalog}
      filterDimensionId="Product"
      onFilterDimension={choose}
    />,
  );
  await screen.findByText("1 member list");
  expect(screen.getByRole("button", { name: "Products 70" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Operating entities" }),
  ).toBeNull();
  expect(
    screen.getByRole("option", { name: "All dimensions (2)" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("option", { name: "Entity (1)" }),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "List dimension" }), {
    target: { value: "Entity" },
  });
  expect(choose).toHaveBeenCalledWith("Entity");
  expect(calls).toEqual(["metadata.member_list.list"]);
});

it("starts a new list in the explicit dimension without making a saved definition or dirty draft", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        result: {
          memberLists: [],
          nextAfterListId: null,
          collectionToken: "c".repeat(64),
        },
      }),
    ),
  );
  render(
    <MemberLists
      app={app}
      catalog={{
        ...returnCatalog,
        functions: {
          ...returnCatalog.functions,
          "metadata.member_list.save": {},
        },
      }}
      filterDimensionId="Entity"
      onFilterDimension={() => undefined}
    />,
  );
  await screen.findByText("No member lists are available in this application.");
  fireEvent.click(screen.getByRole("button", { name: "New member list" }));
  const dimension = screen.getByRole("combobox", { name: "Dimension" });
  expect(dimension).toHaveValue("Entity");
  expect(dimension).not.toHaveAttribute("readonly");
  expect(unsavedWorkSnapshot()).toHaveLength(0);
  fireEvent.change(dimension, { target: { value: "Account" } });
  expect(dimension).toHaveValue("Account");
  expect(unsavedWorkSnapshot().length).toBeGreaterThan(0);
});

it("inspects and returns without a discard prompt for retained parameters, but guards definition edits", async () => {
  const transition = vi.fn((action: () => void) => {
    if (unsavedWorkSnapshot().length === 0) action();
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      expect(body.program.function).toBe("metadata.member_list.read");
      return Response.json({ result: returnItem });
    }),
  );
  render(
    <MemberLists
      app={app}
      catalog={{
        ...returnCatalog,
        functions: {
          ...returnCatalog.functions,
          "metadata.member_list.save": {},
        },
      }}
      onRequestTransition={transition}
    />,
  );
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  fireEvent.change(await screen.findByLabelText("region"), {
    target: { value: "Europe" },
  });
  transition.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
  expect(transition).not.toHaveBeenCalled();
  await screen.findByRole("textbox", { name: "Member list name" });
  fireEvent.click(screen.getByRole("button", { name: "Return to saved list" }));
  expect(transition).not.toHaveBeenCalled();
  expect(screen.getByLabelText("region")).toHaveValue("Europe");
  fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Member list name" }), {
    target: { value: "Unsaved name" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Return to saved list" }));
  expect(transition).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("textbox", { name: "Member list name" })).toHaveValue(
    "Unsaved name",
  );
  expect(screen.getByLabelText("region")).toHaveValue("Europe");
});

it("keeps a requested parameterized evaluation running when returning from untouched definition inspection", async () => {
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const evaluations: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      if (body.program.function === "metadata.member_list.read")
        return Response.json({ result: returnItem });
      expect(body.program.function).toBe("metadata.member_list.evaluate");
      evaluations.push(body.program.arguments);
      signal = init.signal;
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    }),
  );
  render(
    memberListReturn(true, {
      ...returnCatalog,
      functions: {
        ...returnCatalog.functions,
        "metadata.member_list.save": {},
      },
    }),
  );
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  fireEvent.change(await screen.findByLabelText("region"), {
    target: { value: "Europe" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
  await screen.findByRole("textbox", { name: "Member list name" });
  fireEvent.click(screen.getByRole("button", { name: "Show members" }));
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Return to saved list" }));
  expect(signal?.aborted).toBe(false);
  expect(
    screen.getByRole("button", { name: "Loading members…" }),
  ).toBeDisabled();
  await act(async () =>
    finish(
      Response.json({
        result: {
          listId: returnItem.listId,
          stateToken: returnItem.stateToken,
          canonicalDigest: returnItem.canonicalDigest,
          dimensionId: returnItem.dimensionId,
          metadataRevision: 7,
          memberIds: ["P1"],
          memberCount: 1,
        },
      }),
    ),
  );
  await screen.findByText("1 selected member");
  expect(evaluations).toEqual([
    {
      listId: returnItem.listId,
      parameters: { region: "Europe" },
      expectedMetadataRevision: 7,
    },
  ]);
  expect(screen.getByLabelText("region")).toHaveValue("Europe");
});

it.each([false, true])(
  "keeps an untouched definition open through unrelated model refresh (evaluation: %s)",
  async (canEvaluate) => {
    let revision = 7;
    let finish!: (response: Response) => void;
    const requests: any[] = [];
    const inspectionCatalog = {
      ...returnCatalog,
      functions: {
        "metadata.member_list.list": {},
        "metadata.member_list.read": {},
        "metadata.member_list.save": {},
        ...(canEvaluate ? { "metadata.member_list.evaluate": {} } : {}),
      },
    };
    const currentItem = () => ({
      ...returnItem,
      currentMetadataRevision: revision,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (body.program.function === "metadata.member_list.list")
          return returnInventory(currentItem());
        expect(body.program.function).toBe("metadata.member_list.read");
        if (revision === 8)
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        return Response.json({ result: currentItem() });
      }),
    );
    const rendered = render(memberListReturn(true, inspectionCatalog));
    fireEvent.change(
      await screen.findByRole("searchbox", { name: "Find member list" }),
      { target: { value: "Products 70" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
    await screen.findByRole("heading", { name: "Products 70" });
    if (canEvaluate)
      fireEvent.change(screen.getByLabelText("region"), {
        target: { value: "Europe" },
      });
    fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
    const name = await screen.findByRole("textbox", {
      name: "Member list name",
    });
    name.focus();
    expect(
      unsavedWorkSnapshot().filter(
        (item) => item.id === "native-selection-definition",
      ),
    ).toHaveLength(0);
    revision = 8;
    rendered.rerender(
      memberListReturn(true, {
        ...inspectionCatalog,
        revisions: { ...returnCatalog.revisions, metadata: revision },
      }),
    );
    await waitFor(() => expect(finish).toBeDefined());
    expect(screen.getByRole("textbox", { name: "Member list name" })).toBe(
      name,
    );
    expect(name).toHaveValue("Products 70");
    expect(
      screen.getByRole("button", { name: "Save member list" }),
    ).toBeDisabled();
    await act(async () => finish(Response.json({ result: currentItem() })));
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: "Return to saved list",
        }),
      ).toBeEnabled(),
    );
    expect(screen.getByRole("textbox", { name: "Member list name" })).toBe(
      name,
    );
    expect(
      unsavedWorkSnapshot().filter(
        (item) => item.id === "native-selection-definition",
      ),
    ).toHaveLength(0);
    fireEvent.click(
      screen.getByRole("button", { name: "Return to saved list" }),
    );
    if (canEvaluate)
      expect(screen.getByLabelText("region")).toHaveValue("Europe");
    expect(requests.every((body) => !body.confirmed)).toBe(true);
    expect(
      requests.some(
        (body) => body.program.function === "metadata.member_list.evaluate",
      ),
    ).toBe(false);
  },
);

it.each(["temporary", "changed", "denied"])(
  "recovers an untouched inspection without using stale content after a %s read",
  async (failure) => {
    let revision = 7;
    let fail = true;
    const requests: any[] = [];
    const inspectionCatalog = {
      ...returnCatalog,
      functions: {
        ...returnCatalog.functions,
        "metadata.member_list.save": {},
      },
    };
    const currentItem = () => ({
      ...returnItem,
      currentMetadataRevision: revision,
      ...(revision === 8 && failure === "changed"
        ? { stateToken: "d".repeat(64), canonicalDigest: "e".repeat(64) }
        : {}),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (body.program.function === "metadata.member_list.list")
          return returnInventory(currentItem());
        expect(body.program.function).toBe("metadata.member_list.read");
        if (revision === 8 && fail && failure !== "changed")
          return Response.json(
            { code: failure === "denied" ? "ACCESS_DENIED" : "READ_FAILED" },
            { status: failure === "denied" ? 403 : 503 },
          );
        return Response.json({ result: currentItem() });
      }),
    );
    const rendered = render(memberListReturn(true, inspectionCatalog));
    fireEvent.change(
      await screen.findByRole("searchbox", { name: "Find member list" }),
      { target: { value: "Products 70" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
    const region = await screen.findByLabelText("region");
    fireEvent.change(region, { target: { value: "Europe" } });
    fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
    const name = await screen.findByRole("textbox", {
      name: "Member list name",
    });
    revision = 8;
    rendered.rerender(
      memberListReturn(true, {
        ...inspectionCatalog,
        revisions: { ...returnCatalog.revisions, metadata: revision },
      }),
    );
    if (failure === "denied") {
      await waitFor(() =>
        expect(
          screen.queryByRole("textbox", {
            name: "Member list name",
          }),
        ).not.toBeInTheDocument(),
      );
      expect(screen.queryByLabelText("region")).not.toBeInTheDocument();
      expect(unsavedWorkSnapshot()).toHaveLength(0);
    } else {
      const retry = await screen.findByRole("button", {
        name: "Retry loading current list",
      });
      expect(screen.getByRole("textbox", { name: "Member list name" })).toBe(
        name,
      );
      expect(screen.getByLabelText("region")).toBe(region);
      expect(region).toHaveValue("Europe");
      expect(
        screen.getByRole("button", { name: "Save member list" }),
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Show members" }),
      ).toBeDisabled();
      if (failure === "temporary") {
        fail = false;
        fireEvent.click(retry);
        await waitFor(() =>
          expect(
            screen.getByRole("button", {
              name: "Return to saved list",
            }),
          ).toBeEnabled(),
        );
        expect(screen.getByLabelText("region")).toBe(region);
        expect(region).toHaveValue("Europe");
      } else {
        await screen.findByText(
          "The saved member list changed. Reload the saved list to inspect its current definition.",
        );
        fireEvent.click(
          screen.getByRole("button", {
            name: "Reload saved list",
          }),
        );
        await waitFor(() =>
          expect(screen.getByLabelText("region")).toHaveValue(""),
        );
        expect(
          screen.queryByRole("textbox", {
            name: "Member list name",
          }),
        ).not.toBeInTheDocument();
      }
    }
    expect(requests.every((body) => !body.confirmed)).toBe(true);
    expect(
      requests.some(
        (body) => body.program.function === "metadata.member_list.evaluate",
      ),
    ).toBe(false);
  },
);

it("retains consumer parameters after an unrelated metadata refresh of the same saved list", async () => {
  let revision = 7;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program.function);
      const item = { ...returnItem, currentMetadataRevision: revision };
      if (body.program.function === "metadata.member_list.list")
        return returnInventory(item);
      expect(body.program.function).toBe("metadata.member_list.read");
      return Response.json({ result: item });
    }),
  );
  const rendered = render(memberListReturn(true));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  fireEvent.change(await screen.findByLabelText("region"), {
    target: { value: "Europe" },
  });
  revision = 8;
  rendered.rerender(
    memberListReturn(true, {
      ...returnCatalog,
      revisions: { ...returnCatalog.revisions, metadata: revision },
    }),
  );
  await waitFor(() =>
    expect(calls.filter((x) => x === "metadata.member_list.read")).toHaveLength(
      2,
    ),
  );
  expect(await screen.findByLabelText("region")).toHaveValue("Europe");
  expect(calls).not.toContain("metadata.member_list.evaluate");
});

it("keeps consumer parameter entry mounted while current-definition verification blocks evaluation", async () => {
  let refreshed = false;
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      expect(body.program.function).toBe("metadata.member_list.read");
      if (refreshed)
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return Response.json({ result: returnItem });
    }),
  );
  const rendered = render(memberListReturn(true));
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  const region = await screen.findByLabelText("region");
  fireEvent.change(region, { target: { value: "Europe" } });
  region.focus();
  refreshed = true;
  rendered.rerender(
    memberListReturn(true, {
      ...returnCatalog,
      revisions: { ...returnCatalog.revisions, metadata: 8 },
    }),
  );
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByLabelText("region")).toBe(region);
  expect(region).toBeEnabled();
  fireEvent.change(region, { target: { value: "Asia" } });
  expect(screen.getByRole("button", { name: "Show members" })).toBeDisabled();
  await act(async () =>
    finish(
      Response.json({ result: { ...returnItem, currentMetadataRevision: 8 } }),
    ),
  );
  expect(screen.getByLabelText("region")).toBe(region);
  expect(region).toHaveValue("Asia");
  expect(region).toBeEnabled();
});

async function openParameterizedConsumer() {
  fireEvent.change(
    await screen.findByRole("searchbox", { name: "Find member list" }),
    { target: { value: "Products 70" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
  const region = await screen.findByLabelText("region");
  fireEvent.change(region, { target: { value: "Europe" } });
  return region;
}
const currentConsumerCatalog = {
  ...returnCatalog,
  revisions: { ...returnCatalog.revisions, metadata: 8 },
};

it("requires explicit reload before consumer parameters can be used with a changed definition", async () => {
  let item = returnItem;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program.function);
      if (body.program.function === "metadata.member_list.list")
        return returnInventory(item);
      expect(body.program.function).toBe("metadata.member_list.read");
      return Response.json({ result: item });
    }),
  );
  const rendered = render(memberListReturn(true));
  const region = await openParameterizedConsumer();
  item = {
    ...returnItem,
    stateToken: "c".repeat(64),
    canonicalDigest: "d".repeat(64),
    currentMetadataRevision: 8,
  };
  rendered.rerender(memberListReturn(true, currentConsumerCatalog));
  const reload = await screen.findByRole("button", {
    name: "Reload saved list",
  });
  expect(screen.getByLabelText("region")).toBe(region);
  expect(region).toHaveValue("Europe");
  expect(screen.getByRole("button", { name: "Show members" })).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The saved member list changed",
  );
  fireEvent.click(reload);
  await waitFor(() => expect(screen.getByLabelText("region")).toHaveValue(""));
  expect(calls).not.toContain("metadata.member_list.evaluate");
});

it("retains consumer input through a failed definition read and a deliberate retry", async () => {
  let phase = 0;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body.program.function);
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      expect(body.program.function).toBe("metadata.member_list.read");
      if (phase === 1)
        return Response.json({ code: "READ_FAILED" }, { status: 422 });
      return Response.json({
        result: { ...returnItem, currentMetadataRevision: phase ? 8 : 7 },
      });
    }),
  );
  const rendered = render(memberListReturn(true));
  const region = await openParameterizedConsumer();
  phase = 1;
  rendered.rerender(memberListReturn(true, currentConsumerCatalog));
  const retry = await screen.findByRole("button", {
    name: "Retry loading current list",
  });
  expect(region).toHaveValue("Europe");
  expect(screen.getByRole("button", { name: "Show members" })).toBeDisabled();
  phase = 2;
  fireEvent.click(retry);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Show members" })).toBeEnabled(),
  );
  expect(screen.getByLabelText("region")).toBe(region);
  expect(region).toHaveValue("Europe");
  expect(calls).not.toContain("metadata.member_list.evaluate");
});

it("does not reopen consumer parameters after closing during a definition refresh", async () => {
  let refresh = false;
  let finish!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      expect(body.program.function).toBe("metadata.member_list.read");
      if (refresh) {
        signal = init?.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json({ result: returnItem });
    }),
  );
  const rendered = render(memberListReturn(true));
  await openParameterizedConsumer();
  refresh = true;
  rendered.rerender(memberListReturn(true, currentConsumerCatalog));
  await waitFor(() => expect(finish).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: "Close member list" }));
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    finish(
      Response.json({ result: { ...returnItem, currentMetadataRevision: 8 } }),
    ),
  );
  expect(screen.queryByLabelText("region")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "Products 70" }),
  ).not.toBeInTheDocument();
  expect(unsavedWorkSnapshot()).toEqual([]);
});

it.each([
  [403, "ACCESS_DENIED"],
  [404, "MEMBER_LIST_NOT_FOUND"],
  [409, "MEMBER_LIST_AUTHORIZATION_STALE"],
])(
  "withdraws consumer parameters after a current read is refused (%s %s)",
  async (status, code) => {
    let denied = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member_list.list")
          return returnInventory();
        expect(body.program.function).toBe("metadata.member_list.read");
        return denied
          ? Response.json({ code }, { status: Number(status) })
          : Response.json({ result: returnItem });
      }),
    );
    const rendered = render(memberListReturn(true));
    await openParameterizedConsumer();
    denied = true;
    rendered.rerender(memberListReturn(true, currentConsumerCatalog));
    await waitFor(() =>
      expect(screen.queryByLabelText("region")).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole("heading", { name: "Products 70" }),
    ).not.toBeInTheDocument();
    expect(unsavedWorkSnapshot()).toEqual([]);
  },
);

it("cancels the former evaluation and uses retained consumer input only with the newly checked revision", async () => {
  let revision = 7;
  let finish!: (response: Response) => void;
  let oldSignal: AbortSignal | undefined;
  const evaluations: any[] = [];
  const result = (metadataRevision: number) => ({
    ...returnItem,
    memberIds: ["P1"],
    memberCount: 1,
    metadataRevision,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member_list.list")
        return returnInventory();
      if (body.program.function === "metadata.member_list.read")
        return Response.json({
          result: { ...returnItem, currentMetadataRevision: revision },
        });
      expect(body.program.function).toBe("metadata.member_list.evaluate");
      evaluations.push(body.program.arguments);
      if (revision === 7) {
        oldSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return Response.json({ result: result(revision) });
    }),
  );
  const rendered = render(memberListReturn(true));
  await openParameterizedConsumer();
  fireEvent.click(screen.getByRole("button", { name: "Show members" }));
  await waitFor(() => expect(finish).toBeDefined());
  revision = 8;
  rendered.rerender(memberListReturn(true, currentConsumerCatalog));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Show members" })).toBeEnabled(),
  );
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => finish(Response.json({ result: result(7) })));
  expect(screen.queryByText("1 selected member")).not.toBeInTheDocument();
  expect(evaluations).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Show members" }));
  await screen.findByText("1 selected member");
  expect(evaluations[1]).toEqual({
    listId: returnItem.listId,
    parameters: { region: "Europe" },
    expectedMetadataRevision: 8,
  });
});

it("retains consumer parameters for the same current source-owned definition", async () => {
  let revision = 7;
  const item = {
    ...returnItem,
    source: {
      programId: "selection-source",
      sourceToken: "c".repeat(64),
      sourceDigest: "d".repeat(64),
      buildId: "build",
      active: true,
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.member_list.list")
        return returnInventory(item);
      expect(body.program.function).toBe("metadata.member_list.read");
      return Response.json({
        result: { ...item, currentMetadataRevision: revision },
      });
    }),
  );
  const rendered = render(memberListReturn(true));
  const field = await openParameterizedConsumer();
  revision = 8;
  rendered.rerender(memberListReturn(true, currentConsumerCatalog));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Show members" })).toBeEnabled(),
  );
  expect(screen.getByRole("textbox", { name: "region" })).toBe(field);
  expect(field).toHaveValue("Europe");
});

it.each([true, false])(
  "retains parameters but blocks metadata-stale execution with role-appropriate next steps (author=%s)",
  async (author) => {
    let stale = false;
    const currentCatalog = {
      ...returnCatalog,
      functions: {
        ...returnCatalog.functions,
        ...(author
          ? {
              "metadata.member_list.save": {},
              "metadata.member_list.activate": {},
            }
          : {}),
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (body.program.function === "metadata.member_list.list")
          return returnInventory();
        expect(body.program.function).toBe("metadata.member_list.read");
        return Response.json({
          result: {
            ...returnItem,
            currentMetadataRevision: stale ? 8 : 7,
            ...(stale
              ? { valid: false, executable: false, reason: "metadata_stale" }
              : {}),
          },
        });
      }),
    );
    const rendered = render(memberListReturn(true, currentCatalog));
    const field = await openParameterizedConsumer();
    stale = true;
    rendered.rerender(
      memberListReturn(true, {
        ...currentCatalog,
        revisions: { ...currentCatalog.revisions, metadata: 8 },
      }),
    );
    await screen.findByText(
      author
        ? "The model changed. Open Edit definition, save the list again, and activate it before showing members."
        : "The model changed. The list author must save and activate the current definition before it can be used.",
    );
    expect(screen.getByRole("textbox", { name: "region" })).toBe(field);
    expect(field).toHaveValue("Europe");
    expect(screen.getByRole("button", { name: "Show members" })).toBeDisabled();
    if (author) {
      fireEvent.click(screen.getByRole("button", { name: "Edit definition" }));
      await screen.findByText(
        "The model changed. Save this definition again, then activate the list to show its members.",
      );
      expect(
        screen.getByRole("button", { name: "Save member list" }),
      ).toBeEnabled();
      expect(
        screen.getByRole("button", { name: "Show members" }),
      ).toBeDisabled();
      expect(field).toHaveValue("Europe");
      fireEvent.click(
        screen.getByRole("button", { name: "Return to saved list" }),
      );
      await screen.findByText(
        "The model changed. Open Edit definition, save the list again, and activate it before showing members.",
      );
      expect(screen.getByRole("textbox", { name: "region" })).toBe(field);
    }
  },
);

it.each([false, true])(
  "opens lists when empty inputs are complete without submitting edited inputs (required: %s)",
  async (required) => {
    let revision = 7;
    const evaluations: Record<string, unknown>[] = [];
    const item = {
      ...returnItem,
      definition: {
        ...returnItem.definition,
        parameters: [{ name: "region", type: "String", required }],
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(String(init?.body));
        const currentItem = { ...item, currentMetadataRevision: revision };
        if (program.function === "metadata.member_list.list")
          return returnInventory(currentItem);
        if (program.function === "metadata.member_list.read")
          return Response.json({ result: currentItem });
        expect(program.function).toBe("metadata.member_list.evaluate");
        evaluations.push(program.arguments);
        return Response.json({
          result: {
            listId: item.listId,
            stateToken: item.stateToken,
            canonicalDigest: item.canonicalDigest,
            dimensionId: item.dimensionId,
            metadataRevision: revision,
            memberIds: ["P1"],
            memberCount: 1,
          },
        });
      }),
    );
    const rendered = render(memberListReturn(true));
    fireEvent.change(
      await screen.findByRole("searchbox", { name: "Find member list" }),
      { target: { value: "Products 70" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Products 70" }));
    const field = await screen.findByLabelText("region");
    if (!required) {
      await screen.findByText("1 selected member");
      expect(evaluations).toEqual([
        { listId: item.listId, parameters: {}, expectedMetadataRevision: 7 },
      ]);
    } else {
      expect(evaluations).toEqual([]);
      expect(screen.queryByText("1 selected member")).not.toBeInTheDocument();
    }
    const initial = evaluations.length;
    fireEvent.change(field, { target: { value: "Europe" } });
    expect(evaluations).toHaveLength(initial);
    expect(screen.queryByText("1 selected member")).not.toBeInTheDocument();
    revision = 8;
    rendered.rerender(
      memberListReturn(true, {
        ...returnCatalog,
        revisions: { ...returnCatalog.revisions, metadata: revision },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Show members" }),
      ).toBeEnabled(),
    );
    expect(screen.getByLabelText("region")).toHaveValue("Europe");
    expect(evaluations).toHaveLength(initial);
    fireEvent.click(screen.getByRole("button", { name: "Show members" }));
    await screen.findByText("1 selected member");
    expect(evaluations.at(-1)).toEqual({
      listId: item.listId,
      parameters: { region: "Europe" },
      expectedMetadataRevision: 8,
    });
  },
);
