import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Profiler } from "react";
import { Analyze } from "./Analyze";
import type { ApplicationCatalog } from "./types";

afterEach(() => vi.unstubAllGlobals());
type Call = {
  function: string;
  arguments: Record<string, any>;
  applicationId: string;
  signal?: AbortSignal;
};
const result = (value: unknown) =>
  new Response(JSON.stringify({ result: value }));
const denied = () =>
  new Response(JSON.stringify({ code: "OLD_READ_DENIED" }), { status: 403 });
const members = (label: string) =>
  result({
    rows: [{ member_id: label, name: label, status: "Active" }],
    metadataRevision: 1,
    nextAfterMemberId: null,
  });
const defer = () => {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function setup(
  handler?: (call: Call) => Response | Promise<Response> | undefined,
  onCommit?: () => void,
  semantics: "stored" | "own" = "stored",
) {
  const calls: Call[] = [];
  let app = {
    workspaceId: "w",
    applicationId: "a",
    name: "Model",
    status: "Active",
  };
  let subject = "actor-one";
  let catalog: ApplicationCatalog = {
    applicationAccess: {
      issuer: "issuer",
      subjectId: subject,
      role: "Editor",
      workspaceAdministrator: false,
    },
    functions: Object.fromEntries(
      [
        "metadata.dimension.list",
        "metadata.member.list",
        "facts.cube.scan",
        ...(semantics === "own" ? ["facts.cube.resolved.read"] : []),
      ].map((name) => [name, {}]),
    ),
    enabledCapabilities: [],
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const body = JSON.parse(String(init.body));
      const call = {
        ...body.program,
        applicationId: body.applicationId,
        signal: init.signal,
      } as Call;
      calls.push(call);
      const custom = handler?.(call);
      if (custom !== undefined) return custom;
      if (call.function === "metadata.dimension.list")
        return result({
          rows: ["Account", "Period", "Scenario", "Region"].map((id) => ({
            dimension_id: id,
            name: id === "Region" ? "Region taxonomy" : id,
            model_role: id === "Region" ? "Custom" : id,
            status: "Active",
          })),
          metadataRevision: 1,
          nextAfterDimensionId: null,
        });
      if (call.function === "metadata.member.list")
        return result({
          rows: ["Default", "Manual"].map((prefix) => ({
            member_id: `${prefix}-${call.arguments.dimension}`,
            name: `${prefix} ${call.arguments.dimension}`,
            status: "Active",
          })),
          metadataRevision: 1,
          nextAfterMemberId: null,
        });
      throw new Error(`Unexpected function ${call.function}`);
    }),
  );
  const element = () => {
    const analyze = (
      <Analyze app={app} catalog={catalog} index={0} subject={subject} />
    );
    return onCommit ? (
      <Profiler id="grid-context-readiness" onRender={onCommit}>
        {analyze}
      </Profiler>
    ) : (
      analyze
    );
  };
  const view = render(element());
  await waitFor(() =>
    expect(
      calls.some((call) => call.function === "metadata.dimension.list"),
    ).toBe(true),
  );
  async function switchContext(kind: "application" | "identity" | "grant") {
    if (kind === "application") app = { ...app, applicationId: "b" };
    if (kind === "identity") {
      subject = "actor-two";
      catalog = {
        ...catalog,
        applicationAccess: { ...catalog.applicationAccess, subjectId: subject },
      };
    }
    if (kind === "grant")
      catalog = {
        ...catalog,
        revisions: { ...catalog.revisions, security: 2 },
      };
    view.rerender(element());
    await act(async () => undefined);
  }
  return { calls, view, switchContext };
}
const changes = ["application", "identity", "grant"] as const;
const outcomes = ["success", "denial"] as const;

