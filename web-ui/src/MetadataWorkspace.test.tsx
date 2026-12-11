import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLayoutEffect, useState } from "react";
import { MetadataWorkspace } from "./MetadataWorkspace";
import * as layoutRequests from "./LayoutReplacementRequest";
import { ViewMemoryProvider } from "./view-memory";
import type { MetadataDestination } from "./metadata-navigation";
import type { ApplicationCatalog } from "./types";
import {
  metadataMutationResponse,
  installOperationAdmissionFixture,
} from "./test-setup";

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
const dimensions = [
  {
    dimension_id: "Account",
    name: "Accounts",
    model_role: "Account",
    status: "Active",
    short_description: "Measures in the model",
  },
  {
    dimension_id: "Entity",
    name: "Entities",
    model_role: "Entity",
    status: "Active",
  },
];
const members = [
  { member_id: "Revenue", name: "Revenue", status: "Active" },
  { member_id: "Costs", name: "Costs", status: "Active" },
];

const readFunctions = ["metadata.dimension.list", "metadata.member.list"];
function catalog(
  functions = [
    ...readFunctions,
    "metadata.dimension.create",
    "metadata.member.create",
    "metadata.dimension.rename",
    "metadata.member.rename",
  ],
): ApplicationCatalog {
  return {
    applicationAccess: {
      role: "Administrator",
      workspaceAdministrator: false,
      issuer: "https://issuer",
      subjectId: "administrator",
    },
    enabledCapabilities: [],
    functions: Object.fromEntries(functions.map((name) => [name, {}])),
    revisions: { metadata: 7, data: 1, policy: 1, security: 3, commit: 7 },
  };
}

type Call = {
  path: string;
  body: {
    program: { function: string; arguments: Record<string, any> };
    idempotencyKey?: string;
  };
  signal?: AbortSignal | null;
};
const response = (result: unknown) =>
  new Response(JSON.stringify({ result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

function installApi(
  handler?: (call: Call) => Response | Promise<Response> | undefined,
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = {
        path: String(input),
        body: JSON.parse(String(init?.body)),
        signal: init?.signal,
      };
      calls.push(call);
      const custom = handler?.(call);
      if (custom !== undefined) return custom;
      switch (call.body.program.function) {
        case "metadata.dimension.list":
          return response({
            rows: dimensions,
            nextAfterDimensionId: null,
            metadataRevision: 7,
          });
        case "metadata.member.list":
          return response({
            view: "basic",
            rows: members,
            nextAfterMemberId: null,
            metadataRevision: 7,
          });
        default:
          throw new Error(`Unexpected function: ${call.body.program.function}`);
      }
    }),
  );
  installOperationAdmissionFixture("2");
  return calls;
}

function props(destination: MetadataDestination = { section: "dimensions" }) {
  return {
    app,
    catalog: catalog(),
    ...destination,
    onNavigate: vi.fn(),
    hrefForDestination: (destination: MetadataDestination) =>
      `#/metadata/0?${new URLSearchParams({ metadataSection: destination.section, ...(destination.dimensionId ? { dimension: destination.dimensionId } : {}) })}`,

    onDimensionsChange: vi.fn(),
    onRequestTransition: vi.fn((action: () => void) => action()),
  };
}

it.each(["missing basic marker", "unexpected custom values"])(
  "refuses a member index with %s instead of retaining full-roster values",
  async (kind) => {
    const calls = installApi((call) => {
      if (call.body.program.function !== "metadata.member.list") return;
      return response({
        ...(kind === "unexpected custom values" ? { view: "basic" } : {}),
        rows: members.map((member) => ({
          ...member,
          ...(kind === "unexpected custom values"
            ? { custom_values: { Notes: "Full-roster value" } }
            : {}),
        })),
        metadataRevision: 7,
        nextAfterMemberId: null,
      });
    });
    render(
      <MetadataWorkspace
        {...props({ section: "members", dimensionId: "Account" })}
      />,
    );
    await screen.findByText(/member index could not be loaded/);
    expect(
      calls.find(
        (call) => call.body.program.function === "metadata.member.list",
      )?.body.program.arguments.view,
    ).toBe("basic");
    expect(screen.queryByText("Full-roster value")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("table", { name: "Member attribute grid" }),
    ).not.toBeInTheDocument();
  },
);

