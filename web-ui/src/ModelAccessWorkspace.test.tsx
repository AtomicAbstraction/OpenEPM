import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ModelAccessWorkspace,
  classificationRead,
} from "./ModelAccessWorkspace";
import { MetadataWorkspace } from "./MetadataWorkspace";
import type { ApplicationCatalog } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const app = {
  workspaceId: "workspace",
  applicationId: "model",
  name: "Model",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    issuer: "issuer",
    subjectId: "classifier",
    authorizationModel: "group_assignments",
  },
  enabledCapabilities: [],
  functions: { [classificationRead]: {} },
  revisions: { metadata: 1, data: 0, policy: 1, security: 2, commit: 0 },
};
const target = (id: string) => ({
  dimensionId: id,
  targetId: id,
  name: id,
  readTags: [],
  writeTags: [],
});
const page = (ids: string[], changes = {}) => ({
  workspaceId: app.workspaceId,
  applicationId: app.applicationId,
  targetKind: "Dimension",
  dimensionId: null,
  dimensionName: null,
  rows: ids.map(target),
  metadataRevision: 1,
  securityRevision: 2,
  readContext: "a".repeat(64),
  hasMore: false,
  nextAfterId: null,
  nextPageToken: null,
  ...changes,
});
const response = (result: unknown) => new Response(JSON.stringify({ result }));
const props = {
  app,
  catalog,
  onNavigate: vi.fn(),
  onRequestTransition: (action: () => void) => action(),
};

it("loads targets for a classifier without depending on ordinary model browsing", async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push(body.program.function);
      return response(page(["Account", "Entity"]));
    }),
  );
  const navigate = vi.fn();
  render(
    <MetadataWorkspace
      {...props}
      onNavigate={navigate}
      onDimensionsChange={vi.fn()}
      hrefForDestination={() => "#"}
    />,
  );
  expect(await screen.findByRole("button", { name: "Account" })).toBeVisible();
  expect(requests).toEqual([classificationRead]);
  fireEvent.click(screen.getByRole("button", { name: "Members of Account" }));
  expect(navigate).toHaveBeenCalledWith({
    section: "access",
    dimensionId: "Account",
  });
  expect(
    screen.queryByRole("button", { name: "Browse model" }),
  ).not.toBeInTheDocument();
});

it("continues the exact signed page, searches server-side and resets a stale page explicitly", async () => {
  const requests: Record<string, unknown>[] = [];
  let stale = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const args = JSON.parse(String(init.body)).program.arguments;
      requests.push(args);
      if (stale)
        return new Response(
          JSON.stringify({ error: "METADATA_CLASSIFICATION_SNAPSHOT_STALE" }),
          { status: 409 },
        );
      return response(
        args.afterId
          ? page(["Entity"])
          : page(["Account"], {
              hasMore: true,
              nextAfterId: "Account",
              nextPageToken: "123." + "a".repeat(64),
            }),
      );
    }),
  );
  render(<ModelAccessWorkspace {...props} />);
  await screen.findByRole("button", { name: "Account" });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByRole("button", { name: "Entity" });
  expect(requests[1]).toEqual({
    targetKind: "Dimension",
    limit: 50,
    untaggedOnly: false,
    afterId: "Account",
    expectedMetadataRevision: 1,
    expectedPageToken: "123." + "a".repeat(64),
  });
  fireEvent.change(screen.getByRole("searchbox", { name: "Find dimensions" }), {
    target: { value: "100%_literal" },
  });
  stale = true;
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await screen.findByRole("alert");
  expect(
    screen.queryByRole("button", { name: "Entity" }),
  ).not.toBeInTheDocument();
  expect(requests.at(-1)).toEqual({
    targetKind: "Dimension",
    limit: 50,
    query: "100%_literal",
    untaggedOnly: false,
  });
  stale = false;
  fireEvent.click(screen.getByRole("button", { name: "Reload model access" }));
  await screen.findByRole("button", { name: "Account" });
  expect(requests.at(-1)).not.toHaveProperty("afterId");
});