it.each(["stored", "own"] as const)(
  "describes the broad %s POV without choosing a member or inferring scope from returned rows",
  async (semantics) => {
    const pending = defer();
    const { calls } = await setup(
      (call) =>
        call.function.startsWith("facts.") ? pending.promise : undefined,
      undefined,
      semantics,
    );
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await within(screen.getByLabelText("Rows")).findByRole("option", {
      name: "Account",
    });
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Account" },
    });
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "Period" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.function.startsWith("facts.")),
      ).toHaveLength(1),
    );
    const read = calls.find((call) => call.function.startsWith("facts."))!;
    if (semantics === "stored") expect(read.arguments.members).toEqual({});
    else
      expect(
        read.arguments.selection.dimensions.find(
          (d: any) => d.dimensionId === "Scenario",
        ),
      ).toEqual({
        dimensionId: "Scenario",
        include: {
          kind: "members",
          memberIds: ["Default-Scenario", "Manual-Scenario"],
        },
        exclude: null,
      });
    const label = semantics === "stored" ? "All members" : "All active members";
    expect(
      screen.getByRole("button", { name: `Scenario ${label}, point of view` }),
    ).toBeVisible();
    // One visible coordinate must not be mistaken for a one-member filter.
    await act(async () =>
      pending.resolve(
        semantics === "stored"
          ? currentGridPage("42.00000000")
          : result({
              rows: [
                {
                  members: {
                    Account: "Default-Account",
                    Period: "Default-Period",
                    Scenario: "Default-Scenario",
                    Region: "Default-Region",
                  },
                  present: true,
                  value: "42.00000000",
                  resultUnit: "numeric",
                  origin: "input",
                  currentness: "current",
                  resultStateToken: null,
                  lineage: [],
                },
              ],
              snapshot: { commitRevision: 1 },
              stages: [],
              presentation: {
                pageSize: 100,
                suppression: { missing: false, zero: false },
                rowCount: 1,
                memberOrder: {},
              },
            }),
      ),
    );
    await screen.findByRole("button", { name: /\. 42\.00000000$/ });
    expect(
      screen.getByRole("button", { name: `Scenario ${label}, point of view` }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: "Scenario Default Scenario, point of view",
      }),
    ).not.toBeInTheDocument();
  },
);

it("offers only current fact axes in the Grid layout", async () => {
  await setup((call) =>
    call.function === "metadata.dimension.list"
      ? result({
          rows: [
            {
              dimension_id: "Account",
              name: "Account",
              model_role: "Account",
              status: "Active",
            },
            {
              dimension_id: "Period",
              name: "Period",
              model_role: "Period",
              status: "Active",
            },
            {
              dimension_id: "Region",
              name: "Region",
              model_role: "Custom",
              status: "Active",
            },
            {
              dimension_id: "QuoteCurrency",
              name: "Quote currency",
              model_role: "Currency",
              status: "Active",
            },
            {
              dimension_id: "FormerChannel",
              name: "Former channel",
              model_role: "Custom",
              status: "Inactive",
            },
          ],
          metadataRevision: 1,
          nextAfterDimensionId: null,
        })
      : undefined,
  );
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  const rows = within(screen.getByRole("combobox", { name: "Rows" }));
  expect(
    await rows.findByRole("option", { name: "Region" }),
  ).toBeInTheDocument();
  expect(rows.queryByRole("option", { name: "Quote currency" })).toBeNull();
  expect(rows.queryByRole("option", { name: "Former channel" })).toBeNull();
});