function setupAction(name: string, navigation?: HTMLElement) {
  const ui = navigation ? within(navigation) : screen;
  const toggle = ui.getByRole("button", { name: "Setup" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  return ui.getByRole("button", { name });
}

async function modelAction(name: string) {
  const toggle = await screen.findByRole("button", { name: "Model actions" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  const action = await screen.findByRole("button", { name });
  await waitFor(() => expect(action).toBeEnabled());
  return action;
}

it.each(["relationships", "tree"] as const)(
  "shares the basic %s roster and loads only displayed member values on entry",
  async (section) => {
    const held: Array<{
      resolve: (value: Response) => void;
      signal?: AbortSignal | null;
    }> = [];
    const calls = installApi((call) => {
      const { function: name, arguments: args } = call.body.program;
      if (name === "metadata.attribute-definition.list")
        return response({
          rows:
            args.scope === "Member"
              ? [
                  {
                    attribute_id: "Code",
                    display_name: "Code",
                    value_type: "Text",
                    validation_constraints: {},
                    status: "Active",
                    state_token: "c".repeat(64),
                  },
                ]
              : [],
          nextAfterAttributeId: null,
          metadataRevision: 7,
        });
      if (name !== "metadata.member.list") return;
      if (args.view === "basic")
        return response({
          dimensionId: "Account",
          rows: members,
          view: "basic",
          nextAfterMemberId: null,
          metadataRevision: 7,
        });
      return new Promise<Response>((resolve) =>
        held.push({ resolve, signal: call.signal }),
      );
    });
    const options = {
      ...props({ section, dimensionId: "Account" }),
      catalog: catalog([
        ...readFunctions,
        "metadata.attribute-definition.list",
      ]),
    };
    const { container, rerender } = render(<MetadataWorkspace {...options} />);
    await waitFor(() =>
      expect(container.querySelector(".metadata-page")).toHaveAttribute(
        "aria-busy",
        "false",
      ),
    );
    const reads = () =>
      calls.filter(
        (call) => call.body.program.function === "metadata.member.list",
      );
    expect(reads()).toHaveLength(1);
    expect(reads()[0].body.program.arguments).toEqual({
      dimension: "Account",
      limit: 500,
      expectedMetadataRevision: 7,
      view: "basic",
    });
    const header = screen.getByRole("region", {
      name: "Dimension workspace selector",
    });
    rerender(<MetadataWorkspace {...options} section="members" />);
    await waitFor(() => expect(held).toHaveLength(1));
    const table = screen.getByRole("table", { name: "Member attribute grid" });
    expect(table).toBeVisible();
    expect(table).toHaveAttribute("aria-busy", "true");
    expect(
      screen.getByRole("region", { name: "Dimension workspace selector" }),
    ).toBe(header);
    expect(
      within(header).getByRole("heading", { name: "Accounts", level: 1 }),
    ).toBeInTheDocument();
    expect(
      within(header).getByRole("button", { name: "Members" }),
    ).toHaveAttribute("aria-current", "page");
    expect(container.querySelector(".metadata-page")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    expect(reads()[1].body.program.arguments).toMatchObject({
      dimension: "Account",
      memberIds: ["Revenue", "Costs"],
      limit: 2,
      expectedMetadataRevision: 7,
    });
    expect(reads()[1].body.program.arguments).not.toHaveProperty("view");
    const values = () =>
      response({
        dimensionId: "Account",
        rows: members.map((member) => ({
          ...member,
          custom_values: { Code: "Original complete value" },
        })),
        nextAfterMemberId: null,
        metadataRevision: 7,
      });
    await act(async () => held[0].resolve(values()));
    await waitFor(() => expect(table).not.toHaveAttribute("aria-busy", "true"));
    expect(screen.getByLabelText("Code for Revenue")).toHaveTextContent(
      "Original complete value",
    );
    rerender(<MetadataWorkspace {...options} />);
    expect(held[0].signal?.aborted).toBe(true);
    expect(reads()).toHaveLength(2);
    rerender(<MetadataWorkspace {...options} section="members" />);
    await waitFor(() => expect(held).toHaveLength(2));
    expect(reads()).toHaveLength(3);
    expect(
      reads().filter((call) => call.body.program.arguments.view === "basic"),
    ).toHaveLength(1);
    await act(async () => held[1].resolve(values()));
    await waitFor(() =>
      expect(
        screen.getByRole("table", { name: "Member attribute grid" }),
      ).not.toHaveAttribute("aria-busy", "true"),
    );
    expect(screen.getByLabelText("Code for Revenue")).toHaveTextContent(
      "Original complete value",
    );
  },
);

it("keeps the basic projection, revision and signed continuation on every structural roster page", async () => {
  const pageToken = `1.${"a".repeat(64)}`;
  const calls = installApi(({ body }) => {
    if (body.program.function !== "metadata.member.list") return;
    const older = Boolean(body.program.arguments.afterMemberId);
    return response({
      rows: [members[older ? 0 : 1]],
      view: "basic",
      metadataRevision: 7,
      nextAfterMemberId: older ? null : "Costs",
      nextPageToken: older ? null : pageToken,
    });
  });
  const { container } = render(
    <MetadataWorkspace
      {...props({ section: "relationships", dimensionId: "Account" })}
    />,
  );
  await waitFor(() =>
    expect(container.querySelector(".metadata-page")).toHaveAttribute(
      "aria-busy",
      "false",
    ),
  );
  const reads = calls.filter(
    (call) => call.body.program.function === "metadata.member.list",
  );
  expect(reads).toHaveLength(2);
  expect(reads[0].body.program.arguments).toEqual({
    dimension: "Account",
    limit: 500,
    expectedMetadataRevision: 7,
    view: "basic",
  });
  expect(reads[1].body.program.arguments).toEqual({
    dimension: "Account",
    limit: 500,
    afterMemberId: "Costs",
    expectedMetadataRevision: 7,
    expectedPageToken: pageToken,
    view: "basic",
  });
});

it.each(["success", "failure"] as const)(
  "ignores a previous dimension basic roster's late %s after current members are ready",
  async (outcome) => {
    const pending: {
      call: Call;
      resolve: (value: Response) => void;
      reject: (reason: Error) => void;
    }[] = [];
    installApi((call) => {
      if (call.body.program.function === "metadata.member.list")
        return new Promise<Response>((resolve, reject) =>
          pending.push({ call, resolve, reject }),
        );
    });
    const options = props({ section: "tree", dimensionId: "Account" });
    const { rerender } = render(<MetadataWorkspace {...options} />);
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0].call.body.program.arguments.view).toBe("basic");
    rerender(
      <MetadataWorkspace {...options} section="members" dimensionId="Entity" />,
    );
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(pending[0].call.signal?.aborted).toBe(true);
    expect(pending[1].call.body.program.arguments).toMatchObject({
      dimension: "Entity",
      view: "basic",
    });
    await act(async () =>
      pending[1].resolve(
        response({
          view: "basic",
          rows: members,
          nextAfterMemberId: null,
          metadataRevision: 7,
        }),
      ),
    );
    expect(
      await screen.findByRole("table", { name: "Member attribute grid" }),
    ).toBeVisible();
    await act(async () => {
      if (outcome === "failure")
        pending[0].reject(new Error("Late discarded basic error"));
      else
        pending[0].resolve(
          response({
            rows: members,
            view: "basic",
            nextAfterMemberId: null,
            metadataRevision: 7,
          }),
        );
    });
    expect(
      screen.getByRole("table", { name: "Member attribute grid" }),
    ).toBeVisible();
    expect(screen.queryByText("Late discarded basic error")).toBeNull();
  },
);

it("waits for the parent roster before starting hierarchy reads after a view switch during refresh", async () => {
  let memberReads = 0;
  const waiting: Array<(value: Response) => void> = [];
  const calls = installApi((call) => {
    const fn = call.body.program.function;
    if (fn === "metadata.member.list" && ++memberReads > 1)
      return new Promise<Response>((resolve) => waiting.push(resolve));
    if (fn === "metadata.hierarchy.list")
      return response({
        rows: [],
        dimensionId: "Account",
        metadataRevision: 7,
        hasMore: false,
        nextAfterId: null,
      });
    if (fn === "metadata.relationship.list")
      return response({ rows: [], metadataRevision: 7, nextCursor: null });
  });
  const options = props({ section: "members", dimensionId: "Account" });
  options.catalog = catalog([
    ...readFunctions,
    "metadata.relationship.list",
    "metadata.hierarchy.list",
    "metadata.hierarchy.members.list",
  ]);
  const hierarchyReads = () =>
    calls.filter(
      (call) => call.body.program.function === "metadata.hierarchy.list",
    );
  const view = render(<MetadataWorkspace {...options} />);
  await waitFor(() => expect(hierarchyReads()).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(waiting).toHaveLength(1));
  view.rerender(<MetadataWorkspace {...options} section="tree" />);
  expect(waiting).toHaveLength(1);
  expect(hierarchyReads()).toHaveLength(1);
  await act(async () => {
    waiting[0](
      response({
        rows: members,
        metadataRevision: 7,
        nextAfterMemberId: null,
        view: "basic",
      }),
    );
  });
  await waitFor(() => expect(hierarchyReads()).toHaveLength(2));
  expect(
    hierarchyReads()[1].body.program.arguments.expectedMetadataRevision,
  ).toBe(7);
  expect(waiting).toHaveLength(1);
  expect(hierarchyReads()).toHaveLength(2);
});

it.each(
  (["members", "relationships", "tree"] as const).flatMap((section) =>
    (["pending", "failed"] as const).map((state) => ({ section, state })),
  ),
)(
  "retains one $state basic refresh across a view switch from $section",
  async ({ section, state }) => {
    let release!: (response: Response) => void;
    let reject!: (error: Error) => void;
    let oldSignal: AbortSignal | null | undefined;
    let memberReadCount = 0;
    const calls = installApi((call) => {
      if (call.body.program.function !== "metadata.member.list") return;
      memberReadCount++;
      if (memberReadCount === 2) {
        oldSignal = call.signal;
        return new Promise<Response>((resolve, fail) => {
          release = resolve;
          reject = fail;
        });
      }
      return response({
        view: "basic",
        rows: members.map((member) => ({
          ...member,
          name:
            memberReadCount >= 3 && member.member_id === "Revenue"
              ? "Current Revenue"
              : member.name,
        })),
        nextAfterMemberId: null,
        metadataRevision: 7,
      });
    });
    const options = props({ section, dimensionId: "Account" });
    const { container, rerender } = render(<MetadataWorkspace {...options} />);
    await waitFor(() =>
      expect(container.querySelector(".metadata-page")).toHaveAttribute(
        "aria-busy",
        "false",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(memberReadCount).toBe(2));
    if (state === "failed")
      await act(async () => reject(new Error("Member index refresh failed")));
    const next = section === "members" ? "relationships" : "members";
    rerender(<MetadataWorkspace {...options} section={next} />);
    expect(memberReadCount).toBe(2);
    expect(oldSignal?.aborted).toBe(false);
    if (state === "pending") {
      expect(container.querySelector(".metadata-page")).toHaveAttribute(
        "aria-busy",
        "true",
      );
      await act(async () =>
        release(
          response({
            view: "basic",
            rows: members,
            nextAfterMemberId: null,
            metadataRevision: 7,
          }),
        ),
      );
    } else {
      expect(
        await screen.findByText("Member index refresh failed"),
      ).toBeVisible();
      expect(
        document.querySelector(".metadata-workarea[inert]"),
      ).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(memberReadCount).toBe(3));
    }
    await waitFor(() =>
      expect(container.querySelector(".metadata-page")).toHaveAttribute(
        "aria-busy",
        "false",
      ),
    );
    rerender(<MetadataWorkspace {...options} section="members" />);
    expect(
      await screen.findByRole("table", { name: "Member attribute grid" }),
    ).toBeVisible();
    expect(memberReadCount).toBe(state === "pending" ? 2 : 3);
    expect(
      calls
        .filter((call) => call.body.program.function === "metadata.member.list")
        .every((call) => call.body.program.arguments.view === "basic"),
    ).toBe(true);
    if (state === "failed")
      expect(
        screen.getByText("Current Revenue", {
          selector: ".metadata-member-name",
        }),
      ).toBeVisible();
    expect(
      screen.queryByText("Member index refresh failed"),
    ).not.toBeInTheDocument();
  },
);

it("refreshes the verified catalogue before publishing a newer model snapshot", async () => {
  let revision = 7;
  let release: (() => void) | undefined;
  const calls = installApi(({ body }) => {
    if (body.program.function === "metadata.dimension.list")
      return response({
        rows: dimensions,
        nextAfterDimensionId: null,
        metadataRevision: revision,
      });
    if (body.program.function === "metadata.member.list")
      return response({
        view: "basic",
        rows: [
          {
            member_id: "Revenue",
            name: `Revenue ${revision}`,
            status: "Active",
          },
        ],
        nextAfterMemberId: null,
        metadataRevision: revision,
      });
    return undefined;
  });
  const changed = vi.fn();
  const refreshCatalog = vi.fn();
  function Owner() {
    const [current, setCurrent] = useState(catalog(readFunctions));
    return (
      <MetadataWorkspace
        {...props({ section: "members", dimensionId: "Account" })}
        catalog={current}
        onDimensionsChange={changed}
        onRefreshCatalog={(signal, background) => {
          refreshCatalog(signal, background);
          return new Promise<ApplicationCatalog>((resolve) => {
            release = () => {
              const next = {
                ...current,
                revisions: {
                  ...current.revisions,
                  metadata: revision,
                  commit: revision,
                },
              };
              setCurrent(next);
              resolve(next);
            };
          });
        }}
      />
    );
  }
  render(<Owner />);
  await screen.findByText("Revenue 7", { selector: ".metadata-member-name" });
  expect(refreshCatalog).not.toHaveBeenCalled();
  revision = 8;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(refreshCatalog).toHaveBeenCalledOnce());
  expect(refreshCatalog).toHaveBeenCalledWith(expect.any(AbortSignal), true);
  expect(changed).not.toHaveBeenCalledWith(dimensions, 8);
  expect(
    calls.filter(
      (call) =>
        call.body.program.function === "metadata.member.list" &&
        call.body.program.arguments.expectedMetadataRevision === 8,
    ),
  ).toHaveLength(0);
  await act(async () => release?.());
  await screen.findByText("Revenue 8", { selector: ".metadata-member-name" });
  expect(changed).toHaveBeenLastCalledWith(dimensions, 8);
  expect(refreshCatalog).toHaveBeenCalledOnce();
});

it.each(["matching", "changed authority", "missing member permission"])(
  "publishes a staged model only with its verified context: %s",
  async (outcome) => {
    let revision = 7;
    let dimensionsRead = 0;
    let release: (() => void) | undefined;
    let finishFallback: (() => void) | undefined;
    const token = (revision: number) => String(revision).repeat(64);
    const calls = installApi(({ body }) => {
      const name = body.program.function;
      if (name === "metadata.dimension.list") {
        dimensionsRead++;
        const result = {
          rows: dimensions,
          nextAfterDimensionId: null,
          metadataRevision: revision,
          readContext: token(revision),
        };
        if (dimensionsRead > 2)
          return new Promise<Response>((resolve) => {
            finishFallback = () => resolve(response(result));
          });
        return response(result);
      }
      if (name === "metadata.member.list")
        return response({
          view: "basic",
          rows: [
            {
              member_id: "Revenue",
              name: `Revenue ${revision}`,
              status: "Active",
            },
          ],
          nextAfterMemberId: null,
          metadataRevision: revision,
          readContext: token(revision),
        });
      return undefined;
    });
    const changed = vi.fn();
    const notifiedContext = vi.fn();
    const painted: boolean[] = [];
    function Owner() {
      const [current, setCurrent] = useState({
        ...catalog(readFunctions),
        metadataReadContext: token(7),
      });
      useLayoutEffect(() => {
        painted.push(
          Boolean(document.querySelector('[aria-label="Member List View"]')),
        );
      }, [current]);
      return (
        <MetadataWorkspace
          {...props({ section: "members", dimensionId: "Account" })}
          catalog={current}
          onDimensionsChange={(rows, revision) => {
            changed(rows, revision);
            notifiedContext(current.metadataReadContext, revision);
          }}
          onRefreshCatalog={(_signal, _background, onPublish) =>
            new Promise((resolve) => {
              release = () => {
                const next = {
                  ...current,
                  metadataReadContext:
                    outcome === "changed authority"
                      ? token(9)
                      : token(revision),
                  functions:
                    outcome === "missing member permission"
                      ? { "metadata.dimension.list": {} }
                      : current.functions,
                  revisions: {
                    ...current.revisions,
                    metadata: revision,
                    commit: revision,
                  },
                };
                setCurrent(next);
                onPublish?.(next);
                resolve(next);
              };
            })
          }
        />
      );
    }
    render(<Owner />);
    await screen.findByText("Revenue 7", { selector: ".metadata-member-name" });
    const original = screen.getByRole("group", { name: "Member List View" });
    revision = 8;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(release).toBeDefined());
    expect(screen.getByRole("group", { name: "Member List View" })).toBe(
      original,
    );
    expect(document.querySelector(".metadata-workarea[inert]")).not.toBeNull();
    expect(changed).not.toHaveBeenCalledWith(dimensions, 8);
    await act(async () => release?.());
    if (outcome === "matching") {
      await screen.findByText("Revenue 8", {
        selector: ".metadata-member-name",
      });
      expect(screen.getByRole("group", { name: "Member List View" })).toBe(
        original,
      );
      expect(painted.at(-1)).toBe(true);
      expect(notifiedContext).toHaveBeenLastCalledWith(token(8), 8);
      expect(notifiedContext).not.toHaveBeenCalledWith(token(7), 8);
      expect(document.querySelector(".metadata-workarea[inert]")).toBeNull();
      expect(dimensionsRead).toBe(2);
      expect(
        calls.filter(
          (call) => call.body.program.function === "metadata.member.list",
        ),
      ).toHaveLength(2);
      expect(changed).toHaveBeenLastCalledWith(dimensions, 8);
    } else {
      await waitFor(() => expect(finishFallback).toBeDefined());
      expect(
        screen.queryByText("Revenue 8", { selector: ".metadata-member-name" }),
      ).toBeNull();
      expect(
        screen.queryByText("Revenue 7", { selector: ".metadata-member-name" }),
      ).toBeNull();
      expect(painted.at(-1)).toBe(false);
      expect(changed).not.toHaveBeenCalledWith(dimensions, 8);
    }
  },
);

it("ends an inconsistent same-revision read with a visible error instead of indefinite loading", async () => {
  installApi(({ body }) =>
    body.program.function === "metadata.dimension.list"
      ? response({
          rows: dimensions,
          nextAfterDimensionId: null,
          metadataRevision: 7,
          readContext: "a".repeat(64),
        })
      : undefined,
  );
  const current = {
    ...catalog(readFunctions),
    metadataReadContext: "b".repeat(64),
  };
  const refresh = vi.fn(async () => current);
  render(
    <MetadataWorkspace
      {...props()}
      catalog={current}
      onRefreshCatalog={refresh}
    />,
  );
  await screen.findByText(
    "The model changed while its application context was being read. Refresh the model to try again.",
  );
  expect(
    screen.queryByText("Loading the current metadata snapshot…"),
  ).toBeNull();
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps the last model inactive when its new catalogue cannot be verified", async () => {
  let revision = 7;
  const changed = vi.fn();
  installApi(({ body }) =>
    body.program.function === "metadata.dimension.list"
      ? response({
          rows: dimensions,
          nextAfterDimensionId: null,
          metadataRevision: revision,
        })
      : undefined,
  );
  const refreshCatalog = vi.fn(async () => {
    throw new Error("Catalogue read unavailable");
  });
  render(
    <MetadataWorkspace
      {...props()}
      onDimensionsChange={changed}
      onRefreshCatalog={refreshCatalog}
    />,
  );
  await waitFor(() => expect(changed).toHaveBeenLastCalledWith(dimensions, 7));
  revision = 8;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Catalogue read unavailable");
  expect(changed).not.toHaveBeenCalledWith(dimensions, 8);
  expect(document.querySelector(".metadata-workarea[inert]")).not.toBeNull();
});

it("does not refresh the catalogue for a late metadata read from the previous dimension", async () => {
  let release: ((value: Response) => void) | undefined;
  let first = true;
  installApi(({ body }) => {
    if (body.program.function === "metadata.dimension.list" && first) {
      first = false;
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    }
    return undefined;
  });
  const options = props({ section: "members", dimensionId: "Account" });
  const refreshCatalog = vi.fn(async () => catalog(readFunctions));
  const view = render(
    <MetadataWorkspace {...options} onRefreshCatalog={refreshCatalog} />,
  );
  await waitFor(() => expect(release).toBeDefined());
  view.rerender(
    <MetadataWorkspace
      {...options}
      dimensionId="Entity"
      onRefreshCatalog={refreshCatalog}
    />,
  );
  await waitFor(() =>
    expect(options.onDimensionsChange).toHaveBeenLastCalledWith(dimensions, 7),
  );
  await act(async () =>
    release?.(
      response({
        rows: dimensions,
        nextAfterDimensionId: null,
        metadataRevision: 8,
      }),
    ),
  );
  expect(refreshCatalog).not.toHaveBeenCalled();
  expect(options.onDimensionsChange).not.toHaveBeenCalledWith(dimensions, 8);
});

it.each(["Account", "Entity"])(
  "carries the current %s dimension into Model access",
  async (dimensionId) => {
    installApi();
    const options = props({ section: "members", dimensionId });
    render(
      <MetadataWorkspace
        {...options}
        catalog={catalog([...readFunctions, "metadata.classification.list"])}
      />,
    );
    await screen.findByRole("heading", {
      name: dimensionId === "Account" ? "Accounts" : "Entities",
      level: 1,
    });
    fireEvent.click(await modelAction("Model access"));
    expect(options.onNavigate).toHaveBeenLastCalledWith({
      section: "access",
      dimensionId,
    });
  },
);

it("restores dimension filters and page on return while reading current records and isolating authority", async () => {
  let name = "Dimension";
  let metadata = 7;
  const calls = installApi(({ body }) =>
    body.program.function === "metadata.dimension.list"
      ? response({
          rows: Array.from({ length: 61 }, (_, i) => ({
            dimension_id: `Dim${i}`,
            name: `${name} ${i}`,
            model_role: "Custom",
            status: "Active",
          })),
          nextAfterDimensionId: null,
          metadataRevision: metadata,
        })
      : undefined,
  );
  const tree = (visible = true, policy = 1) => (
    <ViewMemoryProvider identity="owner">
      {visible && (
        <MetadataWorkspace
          {...props()}
          catalog={{
            ...catalog(),
            revisions: { ...catalog().revisions, policy, metadata },
          }}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(tree());
  await screen.findByRole("button", { name: /^Dimension 0/ });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find a dimension" }),
    { target: { value: "Dim" } },
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
    target: { value: "Active" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("51–61 of 61 dimensions")).toBeVisible();
  const before = calls.filter(
    (call) => call.body.program.function === "metadata.dimension.list",
  ).length;
  view.rerender(tree(false));
  name = "Renamed dimension";
  metadata = 8;
  view.rerender(tree());
  await screen.findByRole("button", {
    name: /^Renamed dimension 50/,
  });
  expect(screen.getByText("51–61 of 61 dimensions")).toBeVisible();
  expect(
    screen.getByRole("searchbox", { name: "Find a dimension" }),
  ).toHaveValue("Dim");
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
    "Active",
  );
  expect(
    calls.filter(
      (call) => call.body.program.function === "metadata.dimension.list",
    ),
  ).toHaveLength(before + 1);
  view.rerender(tree(true, 2));
  await screen.findByRole("searchbox", { name: "Find a dimension" });
  expect(
    screen.getByRole("searchbox", { name: "Find a dimension" }),
  ).toHaveValue("");
  expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("All");
  await screen.findByRole("button", {
    name: /^Renamed dimension 0/,
  });
  expect(screen.getByText("1–50 of 61 dimensions")).toBeVisible();
});

it("shows catalogue loading and neutral missing-function availability without inventing denial", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const view = render(<MetadataWorkspace {...props()} catalog={null} />);
  expect(
    screen.getByText("Checking metadata availability…"),
  ).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  view.rerender(<MetadataWorkspace {...props()} catalog={catalog([])} />);
  expect(
    screen.getByRole("heading", {
      name: "Metadata is not available in this application context",
    }),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(/permissions do not|to your role/),
  ).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

it("routes a member's parent link to the exact relationship and hierarchy without changing the member-name action", async () => {
  const calls = installApi(({ body }) => {
    const fn = body.program.function;
    const page = (rows: unknown[]) =>
      response({
        dimensionId: "Account",
        rows,
        metadataRevision: 7,
        hasMore: false,
        nextAfterId: null,
      });
    if (fn === "metadata.hierarchy.list")
      return page([
        {
          hierarchyId: "management",
          name: "Management",
          isDefault: true,
          membershipMode: "explicit",
          status: "Active",
          stateToken: "a".repeat(64),
          builtMetadataRevision: 7,
          current: true,
        },
      ]);
    if (fn === "metadata.hierarchy.members.list")
      return page(
        members.map((member) => ({
          memberId: member.member_id,
          status: "Active",
        })),
      );
    if (fn === "metadata.relationship.list")
      return response({
        hierarchyId: "management",
        rows: [
          {
            relationship_id: "cost-placement",
            hierarchy_id: "management",
            dimension_id: "Account",
            parent_member_id: "Revenue",
            child_member_id: "Costs",
            status: "Active",
          },
        ],
        nextCursor: null,
        metadataRevision: 7,
      });
  });
  const options = props({ section: "members", dimensionId: "Account" });
  render(
    <MetadataWorkspace
      {...options}
      catalog={catalog([
        ...readFunctions,
        "metadata.hierarchy.list",
        "metadata.hierarchy.members.list",
        "metadata.relationship.list",
      ])}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open placement of Costs under Revenue in Management",
    }),
  );
  expect(options.onNavigate).toHaveBeenLastCalledWith({
    section: "relationships",
    dimensionId: "Account",
    memberId: "Costs",
    relationshipId: "cost-placement",
    hierarchyId: "management",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Select member Costs (Costs)" }),
  );
  expect(options.onNavigate).toHaveBeenLastCalledWith(
    expect.objectContaining({ section: "members", memberId: "Costs" }),
  );
  expect(
    calls.some(
      (call) =>
        call.path === "/api/operation-admission" ||
        call.path === "/api/metadata-action",
    ),
  ).toBe(false);
});

it("rejects an old metadata projection after a same-app security change", async () => {
  let finish!: (value: Response) => void;
  let oldSignal: AbortSignal | null | undefined;
  let reads = 0;
  installApi((call) => {
    if (
      call.body.program.function === "metadata.dimension.list" &&
      ++reads === 1
    ) {
      oldSignal = call.signal;
      return new Promise<Response>((done) => {
        finish = done;
      });
    }
    if (call.body.program.function === "metadata.dimension.list")
      return response({
        rows: [{ ...dimensions[1], name: "Current dimension" }],
        nextAfterDimensionId: null,
        metadataRevision: 7,
      });
  });
  const initial = catalog();
  const view = render(<MetadataWorkspace {...props()} catalog={initial} />);
  await waitFor(() => expect(finish).toBeDefined());
  view.rerender(
    <MetadataWorkspace
      {...props()}
      catalog={{ ...initial, revisions: { ...initial.revisions, security: 4 } }}
    />,
  );
  expect(
    await screen.findByRole("button", {
      name: "Properties for Current dimension",
    }),
  ).toBeInTheDocument();
  expect(oldSignal?.aborted).toBe(true);
  await act(async () =>
    finish(
      response({
        rows: [{ ...dimensions[0], name: "Old private dimension" }],
        nextAfterDimensionId: null,
        metadataRevision: 7,
      }),
    ),
  );
  expect(screen.queryByText("Old private dimension")).not.toBeInTheDocument();
  expect(reads).toBe(2);
});

it.each(["Account", "Removed"])(
  "does not call dimension %s unavailable before its scoped read completes",
  async (dimensionId) => {
    let finish: (value: Response) => void = () => undefined;
    installApi((call) =>
      call.body.program.function === "metadata.dimension.list"
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : undefined,
    );
    render(
      <MetadataWorkspace {...props({ section: "members", dimensionId })} />,
    );
    expect(
      screen.getByRole("option", { name: `${dimensionId} · Loading…` }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Metadata dimension")).toBeDisabled();
    expect(
      screen.queryByRole("option", { name: "Dimension unavailable" }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "This dimension is unavailable" }),
    ).toBeNull();
    await act(async () =>
      finish(
        response({
          rows: dimensions,
          nextAfterDimensionId: null,
          metadataRevision: 7,
        }),
      ),
    );
    if (dimensionId === "Account") {
      await waitFor(() =>
        expect(screen.getByLabelText("Metadata dimension")).toBeEnabled(),
      );
      expect(
        screen.getByRole("option", { name: "Accounts (Account)" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("option", { name: "Dimension unavailable" }),
      ).toBeNull();
    } else {
      expect(
        await screen.findByRole("heading", {
          name: "This dimension is unavailable",
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("option", { name: "Dimension unavailable" }),
      ).toBeInTheDocument();
      expect(screen.getByLabelText("Metadata dimension")).toHaveValue(
        "Removed",
      );
    }
  },
);

it("distinguishes a failed dimension read from a confirmed unavailable dimension", async () => {
  installApi((call) => {
    if (call.body.program.function === "metadata.dimension.list")
      throw new Error("Read interrupted");
  });
  render(
    <MetadataWorkspace
      {...props({ section: "members", dimensionId: "Account" })}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Read interrupted",
  );
  expect(
    screen.getByRole("option", { name: "Unable to load dimensions" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("option", { name: "Dimension unavailable" }),
  ).toBeNull();
  expect(screen.getByLabelText("Metadata dimension")).toBeDisabled();
});

it("links metadata ancestors without retaining the selected member or dimension", async () => {
  installApi();
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  render(<MetadataWorkspace {...options} />);
  const trail = within(
    screen.getByRole("navigation", { name: "Model breadcrumb" }),
  );
  const dimension = await trail.findByRole("link", { name: "Accounts" });
  expect(trail.getByText("Members")).toHaveAttribute("aria-current", "page");
  fireEvent.click(dimension);
  expect(options.onNavigate).toHaveBeenLastCalledWith({
    section: "members",
    dimensionId: "Account",
  });
  fireEvent.click(trail.getByRole("link", { name: "Model" }));
  expect(options.onNavigate).toHaveBeenLastCalledWith({
    section: "dimensions",
  });
});

it("opens governed member-attribute authoring beside the member grid", async () => {
  installApi((call) =>
    call.body.program.function === "metadata.attribute-definition.list"
      ? response({
          rows: [],
          nextAfterAttributeId: null,
          metadataRevision: 7,
        })
      : undefined,
  );
  render(
    <MetadataWorkspace
      {...props({ section: "members", dimensionId: "Account" })}
      catalog={catalog([
        ...readFunctions,
        "metadata.attribute-definition.list",
        "metadata.attribute-definition.create",
      ])}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Manage attributes" }),
  );
  const tray = await screen.findByRole("complementary", {
    name: "Attribute setup",
  });
  expect(
    within(tray).getByRole("heading", { name: "Attributes" }),
  ).toBeVisible();
  expect(within(tray).getByLabelText("Attribute scope")).toHaveValue("Member");
  expect(
    screen.getByRole("table", { name: "Member attribute grid" }),
  ).toBeInTheDocument();
  fireEvent.click(
    within(tray).getByRole("button", { name: "Close attribute tray" }),
  );
  expect(
    screen.queryByRole("complementary", { name: "Attribute setup" }),
  ).toBeNull();
});

it("opens the requested member access after accepted selection and keeps it closed after cancellation", async () => {
  installApi(({ body }) =>
    body.program.function === "metadata.relationship.list"
      ? response({ rows: [], nextCursor: null, metadataRevision: 7 })
      : undefined,
  );
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  options.catalog = catalog([
    ...readFunctions,
    "metadata.relationship.list",
    "security.application.member-tags.read",
  ]);
  function GuardedWorkspace() {
    const [destination, setDestination] = useState<MetadataDestination>({
      section: "members",
      dimensionId: "Account",
      memberId: "Revenue",
    });
    const [pending, setPending] = useState<(() => void) | null>(null);
    return (
      <>
        <MetadataWorkspace
          {...options}
          {...destination}
          onNavigate={setDestination}
          onRequestTransition={(action) => setPending(() => action)}
        />
        {pending && (
          <div role="alertdialog">
            <button onClick={() => setPending(null)}>Keep editing</button>
            <button
              onClick={() => {
                pending();
                setPending(null);
              }}
            >
              Continue
            </button>
          </div>
        )}
      </>
    );
  }
  render(<GuardedWorkspace />);
  const grid = await screen.findByRole("table", {
    name: "Member attribute grid",
  });
  fireEvent.click(screen.getByText("Columns", { selector: "summary" }));
  fireEvent.click(screen.getByLabelText("Access tags"));
  const costs = within(grid).getByRole("row", { name: /Costs/ });
  fireEvent.click(
    within(costs).getByRole("button", { name: "Edit Security String" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(screen.getByRole("button", { name: "Member access" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(
    within(
      screen.getByRole("complementary", { name: "Member properties" }),
    ).getByRole("heading", { name: "Revenue" }),
  ).toBeInTheDocument();
  fireEvent.click(
    within(costs).getByRole("button", { name: "Edit Security String" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(
    await screen.findByRole("button", { name: "Member access" }),
  ).toHaveAttribute("aria-expanded", "true");
  expect(
    within(
      screen.getByRole("complementary", { name: "Member properties" }),
    ).getByRole("heading", { name: "Costs", level: 2 }),
  ).toBeInTheDocument();
});

it("opens a dimension directory without unrelated forms or member requests", async () => {
  const calls = installApi();
  const options = props();
  render(<MetadataWorkspace {...options} />);
  expect(
    await screen.findByRole("region", { name: "Dimensions grid" }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "Properties for Accounts" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { name: "Dimensions", level: 1 }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("table", { name: "Member attribute grid" }),
  ).toBeNull();
  expect(screen.queryByLabelText("Dimension display name")).toBeNull();
  expect(screen.queryByLabelText("Member display name")).toBeNull();
  expect(
    screen.queryByRole("complementary", { name: "New dimension editor" }),
  ).toBeNull();
  expect(calls.map((call) => call.body.program.function)).toEqual([
    "metadata.dimension.list",
  ]);
  expect(options.onDimensionsChange).toHaveBeenCalledWith(dimensions, 7);
});

it("separates member and dimension-property pages and pins the first member read", async () => {
  const calls = installApi();
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  const { rerender } = render(<MetadataWorkspace {...options} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Member display name")).toHaveValue("Revenue"),
  );
  expect(
    screen.getByRole("table", { name: "Member attribute grid" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("table", {
      name: "Relationship placement attribute grid",
    }),
  ).toBeNull();
  expect(screen.queryByLabelText("Dimension display name")).toBeNull();
  const memberRead = calls.find(
    (call) => call.body.program.function === "metadata.member.list",
  );
  expect(memberRead?.body.program.arguments).toEqual({
    dimension: "Account",
    limit: 500,
    expectedMetadataRevision: 7,
    view: "basic",
  });

  fireEvent.click(screen.getByRole("button", { name: "Back to members" }));
  expect(options.onNavigate).toHaveBeenCalledWith({
    section: "members",
    dimensionId: "Account",
    memberId: undefined,
  });
  rerender(
    <MetadataWorkspace {...options} section="settings" memberId={undefined} />,
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Dimension display name")).toHaveValue(
      "Accounts",
    ),
  );
  expect(screen.queryByLabelText("Member display name")).toBeNull();
  expect(
    screen.queryByRole("table", { name: "Member attribute grid" }),
  ).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Accounts", level: 1 }),
  ).toBeInTheDocument();
  expect(setupAction("Properties & access")).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("reopens an identity-scoped member draft without forcing it through the discard guard", async () => {
  installApi();
  const options = props({ section: "members", dimensionId: "Account" });
  render(<MetadataWorkspace {...options} />);

  fireEvent.click(
    await screen.findByRole("button", {
      name: "Select member Revenue (Revenue)",
    }),
  );

  expect(options.onNavigate).toHaveBeenCalledWith({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  expect(options.onRequestTransition).not.toHaveBeenCalled();
});

it("keeps the selected member after a governed mutation and explicit refresh", async () => {
  let revision = 7;
  let currentMembers = members;
  const calls = installApi((call) => {
    if (call.body.program.function === "metadata.dimension.list")
      return response({
        rows: dimensions,
        nextAfterDimensionId: null,
        metadataRevision: revision,
      });
    if (call.body.program.function === "metadata.member.list")
      return response({
        view: "basic",
        rows: currentMembers,
        nextAfterMemberId: null,
        metadataRevision: revision,
      });
    if (call.body.program.function === "metadata.member.rename") {
      currentMembers = members.map((member) =>
        member.member_id === call.body.program.arguments.memberId
          ? { ...member, name: call.body.program.arguments.name }
          : member,
      );
      revision = 8;
      return new Response(
        JSON.stringify({
          languageVersion: 2,
          function: "metadata.member.rename",
          result: {
            operationId: call.body.idempotencyKey,
            committedRevision: revision,
            changedCount: 1,
          },
        }),
      );
    }
  });
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  render(<MetadataWorkspace {...options} />);
  fireEvent.change(await screen.findByLabelText("Member display name"), {
    target: { value: "Revenue updated" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Rename member" }));
  const inspector = await screen.findByRole("complementary", {
    name: "Member properties",
  });
  await waitFor(
    () =>
      expect(
        within(inspector).getByRole("heading", { name: "Revenue updated" }),
      ).toBeInTheDocument(),
    {
      // This assertion spans admission, the governed effect, two revision-pinned
      // refresh reads, and React rendering. Keep the default one-second budget
      // elsewhere; an image build can legitimately need longer for this path.
      timeout: 4_000,
    },
  );
  expect(screen.getByLabelText("Metadata dimension")).toHaveValue("Account");
  expect(
    screen.getByRole("button", {
      name: "Select member Revenue updated (Revenue)",
    }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(options.onNavigate).not.toHaveBeenCalled();
  expect(
    calls.find(
      (call) => call.body.program.function === "metadata.member.rename",
    )?.body.program.arguments,
  ).toMatchObject({
    dimensionId: "Account",
    memberId: "Revenue",
    expectedMetadataRevision: 7,
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Member display name")).toHaveValue(
      "Revenue updated",
    ),
  );
  expect(
    screen.getByRole("button", {
      name: "Select member Revenue updated (Revenue)",
    }),
  ).toHaveAttribute("aria-pressed", "true");
});

it.each(["metadata", "application", "identity", "dimension"])(
  "does not let a completed member creation cancel the newer %s context snapshot",
  async (changedContext) => {
    let revision = 7;
    let finishCreate!: (value: Response) => void;
    let finishCurrent!: (value: Response) => void;
    const calls = installApi((call) => {
      if (call.body.program.function === "metadata.member.create")
        return new Promise<Response>((resolve) => {
          finishCreate = resolve;
        });
      if (
        call.body.program.function === "metadata.dimension.list" &&
        revision >= 8
      )
        return new Promise<Response>((resolve) => {
          finishCurrent = resolve;
        });
      if (call.body.program.function === "metadata.member.list")
        return response({
          view: "basic",
          rows:
            revision === 9
              ? [
                  ...members,
                  { member_id: "Margin", name: "Margin", status: "Active" },
                ]
              : members,
          nextAfterMemberId: null,
          metadataRevision: revision,
        });
    });
    const options = props({ section: "members", dimensionId: "Account" });
    const view = render(<MetadataWorkspace {...options} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "+ New member" }),
    );
    fireEvent.change(screen.getByLabelText("New member stable ID"), {
      target: { value: "Margin" },
    });
    fireEvent.change(screen.getByLabelText("New member name"), {
      target: { value: "Margin" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create member" }));
    await waitFor(() => expect(finishCreate).toBeTypeOf("function"));
    revision = 8;
    view.rerender(
      <MetadataWorkspace
        {...options}
        app={
          changedContext === "application"
            ? { ...app, applicationId: "other-model" }
            : app
        }
        dimensionId={changedContext === "dimension" ? "Entity" : "Account"}
        catalog={{
          ...options.catalog,
          applicationAccess:
            changedContext === "identity"
              ? {
                  ...options.catalog.applicationAccess,
                  subjectId: "another-user",
                }
              : options.catalog.applicationAccess,
          revisions: { ...options.catalog.revisions, metadata: 8, commit: 8 },
        }}
      />,
    );
    await waitFor(() => expect(finishCurrent).toBeTypeOf("function"));
    const currentRead = calls
      .filter(
        (call) => call.body.program.function === "metadata.dimension.list",
      )
      .at(-1)!;

    await act(async () =>
      finishCreate(
        metadataMutationResponse(
          calls.find(
            (call) => call.body.program.function === "metadata.member.create",
          )!.body,
          9,
        ),
      ),
    );
    expect(currentRead.signal?.aborted).toBe(false);
    expect(
      calls.filter(
        (call) => call.body.program.function === "metadata.dimension.list",
      ),
    ).toHaveLength(2);
    await act(async () =>
      finishCurrent(
        response({
          rows: dimensions,
          nextAfterDimensionId: null,
          metadataRevision: revision,
        }),
      ),
    );
    expect(
      await screen.findByRole("button", {
        name: "Select member Revenue (Revenue)",
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("status", { name: "Member creation result" }),
    ).not.toBeInTheDocument();
    if (changedContext === "metadata") {
      expect(
        await screen.findByRole("heading", {
          name: "Member creation awaiting confirmation",
        }),
      ).toBeVisible();
    } else {
      expect(
        screen.queryByRole("heading", {
          name: "Member creation awaiting confirmation",
        }),
      ).toBeNull();
    }
    expect(
      calls.filter(
        (call) => call.body.program.function === "metadata.member.create",
      ),
    ).toHaveLength(1);
  },
);

it("retains a failed-refresh grid for orientation but makes its editor workarea inert", async () => {
  let fail = false;
  installApi((call) => {
    if (fail && call.body.program.function === "metadata.dimension.list")
      throw new Error("Unavailable snapshot");
  });
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  render(<MetadataWorkspace {...options} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Member display name")).toHaveValue("Revenue"),
  );
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unavailable snapshot",
  );
  expect(screen.getByRole("button", { name: "+ New member" })).toBeDisabled();
  const editor = screen.getByLabelText("Member display name");
  expect(editor.closest(".metadata-workarea")).toHaveAttribute("inert");
  expect(editor).toHaveValue("Revenue");
});

it("requires a settled dimension read before reporting the selected dimension unavailable", async () => {
  const reads: ((result: Response) => void)[] = [];
  installApi((call) =>
    call.body.program.function === "metadata.dimension.list"
      ? new Promise<Response>((resolve) => reads.push(resolve))
      : undefined,
  );
  render(
    <MetadataWorkspace
      {...props({ section: "members", dimensionId: "Account" })}
    />,
  );

  const pending = async (readCount: number) => {
    await waitFor(() => expect(reads).toHaveLength(readCount));
    expect(
      screen.getByText("Loading the current metadata snapshot…"),
    ).toBeVisible();
    expect(
      screen.getByRole("option", { name: "Account · Loading…" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /^This dimension is/ }),
    ).toBeNull();
  };
  const fail = async (index: number) => {
    await act(async () =>
      reads[index](
        Response.json({ code: "METADATA_READ_INTERRUPTED" }, { status: 500 }),
      ),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The model could not be refreshed.",
    );
    expect(
      screen.getByRole("option", { name: "Unable to load dimensions" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /^This dimension is/ }),
    ).toBeNull();
  };
  const refresh = () =>
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const page = (rows: typeof dimensions) =>
    response({ rows, nextAfterDimensionId: null, metadataRevision: 7 });

  await pending(1);
  await fail(0);
  expect(screen.queryByText(/Your last view is retained/)).toBeNull();
  refresh();
  await pending(2);
  await act(async () => reads[1](page([dimensions[1]])));
  expect(
    await screen.findByRole("heading", {
      name: "This dimension is unavailable",
    }),
  ).toBeVisible();
  refresh();
  await pending(3);
  await fail(2);
  refresh();
  await pending(4);
  await act(async () => reads[3](page(dimensions)));
  expect(
    await screen.findByRole("button", {
      name: "Select member Revenue (Revenue)",
    }),
  ).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  [409, "METADATA_DIRECTORY_READ_AUTHORIZATION_STALE"],
  [403, "APPLICATION_GRANT_REQUIRED"],
] as const)("clears previous metadata after %s %s", async (status, code) => {
  let refuse = false;
  installApi((call) =>
    refuse && call.body.program.function === "metadata.member.list"
      ? Response.json({ code }, { status })
      : undefined,
  );
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  render(<MetadataWorkspace {...options} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Member display name")).toHaveValue("Revenue"),
  );
  refuse = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(code);
  expect(screen.queryByLabelText("Member display name")).toBeNull();
  expect(
    screen.queryByRole("table", { name: "Member attribute grid" }),
  ).toBeNull();
  expect(options.onDimensionsChange).toHaveBeenLastCalledWith([], null);

  refuse = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Member display name")).toHaveValue("Revenue"),
  );
  expect(options.onDimensionsChange).toHaveBeenLastCalledWith(dimensions, 7);
});

it("rejects members read against a different metadata revision", async () => {
  installApi((call) =>
    call.body.program.function === "metadata.member.list"
      ? response({
          view: "basic",
          rows: members,
          nextAfterMemberId: null,
          metadataRevision: 8,
        })
      : undefined,
  );
  render(
    <MetadataWorkspace
      {...props({
        section: "members",
        dimensionId: "Account",
        memberId: "Revenue",
      })}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Metadata changed while reading members",
  );
  expect(screen.queryByRole("button", { name: "+ New member" })).toBeNull();
  expect(screen.queryByLabelText("Member display name")).toBeNull();
  expect(
    screen.queryByRole("table", { name: "Member attribute grid" }),
  ).toBeNull();
});

it("ignores late member responses after changing the selected dimension", async () => {
  let releaseOld: (response: Response) => void = () => undefined;
  const calls = installApi((call) => {
    if (call.body.program.function !== "metadata.member.list") return;
    if (call.body.program.arguments.dimension === "Account")
      return new Promise<Response>((resolve) => {
        releaseOld = resolve;
      });
    return response({
      view: "basic",
      rows: [{ member_id: "Europe", name: "Europe entity", status: "Active" }],
      nextAfterMemberId: null,
      metadataRevision: 7,
    });
  });
  const options = props({ section: "members", dimensionId: "Account" });
  const { rerender } = render(<MetadataWorkspace {...options} />);
  await waitFor(() =>
    expect(
      calls.some((call) => call.body.program.arguments.dimension === "Account"),
    ).toBe(true),
  );
  rerender(<MetadataWorkspace {...options} dimensionId="Entity" />);
  expect(
    await screen.findByRole("button", {
      name: "Select member Europe entity (Europe)",
    }),
  ).toBeInTheDocument();
  await act(async () => {
    releaseOld(
      response({
        view: "basic",
        rows: members,
        nextAfterMemberId: null,
        metadataRevision: 7,
      }),
    );
  });
  expect(screen.getByLabelText("Metadata dimension")).toHaveValue("Entity");
  expect(
    screen.queryByRole("button", { name: "Select member Revenue (Revenue)" }),
  ).toBeNull();
  expect(
    calls.find((call) => call.body.program.arguments.dimension === "Account")
      ?.signal?.aborted,
  ).toBe(true);
  expect(options.onDimensionsChange).toHaveBeenCalledTimes(1);
});

it("commits the new dimension as loading before any passive refresh effect", async () => {
  let finishEntity: ((result: Response) => void) | undefined;
  installApi((call) => {
    if (
      call.body.program.function === "metadata.member.list" &&
      call.body.program.arguments.dimension === "Entity"
    )
      return new Promise<Response>((resolve) => {
        finishEntity = resolve;
      });
  });
  const options = props({ section: "members", dimensionId: "Account" });
  const routeCommits: { dimension: string; previousMember: boolean }[] = [];
  function Route({ dimensionId }: { dimensionId: string }) {
    useLayoutEffect(() => {
      routeCommits.push({
        dimension: (
          screen.getByLabelText("Metadata dimension") as HTMLSelectElement
        ).value,
        previousMember: Boolean(
          screen.queryByRole("button", {
            name: "Select member Revenue (Revenue)",
          }),
        ),
      });
    }, [dimensionId]);
    return <MetadataWorkspace {...options} dimensionId={dimensionId} />;
  }
  const view = render(<Route dimensionId="Account" />);
  expect(
    await screen.findByRole("button", {
      name: "Select member Revenue (Revenue)",
    }),
  ).toBeInTheDocument();
  view.rerender(<Route dimensionId="Entity" />);
  expect(routeCommits.at(-1)).toEqual({
    dimension: "Entity",
    previousMember: false,
  });
  expect(
    screen.getByText("Loading the current metadata snapshot…"),
  ).toBeVisible();
  await waitFor(() => expect(finishEntity).toBeTypeOf("function"));
  await act(async () => {
    finishEntity!(
      response({
        view: "basic",
        rows: [
          { member_id: "Europe", name: "Europe entity", status: "Active" },
        ],
        nextAfterMemberId: null,
        metadataRevision: 7,
      }),
    );
  });
  expect(
    await screen.findByRole("button", {
      name: "Select member Europe entity (Europe)",
    }),
  ).toBeVisible();
});

it("does not replace an unavailable explicit dimension with the first accessible one", async () => {
  const calls = installApi();
  render(
    <MetadataWorkspace
      {...props({ section: "members", dimensionId: "Removed" })}
    />,
  );
  expect(
    await screen.findByRole("heading", {
      name: "This dimension is unavailable",
    }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Metadata dimension")).toHaveValue("Removed");
  expect(screen.queryByRole("button", { name: "+ New member" })).toBeNull();
  expect(
    calls.some((call) => call.body.program.function === "metadata.member.list"),
  ).toBe(false);
});

it("delegates navigation and opening dimension creation to the supplied guards", async () => {
  installApi();
  const options = props();
  const transitions = vi.fn<(action: () => void) => void>();
  render(<MetadataWorkspace {...options} onRequestTransition={transitions} />);
  const properties = await screen.findByRole("button", {
    name: "Properties for Accounts",
  });
  fireEvent.click(properties);
  expect(options.onNavigate).toHaveBeenCalledWith({
    section: "settings",
    dimensionId: "Account",
    memberId: undefined,
  });
  fireEvent.click(screen.getByRole("button", { name: "+ New dimension" }));
  expect(transitions).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText("New dimension stable ID")).toBeNull();
  act(() => transitions.mock.calls[0][0]());
  expect(screen.getByLabelText("New dimension stable ID")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel dimension" }));
  expect(screen.queryByLabelText("New dimension stable ID")).toBeNull();
  expect(transitions).toHaveBeenCalledTimes(1);
});

it("routes a populated dimension draft to a read-only mapping and leaves Currency on the existing path", async () => {
  const source = {
    format: "openepm-populated-layout-source-v1",
    pins: {
      metadataRevision: 7,
      dataRevision: 1,
      policyRevision: 1,
      schemaEpoch: 1,
      sourceCommitRevision: 7,
    },
    complete: true,
    sourceAxes: [{ dimensionId: "Account", valueKind: "member" }],
    coordinateCount: 1,
    sourceCoordinates: [
      { sourceCoordinateId: 1, sourceMembers: { Account: "Revenue" } },
    ],
  };
  const sourceRead = "metadata.layout.populated.source.read";
  const previewRead = "metadata.layout.populated.preview";
  const calls = installApi((call) => {
    if (call.body.program.function === sourceRead) return response(source);
    if (call.body.program.function === previewRead)
      return new Response(JSON.stringify({ code: "STALE_LAYOUT_PINS" }), {
        status: 409,
      });
  });
  const currentCatalog = catalog([
    ...readFunctions,
    "metadata.dimension.create",
    sourceRead,
    previewRead,
  ]);
  currentCatalog.revisions.schemaEpoch = 1;
  render(<MetadataWorkspace {...props()} catalog={currentCatalog} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "+ New dimension" }),
  );
  await screen.findByRole("region", { name: "Populated layout review" });
  expect(screen.queryByRole("button", { name: "Create dimension" })).toBeNull();
  for (const [label, value] of [
    ["New dimension stable ID", "Channel"],
    ["New dimension name", "Channel"],
    ["Existing data member ID", "legacy"],
    ["Existing data member name", "Legacy channel"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(
    screen.getByRole("button", { name: "Preview mapping 1 coordinate" }),
  );
  await screen.findByText(
    "The model changed. Refresh the current layout and review the mapping again.",
  );
  expect(
    calls.find((call) => call.body.program.function === previewRead),
  ).toMatchObject({
    path: "/api/read",
    body: {
      program: {
        arguments: {
          expectedPins: source.pins,
          axisMapping: { Account: "Account" },
          coordinateMappings: [
            {
              sourceCoordinateId: 1,
              sourceMembers: { Account: "Revenue" },
              targetMembers: { Account: "Revenue", Channel: "legacy" },
            },
          ],
        },
      },
    },
  });
  expect(screen.queryByRole("button", { name: "Download mapping" })).toBeNull();
  expect(calls.every((call) => call.path === "/api/read")).toBe(true);
  fireEvent.change(screen.getByLabelText("New dimension model role"), {
    target: { value: "Currency" },
  });
  expect(
    screen.queryByRole("region", { name: "Populated layout review" }),
  ).toBeNull();
  expect(
    screen.getByRole("button", { name: "Create dimension" }),
  ).toBeEnabled();
});

it.each([null, "2000000000." + "b".repeat(64)])(
  "windows role-limited member grids while keeping paging context %s",
  async (pageToken) => {
    const manyMembers = Array.from({ length: 120 }, (_, index) => ({
      member_id: `M${String(index).padStart(3, "0")}`,
      name: `Member ${index}`,
      status: "Active",
    }));
    const calls = installApi((call) => {
      if (call.body.program.function !== "metadata.member.list") return;
      const next = Boolean(call.body.program.arguments.afterMemberId);
      return response({
        view: "basic",
        rows: next ? manyMembers.slice(100) : manyMembers.slice(0, 100),
        nextAfterMemberId: next ? null : "M099",
        metadataRevision: 7,
        ...(pageToken ? { nextPageToken: next ? null : pageToken } : {}),
      });
    });
    render(
      <MetadataWorkspace
        {...props({ section: "members", dimensionId: "Account" })}
        catalog={catalog(readFunctions)}
      />,
    );
    const grid = await screen.findByRole("table", {
      name: "Member attribute grid",
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Metadata dimension")).toBeEnabled(),
    );
    expect(within(grid).getAllByRole("row")).toHaveLength(51);
    expect(screen.queryByText("Member 50", { exact: true })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
    expect(await screen.findByText("Rows 51–100")).toBeInTheDocument();
    expect(screen.getByText("Member 50", { exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
    expect(await screen.findByText("Rows 101–120")).toBeInTheDocument();
    expect(screen.getByText("Member 119", { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next rows" })).toBeDisabled();
    expect(
      screen.queryByRole("table", {
        name: "Relationship placement attribute grid",
      }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "+ New member" })).toBeNull();
    expect(
      calls
        .filter((call) => call.body.program.function === "metadata.member.list")
        .map((call) => call.body.program.arguments),
    ).toEqual([
      {
        dimension: "Account",
        limit: 500,
        expectedMetadataRevision: 7,
        view: "basic",
      },
      {
        dimension: "Account",
        limit: 500,
        afterMemberId: "M099",
        view: "basic",
        expectedMetadataRevision: 7,
        ...(pageToken ? { expectedPageToken: pageToken } : {}),
      },
    ]);
  },
);

function DimensionNavigationFixture({
  currentApp = app,
  currentCatalog = catalog(),
  transition = (action: () => void) => action(),
}: {
  currentApp?: typeof app;
  currentCatalog?: ApplicationCatalog;
  transition?: (action: () => void) => void;
}) {
  const [destination, setDestination] = useState<MetadataDestination>({
    section: "members",
    dimensionId: "Account",
  });
  return (
    <>
      <button
        onClick={() =>
          setDestination({ section: "members", dimensionId: "Account" })
        }
      >
        Fixture members destination
      </button>
      <button onClick={() => setDestination({ section: "dimensions" })}>
        Fixture dimensions destination
      </button>
      <MetadataWorkspace
        {...props(destination)}
        app={currentApp}
        catalog={currentCatalog}
        onNavigate={setDestination}
        onRequestTransition={transition}
      />
    </>
  );
}

it("carries the approved Add dimension intent into the Dimensions route once", async () => {
  const calls = installApi();
  render(<DimensionNavigationFixture />);
  fireEvent.click(await modelAction("+ Add dimension"));
  await screen.findByLabelText("New dimension stable ID");
  expect(screen.queryByRole("button", { name: "+ Add dimension" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel dimension" }));
  expect(screen.queryByLabelText("New dimension stable ID")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Fixture members destination" }),
  );
  await modelAction("+ Add dimension");
  fireEvent.click(
    screen.getByRole("button", { name: "Fixture dimensions destination" }),
  );
  await screen.findByRole("button", { name: "+ New dimension" });
  expect(screen.queryByLabelText("New dimension stable ID")).toBeNull();
  expect(
    calls.every((call) => readFunctions.includes(call.body.program.function)),
  ).toBe(true);
});

it("does not install an Add dimension intent until the supplied navigation guard approves", async () => {
  installApi();
  const transitions = vi.fn<(action: () => void) => void>();
  render(<DimensionNavigationFixture transition={transitions} />);
  fireEvent.click(await modelAction("+ Add dimension"));
  expect(transitions).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText("New dimension stable ID")).toBeNull();
  expect(
    screen.getByRole("button", { name: "+ Add dimension" }),
  ).toBeInTheDocument();
  act(() => transitions.mock.calls[0][0]());
  await screen.findByLabelText("New dimension stable ID");
});

it.each(["application", "catalogue"])(
  "drops the inline creation row on a current %s change",
  async (kind) => {
    installApi();
    const currentCatalog = catalog();
    const view = render(
      <DimensionNavigationFixture currentCatalog={currentCatalog} />,
    );
    fireEvent.click(await modelAction("+ Add dimension"));
    await screen.findByLabelText("New dimension stable ID");
    view.rerender(
      <DimensionNavigationFixture
        currentApp={
          kind === "application" ? { ...app, applicationId: "other" } : app
        }
        currentCatalog={
          kind === "catalogue"
            ? {
                ...currentCatalog,
                revisions: { ...currentCatalog.revisions, policy: 2 },
              }
            : currentCatalog
        }
      />,
    );
    await waitFor(() =>
      expect(screen.queryByLabelText("New dimension stable ID")).toBeNull(),
    );
    await screen.findByRole("button", { name: "+ New dimension" });
  },
);

it("does not carry a pending Add dimension request across an application change", async () => {
  installApi();
  const navigate = vi.fn();
  const currentCatalog = catalog();
  const options = props({ section: "members", dimensionId: "Account" });
  const view = render(
    <MetadataWorkspace
      {...options}
      catalog={currentCatalog}
      onNavigate={navigate}
    />,
  );
  fireEvent.click(await modelAction("+ Add dimension"));
  expect(navigate).toHaveBeenCalledWith({ section: "dimensions" });
  view.rerender(
    <MetadataWorkspace
      {...options}
      section="dimensions"
      dimensionId={undefined}
      app={{ ...app, applicationId: "other" }}
      catalog={currentCatalog}
      onNavigate={navigate}
    />,
  );
  await screen.findByRole("button", { name: "+ New dimension" });
  expect(screen.queryByLabelText("New dimension stable ID")).toBeNull();
});

it("retains the exact shared placement through real Relationships and Tree route changes", async () => {
  const placementMembers = [
    { member_id: "BalanceSheet", name: "Balance Sheet", status: "Active" },
    { member_id: "CashFlow", name: "Cash Flow", status: "Active" },
    { member_id: "Cash", name: "Cash", status: "Active" },
  ];
  const placements = [
    {
      relationship_id: "balance-cash",
      dimension_id: "Account",
      name: "Balance cash",
      parent_member_id: "BalanceSheet",
      child_member_id: "Cash",
      status: "Active",
    },
    {
      relationship_id: "cashflow-cash",
      dimension_id: "Account",
      name: "Cashflow cash",
      parent_member_id: "CashFlow",
      child_member_id: "Cash",
      status: "Active",
    },
  ];
  const calls = installApi((call) => {
    if (call.body.program.function === "metadata.member.list")
      return response({
        view: "basic",
        rows: placementMembers,
        nextAfterMemberId: null,
        metadataRevision: 7,
      });
    if (call.body.program.function === "metadata.relationship.list")
      return response({
        rows: placements,
        nextCursor: null,
        metadataRevision: 7,
      });
  });
  const currentCatalog = catalog([
    ...readFunctions,
    "metadata.relationship.list",
    "metadata.relationship.rename",
    "metadata.relationship.status.set",
  ]);
  function RoutedWorkspace() {
    const [destination, setDestination] = useState<MetadataDestination>({
      section: "relationships",
      dimensionId: "Account",
      memberId: "Cash",
    });
    return (
      <MetadataWorkspace
        {...props(destination)}
        catalog={currentCatalog}
        onNavigate={setDestination}
      />
    );
  }
  render(<RoutedWorkspace />);
  const second = await screen.findByRole("button", {
    name: /^Select placement of .* — Cashflow cash$/,
  });
  fireEvent.click(second);
  const properties = () =>
    screen.getByLabelText("Selected metadata properties");
  await waitFor(() =>
    expect(properties()).toHaveTextContent("Cash under Cash Flow"),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Relationship display name")).toHaveValue(
      "Cashflow cash",
    ),
  );
  const views = screen.getByRole("navigation", {
    name: "Accounts metadata views",
  });
  fireEvent.click(within(views).getByRole("button", { name: "Tree" }));
  await screen.findByRole("treeitem", {
    name: "Select Cash in hierarchy under Cash Flow",
  });
  await waitFor(() =>
    expect(properties()).toHaveTextContent("Cash under Cash Flow"),
  );
  expect(screen.getByLabelText("Relationship")).toHaveValue("cashflow-cash");
  expect(
    screen.getByRole("treeitem", {
      name: "Select Cash in hierarchy under Cash Flow",
    }),
  ).toHaveAttribute("aria-selected", "true");
  expect(
    screen.getByRole("treeitem", {
      name: "Select Cash in hierarchy under Balance Sheet",
    }),
  ).not.toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(screen.getByLabelText("Metadata dimension")).toBeEnabled(),
  );
  expect(properties()).toHaveTextContent("Cash under Cash Flow");
  fireEvent.click(within(views).getByRole("button", { name: "Table" }));
  await screen.findByRole("button", {
    name: /^Select placement of .* — Cashflow cash$/,
  });
  await waitFor(() =>
    expect(properties()).toHaveTextContent("Cash under Cash Flow"),
  );
  await waitFor(() =>
    expect(screen.getByLabelText("Relationship display name")).toHaveValue(
      "Cashflow cash",
    ),
  );
  expect(calls.every((call) => call.path === "/api/read")).toBe(true);
});

it.each([false, true])(
  "focuses an explicitly selected member and returns to its filtered row (relationship reads: %s)",
  async (relationshipReads) => {
    installApi();
    function Routed() {
      const [d, setD] = useState<MetadataDestination>({
        section: "members",
        dimensionId: "Account",
      });
      const viewProps = props(d);
      if (relationshipReads)
        viewProps.catalog.functions["metadata.relationship.list"] = {};
      return <MetadataWorkspace {...viewProps} onNavigate={setD} />;
    }
    render(
      <ViewMemoryProvider identity="member-return-owner">
        <Routed />
      </ViewMemoryProvider>,
    );
    const origin = await screen.findByRole("button", {
      name: "Select member Revenue (Revenue)",
    });
    fireEvent.change(screen.getByLabelText("Search members"), {
      target: { value: "Revenue" },
    });
    fireEvent.click(origin);
    const inspector = await screen.findByRole("complementary", {
      name: "Member properties",
    });
    expect(
      within(inspector).getByRole("heading", { name: "Revenue", level: 2 }),
    ).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Member display name"), {
      target: { value: "Retained revenue name" },
    });
    const tabs = screen.getByRole("navigation", {
      name: "Accounts metadata views",
    });
    fireEvent.click(setupAction("Properties & access", tabs));
    await screen.findByLabelText("Dimension display name");
    fireEvent.click(
      within(
        screen.getByRole("navigation", { name: "Accounts metadata views" }),
      ).getByRole("button", { name: "Members" }),
    );
    await screen.findByLabelText("Member display name");
    const currentRow = await screen.findByRole("button", {
      name: "Select member Revenue (Revenue)",
    });
    expect(currentRow).not.toBe(origin);
    fireEvent.click(screen.getByRole("button", { name: "Back to members" }));
    expect(screen.getByLabelText("Search members")).toHaveValue("Revenue");
    await waitFor(() => expect(currentRow).toHaveFocus());
    fireEvent.click(currentRow);
    await waitFor(() =>
      expect(screen.getByLabelText("Member display name")).toHaveValue(
        "Retained revenue name",
      ),
    );
  },
);

function observeMemberList() {
  const observations: {
    element: Element;
    notify: () => void;
    disconnected: boolean;
  }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private observation?: (typeof observations)[number];
      constructor(private callback: () => void) {}
      observe(element: Element) {
        this.observation = {
          element,
          notify: this.callback,
          disconnected: false,
        };
        observations.push(this.observation);
      }
      disconnect() {
        if (this.observation) this.observation.disconnected = true;
      }
    },
  );
  return () => {
    const observation = observations.findLast((item) =>
      item.element.classList.contains("metadata-member-list"),
    );
    expect(observation).toBeDefined();
    return observation!;
  };
}

it.each([false, true])(
  "carries interrupted list focus into the visible member without disturbing drafts or other focus (relationship reads: %s)",
  async (relationshipReads) => {
    installApi();
    const observation = observeMemberList();
    function Routed() {
      const [d, setD] = useState<MetadataDestination>({
        section: "members",
        dimensionId: "Account",
      });
      const options = props(d);
      if (relationshipReads)
        options.catalog.functions["metadata.relationship.list"] = {};
      return (
        <>
          <button>Other task</button>
          <MetadataWorkspace {...options} onNavigate={setD} />
        </>
      );
    }
    render(<Routed />);
    const origin = await screen.findByRole("button", {
      name: "Select member Revenue (Revenue)",
    });
    const search = screen.getByLabelText("Search members");
    fireEvent.change(search, { target: { value: "Revenue" } });
    fireEvent.click(origin);
    const title = await screen.findByRole("heading", {
      name: "Revenue",
      level: 2,
    });
    const name = screen.getByLabelText("Member display name");
    fireEvent.change(name, { target: { value: "Unsaved revenue name" } });
    const list = observation().element as HTMLElement;
    act(() => {
      search.focus();
      list.style.display = "none";
      search.blur();
      observation().notify();
    });
    expect(title).toHaveFocus();
    expect(name).toHaveValue("Unsaved revenue name");
    for (const other of [
      screen.getByRole("button", { name: "Other task" }),
      name,
    ]) {
      act(() => {
        list.style.display = "block";
        observation().notify();
        search.focus();
        other.focus();
        list.style.display = "none";
        observation().notify();
      });
      expect(other).toHaveFocus();
    }
    list.style.display = "block";
    fireEvent.click(screen.getByRole("button", { name: "Back to members" }));
    expect(search).toHaveValue("Revenue");
    expect(origin).toHaveFocus();
  },
);

it("retains a deferred focus handoff across repeated size notifications and cancels it on selection change", async () => {
  installApi();
  const observation = observeMemberList();
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "Revenue",
  });
  const view = render(<MetadataWorkspace {...options} />);
  const title = await screen.findByRole("heading", {
    name: "Revenue",
    level: 2,
  });
  const search = screen.getByLabelText("Search members");
  const list = observation().element as HTMLElement;
  const workarea = list.closest(".metadata-workarea")!;
  const hideWhileReading = () => {
    list.style.display = "block";
    observation().notify();
    search.focus();
    workarea.setAttribute("inert", "");
    list.style.display = "none";
    search.blur();
    observation().notify();
    observation().notify();
  };
  act(hideWhileReading);
  expect(document.body).toHaveFocus();
  act(() => workarea.removeAttribute("inert"));
  await waitFor(() => expect(title).toHaveFocus());

  act(hideWhileReading);
  const obsolete = observation();
  view.rerender(<MetadataWorkspace {...options} memberId="Costs" />);
  await screen.findByRole("heading", { name: "Costs", level: 2 });
  expect(obsolete.disconnected).toBe(true);
  act(() => workarea.removeAttribute("inert"));
  await act(async () => {});
  expect(document.body).toHaveFocus();
  act(() => {
    list.style.display = "block";
    search.focus();
    list.style.display = "none";
    search.blur();
    obsolete.notify();
  });
  expect(document.body).toHaveFocus();
  act(() => observation().notify());
  expect(
    screen.getByRole("heading", { name: "Costs", level: 2 }),
  ).toHaveFocus();
});

it("keeps linked member access mounted when the member becomes readable, then explicitly opens its properties", async () => {
  let visible = false;
  let allowTransition = false;
  const guard = vi.fn((action: () => void) => {
    if (allowTransition) action();
  });
  const calls = installApi(({ body }) => {
    if (body.program.function === "metadata.member.list")
      return response({
        view: "basic",
        rows: visible
          ? [
              ...members,
              {
                member_id: "GrossMargin",
                name: "Gross margin",
                status: "Active",
              },
            ]
          : members,
        nextAfterMemberId: null,
        metadataRevision: 7,
      });
    if (body.program.function === "security.application.member-tags.read") {
      expect(body.program.arguments).toEqual({
        dimensionId: "Account",
        memberId: "GrossMargin",
      });
      return response({
        dimensionId: "Account",
        memberId: "GrossMargin",
        name: "Gross margin",
        status: "Active",
        readTags: [],
        writeTags: [],
        securityString: "read=;write=",
        metadataRevision: 7,
        securityRevision: 3,
      });
    }
  });
  const options = props({
    section: "members",
    dimensionId: "Account",
    memberId: "GrossMargin",
  });
  function Workspace() {
    const [destination, setDestination] = useState<MetadataDestination>({
      section: "members",
      dimensionId: "Account",
      memberId: "GrossMargin",
    });
    return (
      <MetadataWorkspace
        {...options}
        {...destination}
        onNavigate={setDestination}
        onRequestTransition={guard}
        catalog={catalog([
          ...readFunctions,
          "security.application.member-tags.read",
          "metadata.member.security-string.set",
        ])}
      />
    );
  }
  render(<Workspace />);
  await screen.findByRole("heading", { name: "Accounts", level: 1 });
  expect(
    screen.getByRole("navigation", { name: "Accounts metadata views" }),
  ).toBeVisible();
  await screen.findByRole("heading", { name: "Gross margin", level: 2 });
  const editor = (
    await screen.findByRole("button", { name: "Save access tags" })
  ).closest("article");
  expect(editor).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Open member properties" }),
  ).not.toBeInTheDocument();
  visible = true;
  allowTransition = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("button", { name: "Open member properties" });
  expect(
    screen.getByRole("button", { name: "Save access tags" }).closest("article"),
  ).toBe(editor);
  expect(editor).toBeVisible();
  allowTransition = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Open member properties" }),
  );
  expect(editor).toBeVisible();
  allowTransition = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Open member properties" }),
  );
  const properties = await screen.findByRole("complementary", {
    name: "Member properties",
  });
  expect(
    within(properties).getByRole("heading", { name: "Gross margin", level: 2 }),
  ).toHaveFocus();
  expect(editor).not.toBeInTheDocument();
  fireEvent.click(
    within(properties).getByRole("button", { name: "Back to members" }),
  );
  expect(
    await screen.findByRole("button", {
      name: "Select member Gross margin (GrossMargin)",
    }),
  ).toHaveFocus();
  expect(calls.some((call) => call.path === "/api/metadata-action")).toBe(
    false,
  );
});

it.each([
  "members",
  "relationships",
  "tree",
  "attributes",
  "security-tags",
  "settings",
] as const)(
  "switches dimension directly while retaining the %s view and current navigation contract",
  async (section) => {
    const calls = installApi();
    const options = props({ section, dimensionId: "Account" });
    render(<MetadataWorkspace {...options} />);
    await waitFor(() =>
      expect(screen.getByLabelText("Metadata dimension")).toBeEnabled(),
    );
    expect(screen.getByLabelText("Metadata dimension")).toHaveValue("Account");
    const context = screen.getByRole("region", {
      name: "Dimension workspace selector",
    });
    expect(within(context).getByLabelText("Metadata dimension")).toBeVisible();
    expect(within(context).queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("option", { name: "Accounts (Account)" }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Metadata dimension"), {
      target: { value: "Entity" },
    });
    expect(options.onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        section,
        dimensionId: "Entity",
        memberId: undefined,
      }),
    );
    fireEvent.click(await modelAction("All dimensions"));
    expect(options.onNavigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        section: "dimensions",
        dimensionId: "Account",
        memberId: undefined,
      }),
    );
    expect(calls.every((call) => call.path !== "/api/metadata-action")).toBe(
      true,
    );
    if (["attributes", "security-tags", "settings"].includes(section))
      expect(
        calls.some(
          (call) => call.body.program.function === "metadata.member.list",
        ),
      ).toBe(false);
  },
);

it("keeps refresh visible and model utilities in a named disclosure that closes after navigation", async () => {
  const calls = installApi();
  const options = props({ section: "members", dimensionId: "Account" });
  const view = render(<MetadataWorkspace {...options} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Metadata dimension")).toBeEnabled(),
  );
  const toggle = screen.getByRole("button", { name: "Model actions" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(
    screen.queryByRole("navigation", { name: "Model actions" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  fireEvent.click(toggle);
  const actions = screen.getByRole("navigation", { name: "Model actions" });
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(within(actions).queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(
    within(actions).getByRole("button", { name: "+ Add dimension" }),
  ).toBeEnabled();
  expect(
    within(actions).getByRole("button", { name: "All dimensions" }),
  ).toBeEnabled();
  view.rerender(<MetadataWorkspace {...options} section="settings" />);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Model actions" }),
    ).toHaveAttribute("aria-expanded", "false"),
  );
  expect(calls.every((call) => call.path !== "/api/metadata-action")).toBe(
    true,
  );
});

const productDimension = {
  dimension_id: "Product",
  name: "Products",
  model_role: "Custom",
  status: "Active",
};
async function submitProductDimension() {
  fireEvent.click(
    await screen.findByRole("button", { name: "+ New dimension" }),
  );
  fireEvent.change(screen.getByLabelText("New dimension stable ID"), {
    target: { value: "Product" },
  });
  fireEvent.change(screen.getByLabelText("New dimension name"), {
    target: { value: "Products" },
  });
  const submit = screen.getByRole("button", { name: "Create dimension" });
  submit.focus();
  fireEvent.click(submit);
}
function installDimensionCreation(
  options: {
    visible?: boolean;
    failRefresh?: boolean;
    defer?: (body: Call["body"]) => Promise<Response>;
  } = {},
) {
  let created = false;
  return installApi(({ body }) => {
    if (body.program.function === "metadata.dimension.create") {
      created = true;
      return options.defer?.(body) ?? metadataMutationResponse(body);
    }
    if (body.program.function === "metadata.dimension.list") {
      if (created && options.failRefresh)
        throw new Error("List read interrupted");
      return response({
        rows: [
          ...dimensions,
          ...(created && options.visible ? [productDimension] : []),
        ],
        nextAfterDimensionId: null,
        metadataRevision: created ? 8 : 7,
      });
    }
  });
}

it("keeps a created dimension outside the current filter and opens that exact dimension", async () => {
  installDimensionCreation({ visible: true });
  const options = props();
  render(<MetadataWorkspace {...options} />);
  fireEvent.change(
    await screen.findByPlaceholderText("Search name, ID or role…"),
    { target: { value: "Accounts" } },
  );
  await submitProductDimension();
  const result = await screen.findByRole("status", {
    name: "Dimension creation result",
  });
  expect(result).toHaveTextContent("Created ProductsProduct");
  await waitFor(() =>
    expect(result).toHaveTextContent("Not in the filtered list."),
  );
  expect(result).toHaveFocus();
  expect(
    screen.queryByRole("button", { name: "Properties for Products" }),
  ).toBeNull();
  fireEvent.click(
    within(result).getByRole("button", { name: "Open dimension" }),
  );
  expect(options.onNavigate).toHaveBeenCalledWith(
    expect.objectContaining({ section: "members", dimensionId: "Product" }),
  );
});

it.each(["write", "read", "none"])(
  "offers only the current %s access action for a created, hidden dimension",
  async (access) => {
    installDimensionCreation();
    const options = props();
    render(
      <MetadataWorkspace
        {...options}
        catalog={catalog([
          ...readFunctions,
          "metadata.dimension.create",
          ...(access !== "none"
            ? ["security.application.dimension-metadata-tags.read"]
            : []),
          ...(access === "write"
            ? ["metadata.dimension.security-string.set"]
            : []),
        ])}
      />,
    );
    await submitProductDimension();
    const result = await screen.findByRole("status", {
      name: "Dimension creation result",
    });
    await waitFor(() =>
      expect(result).toHaveTextContent(
        "Not visible in the current dimension list.",
      ),
    );
    expect(
      within(result).queryByRole("button", { name: "Open dimension" }),
    ).toBeNull();
    if (access === "none") {
      expect(within(result).getAllByRole("button")).toHaveLength(1);
    } else {
      fireEvent.click(
        within(result).getByRole("button", {
          name:
            access === "write"
              ? "Set dimension access"
              : "View dimension access",
        }),
      );
      expect(options.onNavigate).toHaveBeenCalledWith(
        expect.objectContaining({
          section: "settings",
          dimensionId: "Product",
        }),
      );
    }
  },
);

it("retains confirmed creation when refreshing the dimension list fails", async () => {
  installDimensionCreation({ failRefresh: true });
  render(<MetadataWorkspace {...props()} />);
  await submitProductDimension();
  const result = await screen.findByRole("status", {
    name: "Dimension creation result",
  });
  await waitFor(() =>
    expect(result).toHaveTextContent(
      "The dimension list could not be refreshed.",
    ),
  );
  expect(result).toHaveTextContent("Created Products");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "List read interrupted",
  );
  expect(screen.queryByText("Unable to create dimension")).toBeNull();
  fireEvent.click(within(result).getByRole("button", { name: "Dismiss" }));
  expect(
    screen.queryByRole("status", { name: "Dimension creation result" }),
  ).toBeNull();
});

it.each(["application", "identity"])(
  "does not publish a late creation result after changing %s",
  async (kind) => {
    let release!: (reply: Response) => void;
    installDimensionCreation({
      defer: (body) =>
        new Promise<Response>((resolve) => {
          release = () => resolve(metadataMutationResponse(body));
        }),
    });
    const options = props();
    const view = render(<MetadataWorkspace {...options} />);
    await submitProductDimension();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    view.rerender(
      <MetadataWorkspace
        {...options}
        app={kind === "application" ? { ...app, applicationId: "other" } : app}
        catalog={
          kind === "identity"
            ? {
                ...options.catalog,
                applicationAccess: {
                  ...options.catalog.applicationAccess,
                  subjectId: "other",
                },
              }
            : options.catalog
        }
      />,
    );
    await act(async () => release(response({ operationId: "created" })));
    expect(
      screen.queryByRole("status", { name: "Dimension creation result" }),
    ).toBeNull();
  },
);

it("keeps deliberate focus movement while dimension creation completes", async () => {
  let release!: (reply: Response) => void;
  installDimensionCreation({
    visible: true,
    defer: (body) =>
      new Promise<Response>((resolve) => {
        release = () => resolve(metadataMutationResponse(body));
      }),
  });
  render(
    <>
      <button>Independent action</button>
      <MetadataWorkspace {...props()} />
    </>,
  );
  await submitProductDimension();
  await waitFor(() => expect(release).toBeTypeOf("function"));
  const outside = screen.getByRole("button", { name: "Independent action" });
  outside.focus();
  await act(async () => release(response({ operationId: "created" })));
  await screen.findByRole("status", { name: "Dimension creation result" });
  expect(outside).toHaveFocus();
});

it("keeps direct dimension access and tag management in place until the user opens the newly visible dimension", async () => {
  let visible = false;
  let allowTransition = true;
  const transitions = vi.fn((action: () => void) => {
    if (allowTransition) action();
  });
  installApi(({ body }) => {
    if (body.program.function === "metadata.dimension.list")
      return response({
        rows: [...dimensions, ...(visible ? [productDimension] : [])],
        nextAfterDimensionId: null,
        metadataRevision: 7,
      });
    if (
      body.program.function ===
      "security.application.dimension-metadata-tags.read"
    ) {
      expect(body.program.arguments).toEqual({ dimensionId: "Product" });
      return response({
        dimensionId: "Product",
        name: "Products",
        status: "Active",
        readTags: [],
        writeTags: [],
        securityString: "read=;write=",
        metadataRevision: 7,
        securityRevision: 3,
      });
    }
    if (body.program.function === "metadata.security-tag.list")
      return response({ rows: [], nextAfterTagId: null, metadataRevision: 7 });
  });
  function Workspace() {
    const [destination, setDestination] = useState<MetadataDestination>({
      section: "settings",
      dimensionId: "Product",
    });
    return (
      <MetadataWorkspace
        {...props(destination)}
        {...destination}
        onNavigate={setDestination}
        onRequestTransition={transitions}
        catalog={catalog([
          ...readFunctions,
          "security.application.dimension-metadata-tags.read",
          "metadata.dimension.security-string.set",
          "metadata.security-tag.list",
          "metadata.security-tag.create",
        ])}
      />
    );
  }
  render(<Workspace />);
  await screen.findByRole("heading", { name: "Products", level: 2 });
  const editor = screen.getByRole("region", {
    name: "Linked metadata classification",
  });
  fireEvent.click(within(editor).getByRole("button", { name: "Manage tags" }));
  expect(
    await screen.findByText("New security tag", { exact: true }),
  ).toBeVisible();
  fireEvent.click(within(editor).getByRole("button", { name: "Access tags" }));
  const tagEditor = (
    await screen.findByRole("button", { name: "Save access tags" })
  ).closest("article");
  visible = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const open = await within(editor).findByRole("button", {
    name: "Open dimension",
  });
  expect(
    screen.getByRole("button", { name: "Save access tags" }).closest("article"),
  ).toBe(tagEditor);
  allowTransition = false;
  fireEvent.click(open);
  expect(editor).toBeVisible();
  allowTransition = true;
  fireEvent.click(open);
  expect(
    await screen.findByRole("searchbox", {
      name: "Search members",
    }),
  ).toBeVisible();
  expect(editor).not.toBeInTheDocument();
});

it("keeps one unresolved dimension creation visible and blocks a duplicate launcher across a refreshed snapshot", async () => {
  let attempts = 0;
  const calls = installDimensionCreation({
    defer: async (body) => {
      attempts++;
      if (attempts === 1) throw new TypeError("Committed response lost");
      return metadataMutationResponse(body);
    },
  });
  const options = props();
  options.catalog = {
    ...options.catalog,
    applicationAccess: {
      ...options.catalog.applicationAccess,
      authorizationModel: "group_assignments",
    },
  };
  const view = render(<MetadataWorkspace {...options} />);
  await submitProductDimension();
  await screen.findByRole("heading", {
    name: "Dimension creation awaiting confirmation",
  });
  expect(
    screen.getByRole("button", { name: "+ New dimension" }),
  ).toBeDisabled();
  view.rerender(
    <MetadataWorkspace
      {...options}
      catalog={{
        ...options.catalog,
        revisions: { ...options.catalog.revisions, metadata: 8 },
      }}
    />,
  );
  const retry = await screen.findByRole("button", {
    name: "Retry original dimension creation",
  });
  await waitFor(() => expect(retry).toBeEnabled());
  expect(
    screen.getByRole("button", { name: "+ New dimension" }),
  ).toBeDisabled();
  fireEvent.click(retry);
  expect(
    await screen.findByRole("status", { name: "Dimension creation result" }),
  ).toHaveTextContent("Products");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "+ New dimension" }),
    ).toBeEnabled(),
  );
  const writes = calls.filter(
    (call) => call.body.program.function === "metadata.dimension.create",
  );
  expect(writes).toHaveLength(2);
  expect(writes[1].body).toEqual(writes[0].body);
});

it("keeps a completed layout receipt interactive through a delayed or failed catalogue refresh", async () => {
  const id = "1".repeat(32),
    generation = "2".repeat(32),
    activation = "a".repeat(32);
  const pins = {
    metadataRevision: 7,
    dataRevision: 1,
    policyRevision: 1,
    schemaEpoch: 1,
    sourceCommitRevision: 7,
  };
  const certificate = {
    activationEligible: true,
    validationDigest: "5".repeat(64),
    pins,
  };
  let finishReplacement!: (value: Response) => void;
  let failCatalogue!: (reason: Error) => void;
  let dimensionReads = 0;
  const changedDimensions = [
    ...dimensions,
    {
      dimension_id: "Department",
      name: "Department",
      model_role: "Custom",
      status: "Active",
    },
  ];
  const calls = installApi(({ body }) => {
    const fn = body.program.function;
    if (fn === "metadata.dimension.list") {
      dimensionReads += 1;
      if (dimensionReads === 2)
        return new Promise<Response>((_resolve, reject) => {
          failCatalogue = reject;
        });
      return response({
        rows: dimensionReads > 2 ? changedDimensions : dimensions,
        nextAfterDimensionId: null,
        metadataRevision: dimensionReads > 2 ? 8 : 7,
      });
    }
    if (fn.endsWith("replace.read"))
      return new Promise<Response>((resolve) => {
        finishReplacement = resolve;
      });
    if (fn.endsWith("activate.read"))
      return response({
        activationId: activation,
        requestId: id,
        targetGenerationId: generation,
        status: "Activated",
        stateVersion: 1,
        targetSchemaEpoch: 2,
        sourceProjectionGeneration: 1,
        targetProjectionGeneration: 2,
        certificate,
        dependencyDecisions: [],
        errorCode: null,
        receipt: {
          activationId: activation,
          requestId: id,
          schemaEpoch: 2,
          projectionGeneration: 2,
          committedRevision: 8,
          historyPreserved: true,
          addedDimensionId: "Department",
        },
      });
  });
  const replacement = {
    busy: false,
    pending: false,
    closeRecorded: vi.fn(),
    recorded: {
      owner: "owner",
      acknowledgement: {
        requestId: id,
        targetGenerationId: generation,
        status: "Accepted",
      },
      details: {
        dimensionName: "Department",
        planDigest: "3".repeat(64),
        previewDigest: "4".repeat(64),
        coordinateCount: 3,
      },
    },
  } as unknown as ReturnType<typeof layoutRequests.useLayoutReplacementRequest>;
  vi.spyOn(layoutRequests, "useLayoutReplacementRequest").mockReturnValue(
    replacement,
  );
  const currentCatalog = catalog([
    ...readFunctions,
    "metadata.dimension.create",
    "metadata.layout.populated.replace.read",
    "metadata.layout.populated.activate.read",
    "metadata.layout.populated.activate.request",
  ]);
  render(<MetadataWorkspace {...props()} catalog={currentCatalog} />);
  await screen.findByRole("button", { name: "Accounts Account" });
  const close = screen.getByRole("button", { name: "Close request view" });
  close.focus();
  await act(async () =>
    finishReplacement(
      response({
        requestId: id,
        targetGenerationId: generation,
        status: "Validated",
        stateVersion: 1,
        planDigest: "3".repeat(64),
        previewDigest: "4".repeat(64),
        expectedCoordinateCount: 3,
        stagedCoordinateCount: 3,
        automaticProgressionSupported: true,
        errorCode: null,
        materialization: null,
        activationId: activation,
        pins,
        dependencyDecisions: [],
        certificate,
      }),
    ),
  );
  await waitFor(() => expect(dimensionReads).toBe(2));
  expect(screen.getByRole("heading", { name: "Model updated" })).toBeVisible();
  expect(close.closest("[inert]")).toBeNull();
  expect(close).toHaveFocus();
  await act(async () => failCatalogue(new Error("Catalogue read unavailable")));
  expect(
    await screen.findByText("The model could not be refreshed."),
  ).toBeVisible();
  expect(screen.getByRole("heading", { name: "Model updated" })).toBeVisible();
  expect(close.closest("[inert]")).toBeNull();
  expect(close).toHaveFocus();
  const retry = screen.getByRole("button", { name: "Refresh" });
  retry.focus();
  fireEvent.click(retry);
  expect(
    await screen.findByRole("button", { name: "Department Department" }),
  ).toBeVisible();
  expect(
    screen.queryByText("The model could not be refreshed."),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Model updated" })).toBeVisible();
  expect(retry).toHaveFocus();
  expect(dimensionReads).toBe(3);
  expect(calls.every((call) => call.path === "/api/read")).toBe(true);
});

it("offers direct hierarchy entry only with its required reads and preserves the original member entry", async () => {
  installApi();
  const options = props();
  const { rerender } = render(<MetadataWorkspace {...options} />);
  const member = await screen.findByRole("button", {
    name: "Accounts Account",
  });
  expect(
    screen.queryByRole("button", { name: "Hierarchy for Accounts" }),
  ).toBeNull();
  fireEvent.click(member);
  expect(options.onNavigate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      section: "members",
      dimensionId: "Account",
    }),
  );
  const withHierarchy = catalog([
    ...readFunctions,
    "metadata.relationship.list",
  ]);
  rerender(<MetadataWorkspace {...options} catalog={withHierarchy} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Hierarchy for Accounts" }),
  );
  expect(options.onNavigate).toHaveBeenLastCalledWith({
    section: "tree",
    dimensionId: "Account",
    memberId: undefined,
    relationshipId: undefined,
    hierarchyId: undefined,
  });
});

it("does not reuse a dimension caption across an identity boundary while new reads are pending", async () => {
  let reads = 0;
  let release: ((value: Response) => void) | undefined;
  installApi(({ body }) => {
    if (body.program.function !== "metadata.dimension.list") return;
    reads += 1;
    if (reads > 1)
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
  });
  const options = props({ section: "members", dimensionId: "Account" });
  const { rerender } = render(<MetadataWorkspace {...options} />);
  await screen.findByRole("table", { name: "Member attribute grid" });
  expect(
    screen.getByRole("heading", { name: "Accounts", level: 1 }),
  ).toBeInTheDocument();
  const next = catalog();
  next.applicationAccess = {
    ...next.applicationAccess,
    subjectId: "different-user",
  };
  rerender(<MetadataWorkspace {...options} catalog={next} />);
  await waitFor(() => expect(release).toBeTypeOf("function"));
  expect(
    screen.queryByRole("heading", { name: "Accounts", level: 1 }),
  ).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Account", level: 1 }),
  ).toBeInTheDocument();
  await act(async () =>
    release!(
      response({
        rows: dimensions.map((row) => ({
          ...row,
          name:
            row.dimension_id === "Account"
              ? "Current authorized accounts"
              : row.name,
        })),
        nextAfterDimensionId: null,
        metadataRevision: 7,
      }),
    ),
  );
  expect(
    await screen.findByRole("heading", {
      name: "Current authorized accounts",
      level: 1,
    }),
  ).toBeInTheDocument();
});

it("drops the remembered caption when the completed dimension read no longer contains its ID", async () => {
  let missing = false;
  installApi(({ body }) => {
    if (body.program.function === "metadata.dimension.list" && missing)
      return response({
        rows: [],
        nextAfterDimensionId: null,
        metadataRevision: 7,
      });
  });
  render(
    <MetadataWorkspace
      {...props({ section: "members", dimensionId: "Account" })}
    />,
  );
  await screen.findByRole("table", { name: "Member attribute grid" });
  expect(
    screen.getByRole("heading", { name: "Accounts", level: 1 }),
  ).toBeInTheDocument();
  missing = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("heading", { name: "This dimension is unavailable" });
  expect(
    screen.queryByRole("heading", { name: "Accounts", level: 1 }),
  ).toBeNull();
  expect(
    screen.getByRole("heading", { name: "Account", level: 1 }),
  ).toBeInTheDocument();
});

it("keeps lifted attribute authoring subject to the canvas read-error gate and restores it only after a successful refresh", async () => {
  let fail = false;
  const calls = installApi(({ body }) => {
    if (body.program.function === "metadata.dimension.list" && fail)
      throw new Error("Current model read failed");
    if (body.program.function === "metadata.attribute-definition.list")
      return response({
        rows: [],
        nextAfterAttributeId: null,
        metadataRevision: 7,
      });
  });
  render(
    <MetadataWorkspace
      {...props({ section: "members", dimensionId: "Account" })}
      catalog={catalog([
        ...readFunctions,
        "metadata.attribute-definition.list",
        "metadata.attribute-definition.create",
      ])}
    />,
  );
  const add = await screen.findByRole("button", { name: "Manage attributes" });
  await waitFor(() => expect(add).toBeEnabled());
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Current model read failed");
  expect(add).toBeDisabled();
  fireEvent.click(add);
  expect(
    screen.queryByRole("complementary", { name: "Attribute setup" }),
  ).toBeNull();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(add).toBeEnabled());
  fireEvent.click(add);
  expect(
    await screen.findByRole("complementary", { name: "Attribute setup" }),
  ).toBeVisible();
  expect(calls.every((call) => call.path !== "/api/metadata-action")).toBe(
    true,
  );
});