it("keeps late reads with their original application and rejects a misbound page", async () => {
  let finish!: (response: Response) => void;
  let oldSignal: AbortSignal | null | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.applicationId === "model") {
        oldSignal = init.signal;
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }
      return response(page(["Wrong application"]));
    }),
  );
  const view = render(<ModelAccessWorkspace {...props} />);
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  view.rerender(
    <ModelAccessWorkspace
      {...props}
      app={{ ...app, applicationId: "other" }}
    />,
  );
  await screen.findByRole("alert");
  await act(async () => {
    finish(response(page(["Old application"])));
  });
  expect(oldSignal?.aborted).toBe(true);
  expect(screen.queryByText("Wrong application")).not.toBeInTheDocument();
  expect(screen.queryByText("Old application")).not.toBeInTheDocument();
});

it("uses the same directory for member classification and preserves exact dimension identity", async () => {
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      requests.push(body.program.arguments);
      return response(
        page([], {
          targetKind: "Member",
          dimensionId: "Entity",
          dimensionName: "Operating entities",
          rows: [{ ...target("North"), dimensionId: "Entity" }],
        }),
      );
    }),
  );
  render(<ModelAccessWorkspace {...props} dimensionId="Entity" />);
  expect(await screen.findByRole("button", { name: "North" })).toBeVisible();
  expect(screen.getByText("Operating entities")).toBeVisible();
  expect(requests).toEqual([
    {
      targetKind: "Member",
      dimensionId: "Entity",
      limit: 50,
      untaggedOnly: false,
    },
  ]);
  expect(
    screen.queryByRole("button", { name: "Members of North" }),
  ).not.toBeInTheDocument();
});