it.each(
  [...changes, "axes" as const].flatMap((change) =>
    outcomes.map((outcome) => [change, outcome] as const),
  ),
)(
  "commits a layout suggestion atomically and ignores %s change / late %s",
  async (change, outcome) => {
    const old = defer();
    let memberReads = 0;
    const { calls, switchContext } = await setup((call) =>
      call.function === "metadata.member.list"
        ? ++memberReads === 1
          ? old.promise
          : members("Current member")
        : undefined,
    );
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Suggest layout" }),
      ).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Region" },
    });
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "Account" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    await waitFor(() => expect(memberReads).toBe(1));
    expect(screen.getByLabelText("Rows")).toHaveValue("Region");
    expect(screen.getByLabelText("Columns")).toHaveValue("Account");
    if (change === "axes") {
      fireEvent.change(screen.getByLabelText("Rows"), {
        target: { value: "Scenario" },
      });
      fireEvent.change(screen.getByLabelText("Rows"), {
        target: { value: "Region" },
      });
    } else await switchContext(change);
    expect(
      calls.find((call) => call.function === "metadata.member.list")?.signal
        ?.aborted,
    ).toBe(true);
    await act(async () =>
      old.resolve(
        outcome === "success" ? members("Old private member") : denied(),
      ),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Old private member")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Rows")).toHaveValue(
      change === "application" ? "" : "Region",
    );
    expect(screen.getByLabelText("Columns")).toHaveValue(
      change === "application" ? "" : "Account",
    );
    expect(memberReads).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Rows")).toHaveValue("Account"),
    );
    expect(screen.getByLabelText("Columns")).toHaveValue("Period");
    expect(
      screen.getByRole("button", { name: /^Region taxonomy .*point of view$/ }),
    ).toHaveTextContent("Current member");
  },
);

it.each(outcomes)(
  "a manual POV choice cancels the awaited layout suggestion's %s",
  async (outcome) => {
    const old = defer();
    await setup((call) =>
      call.function === "metadata.member.list" &&
      call.arguments.dimension === "Region"
        ? old.promise
        : undefined,
    );
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Suggest layout" }),
      ).toBeEnabled(),
    );
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Account" },
    });
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "Period" },
    });
    const choosePov = async (label: string) => {
      fireEvent.click(
        screen.getByRole("button", { name: /^Scenario .*point of view$/ }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Choose one Scenario member",
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: new RegExp(label) }),
      );

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Apply selection" }),
      );
    };
    await choosePov("Default Scenario");
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    await choosePov("Manual Scenario");
    await act(async () =>
      old.resolve(outcome === "success" ? members("Old region") : denied()),
    );
    expect(
      screen.getByRole("button", { name: /^Scenario .*point of view$/ }),
    ).toHaveTextContent("Manual Scenario");
    expect(
      screen.getByRole("button", { name: /^Region taxonomy .*point of view$/ }),
    ).toHaveTextContent("All members");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