it("keeps a confirmed tag editor mounted through list refresh without reviving its saved draft", async () => {
  const { operationAdmissionResponse } = await import("./test-setup");
  const { unsavedWorkSnapshot } = await import("./unsaved-work");
  let revision = 1;
  let finish!: (value: Response) => void;
  let writes = 0;
  const transition = vi.fn((action: () => void) => {
    expect(unsavedWorkSnapshot()).toEqual([]);
    action();
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === "/api/operation-admission")
        return operationAdmissionResponse();
      const body = JSON.parse(String(init.body));
      const fn = body.program.function;
      if (fn === classificationRead) {
        if (revision > 1)
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        return response(page(["Account"]));
      }
      if (fn === "metadata.security-tag.list")
        return response({
          rows:
            revision > 1
              ? [
                  {
                    dimension_id: "Account",
                    tag_id: "Model",
                    display_name: "Model",
                    short_description: "",
                    semantic_description: "",
                    status: "Active",
                  },
                ]
              : [],
          metadataRevision: revision,
          nextAfterTagId: null,
        });
      expect(fn).toBe("metadata.security-tag.create");
      expect(body.program.arguments).toMatchObject({
        dimensionId: "Account",
        tagId: "Model",
        expectedMetadataRevision: 1,
      });
      writes += 1;
      revision = 2;
      return new Response(
        JSON.stringify({
          languageVersion: 2,
          function: fn,
          result: {
            operationId: body.idempotencyKey,
            changedCount: 1,
            committedRevision: 2,
          },
        }),
      );
    }),
  );
  render(
    <ModelAccessWorkspace
      {...props}
      onRequestTransition={transition}
      catalog={{
        ...catalog,
        functions: {
          ...catalog.functions,
          "metadata.security-tag.list": {},
          "metadata.security-tag.create": {},
        },
      }}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Edit access for Account" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));
  fireEvent.click(screen.getByText("New security tag", { exact: true }));
  const input = screen.getByLabelText("New Security Tag stable ID");
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.change(input, { target: { value: "Model" } });
  fireEvent.change(screen.getByLabelText("New Security Tag display name"), {
    target: { value: "Model" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(input.isConnected).toBe(true);
  expect(input).toHaveValue("");
  expect(input).not.toBeVisible();
  expect(
    screen.getByRole("region", { name: "Security tag catalogue" }),
  ).toBeVisible();
  await waitFor(() => expect(unsavedWorkSnapshot()).toEqual([]));
  await act(async () =>
    finish(response(page(["Account"], { metadataRevision: 2 }))),
  );
  fireEvent.click(screen.getByRole("button", { name: "Access tags" }));
  expect(writes).toBe(1);
  expect(transition).toHaveBeenCalledTimes(3);
});

it.each(["editing", "admitting"])(
  "retains the exact editor and original Create while its verified read catches up (%s)",
  async (phase) => {
    const { operationAdmissionResponse } = await import("./test-setup");
    let revision = 3;
    let holdDirectory = false;
    let finishDirectory!: (value: Response) => void;
    let finishAdmission!: (value: Response) => void;
    let admissionSignal: AbortSignal | undefined;
    let writes = 0;
    const currentPage = () =>
      page(["Account"], {
        metadataRevision: revision,
        securityRevision: 3,
        readContext: (revision === 3 ? "b" : "c").repeat(64),
      });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        const fn = body.program.function;
        if (url === "/api/operation-admission") {
          admissionSignal = init.signal as AbortSignal;
          return new Promise<Response>((resolve) => {
            finishAdmission = resolve;
          });
        }
        if (fn === classificationRead) {
          if (holdDirectory)
            return new Promise<Response>((resolve) => {
              finishDirectory = resolve;
            });
          return response(currentPage());
        }
        if (fn === "metadata.security-tag.list")
          return response({
            rows: writes
              ? [
                  {
                    dimension_id: "Account",
                    tag_id: "Model",
                    display_name: "Model authoring",
                    short_description: "",
                    semantic_description: "",
                    status: "Active",
                  },
                ]
              : [],
            metadataRevision: revision,
            nextAfterTagId: null,
          });
        expect(fn).toBe("metadata.security-tag.create");
        expect(body.program.arguments).toMatchObject({
          dimensionId: "Account",
          tagId: "Model",
          expectedMetadataRevision: 3,
        });
        writes += 1;
        revision = 4;
        return new Response(
          JSON.stringify({
            languageVersion: 2,
            function: fn,
            result: {
              operationId: body.idempotencyKey,
              changedCount: 1,
              committedRevision: 4,
            },
          }),
        );
      }),
    );
    const before: ApplicationCatalog = {
      ...catalog,
      accessContext: "a".repeat(64),
      metadataReadContext: "a".repeat(64),
      functions: {
        ...catalog.functions,
        "metadata.security-tag.list": {},
        "metadata.security-tag.create": {},
      },
    };
    const { rerender } = render(
      <ModelAccessWorkspace {...props} catalog={before} />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit access for Account" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));
    const input = screen.getByLabelText("New Security Tag stable ID");
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.click(screen.getByText("New security tag", { exact: true }));
    fireEvent.change(input, { target: { value: "Model" } });
    fireEvent.change(screen.getByLabelText("New Security Tag display name"), {
      target: { value: "Model authoring" },
    });
    const create = screen.getByRole("button", { name: "Create" });
    if (phase === "admitting") {
      create.focus();
      fireEvent.click(create);
      await waitFor(() => expect(finishAdmission).toBeTypeOf("function"));
    } else input.focus();
    holdDirectory = true;
    rerender(
      <ModelAccessWorkspace
        {...props}
        catalog={{
          ...before,
          accessContext: "b".repeat(64),
          metadataReadContext: "b".repeat(64),
          revisions: {
            ...before.revisions,
            metadata: 3,
            security: 3,
            commit: 3,
          },
        }}
      />,
    );
    await waitFor(() => expect(finishDirectory).toBeTypeOf("function"));
    expect(input.isConnected).toBe(true);
    expect(input).toHaveValue("Model");
    expect(input.closest("details")).toHaveAttribute("open");
    expect(phase === "admitting" ? create : input).toHaveFocus();
    if (phase === "admitting") expect(admissionSignal?.aborted).toBe(false);
    holdDirectory = false;
    await act(async () => finishDirectory(response(currentPage())));
    if (phase === "editing") {
      fireEvent.click(create);
      await waitFor(() => expect(finishAdmission).toBeTypeOf("function"));
    }
    await act(async () => finishAdmission(operationAdmissionResponse()));
    await screen.findByRole("button", {
      name: "Model authoring (Model)",
    });
    expect(writes).toBe(1);
    expect(input).toHaveValue("");
    expect(input.closest("details")).not.toHaveAttribute("open");
  },
);

it.each([
  "read-context",
  "metadata",
  "security",
  "capability",
  "subject",
  "application",
  "classify",
  "create",
])(
  "withdraws the old editor and cancels pending admission across a real boundary (%s)",
  async (change) => {
    const { operationAdmissionResponse } = await import("./test-setup");
    let holdDirectory = false;
    let finishAdmission!: (value: Response) => void;
    let signal: AbortSignal | undefined;
    let writes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const fn = JSON.parse(String(init.body)).program.function;
        if (url === "/api/operation-admission") {
          signal = init.signal as AbortSignal;
          return new Promise<Response>((resolve) => {
            finishAdmission = resolve;
          });
        }
        if (fn === classificationRead)
          return holdDirectory
            ? new Promise<Response>(() => {})
            : response(
                page(["Account"], {
                  metadataRevision: 3,
                  securityRevision: 3,
                  readContext: "b".repeat(64),
                }),
              );
        if (fn === "metadata.security-tag.list")
          return response({
            rows: [],
            metadataRevision: 3,
            nextAfterTagId: null,
          });
        writes += 1;
        throw new Error("A cancelled admission must not dispatch a new effect");
      }),
    );
    const before: ApplicationCatalog = {
      ...catalog,
      accessContext: "a".repeat(64),
      metadataReadContext: "a".repeat(64),
      functions: {
        ...catalog.functions,
        "metadata.security-tag.list": {},
        "metadata.security-tag.create": {},
      },
    };
    const { rerender } = render(
      <ModelAccessWorkspace {...props} catalog={before} />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit access for Account" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage tags" }));
    const input = screen.getByLabelText("New Security Tag stable ID");
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.click(screen.getByText("New security tag", { exact: true }));
    fireEvent.change(input, { target: { value: "Model" } });
    fireEvent.change(screen.getByLabelText("New Security Tag display name"), {
      target: { value: "Model authoring" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(finishAdmission).toBeTypeOf("function"));
    const after: ApplicationCatalog = {
      ...before,
      accessContext: "b".repeat(64),
      metadataReadContext: "b".repeat(64),
      functions: { ...before.functions },
      applicationAccess: { ...before.applicationAccess },
      revisions: { ...before.revisions, metadata: 3, security: 3 },
    };
    if (change === "read-context") after.metadataReadContext = "c".repeat(64);
    if (change === "metadata") after.revisions.metadata = 4;
    if (change === "security") after.revisions.security = 4;
    if (change === "capability") after.revisions.capability = 1;
    if (change === "subject")
      after.applicationAccess.subjectId = "someone-else";
    if (change === "classify") delete after.functions[classificationRead];
    if (change === "create")
      delete after.functions["metadata.security-tag.create"];
    holdDirectory = true;
    rerender(
      <ModelAccessWorkspace
        {...props}
        app={
          change === "application"
            ? { ...app, applicationId: "different-model" }
            : app
        }
        catalog={after}
      />,
    );
    expect(input.isConnected).toBe(false);
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await act(async () => finishAdmission(operationAdmissionResponse()));
    expect(writes).toBe(0);
  },
);

it("does not reread classification just because planning data or the commit counter advances", async () => {
  const fetcher = vi.fn(async () => response(page(["Account"])));
  vi.stubGlobal("fetch", fetcher);
  const { rerender } = render(<ModelAccessWorkspace {...props} />);
  await screen.findByRole("button", { name: "Edit access for Account" });
  rerender(
    <ModelAccessWorkspace
      {...props}
      catalog={{
        ...catalog,
        revisions: { ...catalog.revisions, data: 20, commit: 25 },
      }}
    />,
  );
  await act(async () => {});
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([undefined, "invalid"])(
  "rejects a classification page without a valid current read context (%s)",
  async (readContext) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(page(["Account"], { readContext }))),
    );
    render(<ModelAccessWorkspace {...props} />);
    await screen.findByRole("alert");
    expect(
      screen.queryByRole("button", { name: "Edit access for Account" }),
    ).not.toBeInTheDocument();
  },
);