it.each(["deferred", "immediate"] as const)(
  "preserves a %s grid read dispatched from the first enabled button after layout suggestion commits",
  async (delivery) => {
    const pending = defer();
    const NativeAbortController = globalThis.AbortController;
    const created: AbortController[] = [];
    vi.stubGlobal(
      "AbortController",
      class extends NativeAbortController {
        constructor() {
          super();
          created.push(this);
        }
      },
    );
    let clicked = false;
    let gridController: AbortController | undefined;
    const { calls } = await setup(
      (call) =>
        call.function === "facts.cube.scan"
          ? delivery === "deferred"
            ? pending.promise
            : currentGridPage("0.00000000")
          : undefined,
      () => {
        if (clicked) return;
        const rows = screen.queryByLabelText(
          "Rows",
        ) as HTMLSelectElement | null;
        const columns = screen.queryByLabelText(
          "Columns",
        ) as HTMLSelectElement | null;
        const button = screen.queryByRole("button", {
          name: "Apply layout",
        }) as HTMLButtonElement | null;
        if (
          rows?.value !== "Account" ||
          columns?.value !== "Period" ||
          !button ||
          button.disabled
        )
          return;
        clicked = true;
        button.click();
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Suggest layout" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    await waitFor(() => expect(clicked).toBe(true));
    // Applying the layout queues its read after the drawer closes.
    await waitFor(() =>
      expect(calls.some((call) => call.function === "facts.cube.scan")).toBe(
        true,
      ),
    );
    gridController = created.find(
      (controller) =>
        controller.signal ===
        calls.find((call) => call.function === "facts.cube.scan")?.signal,
    );
    expect(gridController).toBeDefined();
    expect(gridController!.signal.aborted).toBe(false);
    const axisMemberReads = calls.filter(
      (call) =>
        call.function === "metadata.member.list" &&
        ["Account", "Period"].includes(String(call.arguments.dimension)),
    );
    expect(axisMemberReads).toHaveLength(2);
    for (const memberRead of axisMemberReads)
      expect(memberRead.signal).toBe(gridController!.signal);
    await waitFor(() =>
      expect(
        calls.filter((call) => call.function === "facts.cube.scan"),
      ).toHaveLength(1),
    );
    if (delivery === "deferred") {
      expect(
        screen.getByRole("button", { name: "Refreshing…" }),
      ).toBeDisabled();
      await act(async () => pending.resolve(currentGridPage("0.00000000")));
    }
    await screen.findByRole("button", {
      name: "Account Default-Account, Period Default-Period, Region Default-Region, Scenario Default-Scenario. 0.00000000",
    });
    expect(
      screen.getByRole("button", {
        name: "Account Default-Account, Period Default-Period, Region Default-Region, Scenario Default-Scenario. 0.00000000",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh data" })).toBeEnabled();
    expect(gridController!.signal.aborted).toBe(false);
  },
);

it("preserves a suggestion dispatched from the first enabled button after metadata discovery commits", async () => {
  const metadata = defer();
  const pendingMember = defer();
  let clicked = false;
  const { calls } = await setup(
    (call) => {
      if (call.function === "metadata.dimension.list") return metadata.promise;
      if (
        call.function === "metadata.member.list" &&
        call.arguments.dimension === "Scenario"
      )
        return pendingMember.promise;
    },
    () => {
      if (clicked) return;
      const button = screen.queryByRole("button", {
        name: "Suggest layout",
      }) as HTMLButtonElement | null;
      if (!button || button.disabled) return;
      clicked = true;
      button.click();
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  await act(async () =>
    metadata.resolve(
      result({
        rows: ["Account", "Period", "Scenario"].map((id) => ({
          dimension_id: id,
          name: id,
          model_role: id,
          status: "Active",
        })),
        metadataRevision: 1,
        nextAfterDimensionId: null,
      }),
    ),
  );
  expect(clicked).toBe(true);
  const memberRead = calls.find(
    (call) => call.function === "metadata.member.list",
  )!;
  expect(memberRead).toBeDefined();
  expect(memberRead.signal?.aborted).toBe(false);
  expect(screen.getByRole("button", { name: "Suggest layout" })).toBeDisabled();
  await act(async () => pendingMember.resolve(members("Default-Scenario")));
  expect(screen.getByLabelText("Rows")).toHaveValue("Account");
  expect(screen.getByLabelText("Columns")).toHaveValue("Period");
  expect(screen.getByRole("button", { name: "Apply layout" })).toBeEnabled();
});

function currentGridPage(amount: string, nextCursor: string | null = null) {
  return result({
    rows: [
      {
        members: {
          Account: "Default-Account",
          Period: "Default-Period",
          Scenario: "Default-Scenario",
          Region: "Default-Region",
        },
        kind: "numeric",
        amount,
        changeId: `change-${amount}`,
        lastRevision: 1,
      },
    ],
    nextCursor,
    snapshotRevision: 1,
    source: "current_projection",
  });
}

it.each(outcomes)(
  "preserves a newer current-authority grid read through a departed page %s",
  async (outcome) => {
    const old = defer(),
      current = defer();
    let reads = 0;
    const { calls, switchContext } = await setup((call) =>
      call.function === "facts.cube.scan"
        ? ++reads === 1
          ? currentGridPage("1.00000000", "page-two")
          : reads === 2
            ? old.promise
            : current.promise
        : undefined,
    );
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Suggest layout" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Apply layout" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await screen.findByRole("button", {
      name: "Account Default-Account, Period Default-Period, Region Default-Region, Scenario Default-Scenario. 1.00000000",
    });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(reads).toBe(2));
    const oldRead = calls.filter(
      (call) => call.function === "facts.cube.scan",
    )[1];
    await switchContext("grant");
    expect(oldRead.signal?.aborted).toBe(true);
    expect(
      screen.queryByRole("button", {
        name: "Account Default-Account, Period Default-Period, Region Default-Region, Scenario Default-Scenario. 1.00000000",
      }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Refresh data" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    await waitFor(() => expect(reads).toBe(3));
    const currentRead = calls.filter(
      (call) => call.function === "facts.cube.scan",
    )[2];
    expect(currentRead.signal?.aborted).toBe(false);
    await act(async () =>
      old.resolve(
        outcome === "success" ? currentGridPage("999.00000000") : denied(),
      ),
    );
    expect(currentRead.signal?.aborted).toBe(false);
    expect(screen.getByRole("button", { name: "Refreshing…" })).toBeDisabled();
    expect(
      screen.queryByRole("button", {
        name: "Account Default-Account, Period Default-Period, Region Default-Region, Scenario Default-Scenario. 999.00000000",
      }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await act(async () => current.resolve(currentGridPage("2.00000000")));
    expect(
      screen.getByRole("button", {
        name: "Account Default-Account, Period Default-Period, Region Default-Region, Scenario Default-Scenario. 2.00000000",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh data" })).toBeEnabled();
  },
);

it("aborts the current pending grid HTTP read on unmount and ignores its late response", async () => {
  const pending = defer();
  const { calls, view } = await setup((call) =>
    call.function === "facts.cube.scan" ? pending.promise : undefined,
  );
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggest layout" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Apply layout" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
  await waitFor(() =>
    expect(
      calls.filter((call) => call.function === "facts.cube.scan"),
    ).toHaveLength(1),
  );
  const read = calls.find((call) => call.function === "facts.cube.scan")!;
  expect(read.signal?.aborted).toBe(false);
  view.unmount();
  expect(read.signal?.aborted).toBe(true);
  await act(async () => pending.resolve(currentGridPage("888.00000000")));
  expect(screen.queryByText("888.00000000")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(
    calls.filter((call) => call.function === "facts.cube.scan"),
  ).toHaveLength(1);
});

it("refreshes a lagging catalogue before exposing newly read model choices", async () => {
  const app = {
    workspaceId: "revision",
    applicationId: "model",
    name: "Model",
    status: "Active",
  };
  const catalogue: ApplicationCatalog = {
    applicationAccess: { role: "Editor", workspaceAdministrator: false },
    enabledCapabilities: [],
    functions: {
      "metadata.dimension.list": {},
      "metadata.member.list": {},
      "facts.cube.scan": {},
    },
    revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
  };
  const current = {
    ...catalogue,
    revisions: { ...catalogue.revisions, metadata: 2 },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path, init) => {
      const { program } = JSON.parse(String(init.body));
      if (program.function !== "metadata.dimension.list")
        throw new Error("Unexpected read before model is current");
      return result({
        rows: ["Account", "Period"].map((id) => ({
          dimension_id: id,
          name: id,
          model_role: id,
          status: "Active",
        })),
        metadataRevision: 2,
        nextAfterDimensionId: null,
      });
    }),
  );
  const refresh = vi.fn(async () => current);
  const view = render(
    <Analyze
      app={app}
      subject="model-author"
      catalog={catalogue}
      index={0}
      onRefreshCatalog={refresh}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "New view" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(refresh).toHaveBeenCalledWith(expect.any(AbortSignal), true);
  expect(screen.getByRole("button", { name: "Suggest layout" })).toBeDisabled();
  view.rerender(
    <Analyze
      app={app}
      subject="model-author"
      catalog={current}
      index={0}
      onRefreshCatalog={refresh}
    />,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Suggest layout" }),
    ).toBeEnabled(),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
});
