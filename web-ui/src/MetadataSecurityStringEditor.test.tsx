import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MetadataSecurityStringEditor } from "./MetadataSecurityStringEditor";
import { operationAdmissionResponse } from "./test-setup";
import { discardUnsavedWork } from "./unsaved-work";

afterEach(() => {
  discardUnsavedWork({ abandonRecovery: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Model",
  status: "Active",
};

it("keeps delayed tag names with their original application and refuses choices from a different metadata revision", async () => {
  let releaseOld!: (response: Response) => void;
  const oldResponse = new Promise<Response>((resolve) => {
    releaseOld = resolve;
  });
  const tagRequests: string[] = [];
  const page = (name: string, revision = 7) =>
    new Response(
      JSON.stringify({
        result: {
          rows: [
            {
              dimension_id: "Entity",
              tag_id: "North",
              display_name: name,
              short_description: "",
              semantic_description: "",
              status: "Active",
            },
          ],
          nextAfterTagId: null,
          metadataRevision: revision,
        },
      }),
    );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.program.function === "metadata.security-tag.list") {
        tagRequests.push(body.applicationId);
        if (body.applicationId === "app") return oldResponse;
        return page(
          body.applicationId === "next"
            ? "Current application North"
            : "Unreviewed future name",
          body.applicationId === "stale" ? 8 : 7,
        );
      }
      return new Response(
        JSON.stringify({
          result: {
            dimensionId: "Entity",
            memberId: "North",
            name: "Northern entity",
            status: "Active",
            readTags: ["North"],
            writeTags: [],
            securityString: "read=North;write=",
            metadataRevision: 7,
            securityRevision: 3,
          },
        }),
      );
    }),
  );
  const grants = catalog([
    "security.application.member-tags.read",
    "metadata.member.security-string.set",
    "metadata.security-tag.list",
  ]);
  const props = {
    catalog: grants,
    targetKind: "Member" as const,
    targetId: "North",
    dimensionId: "Entity",
    onChanged: async () => undefined,
  };
  const view = render(<MetadataSecurityStringEditor {...props} app={app} />);
  await waitFor(() => expect(tagRequests).toEqual(["app"]));
  view.rerender(
    <MetadataSecurityStringEditor
      {...props}
      app={{ ...app, applicationId: "next" }}
    />,
  );
  expect(
    await screen.findByText("Current application North"),
  ).toBeInTheDocument();
  await act(async () => {
    releaseOld(page("Old application North"));
    await oldResponse;
  });
  expect(screen.queryByText("Old application North")).toBeNull();
  expect(screen.getByText("Current application North")).toBeInTheDocument();
  view.rerender(
    <MetadataSecurityStringEditor
      {...props}
      app={{ ...app, applicationId: "stale" }}
    />,
  );
  expect(
    await screen.findByRole("button", { name: "Retry tag choices" }),
  ).toBeEnabled();
  expect(screen.queryByText("Unreviewed future name")).toBeNull();
  expect(screen.getByLabelText("Member Security String")).toHaveValue(
    "read=North;write=",
  );
  view.rerender(
    <MetadataSecurityStringEditor
      {...props}
      app={{ ...app, applicationId: "stale" }}
    />,
  );
  expect(tagRequests).toEqual(["app", "next", "stale"]);
});

function catalog(functions: string[]) {
  return {
    applicationAccess: {
      role: "Administrator" as const,
      workspaceAdministrator: false,
      issuer: "https://issuer",
      subjectId: "admin",
    },
    enabledCapabilities: [],
    functions: Object.fromEntries(functions.map((name) => [name, {}])),
    revisions: { metadata: 7, data: 1, policy: 1, security: 3, commit: 7 },
  };
}

function mutationReply(body: {
  program: { function: string };
  idempotencyKey: string;
}) {
  return new Response(
    JSON.stringify({
      languageVersion: 2,
      function: body.program.function,
      result: {
        operationId: body.idempotencyKey,
        committedRevision: 8,
        changedCount: 1,
      },
    }),
  );
}

it.each(
  ["metadata", "security-catch-up", "security", "identity"].flatMap((change) =>
    ["admission", "effect"].map((stage) => ({ change, stage })),
  ),
)(
  "handles $change changes during access-tag $stage",
  async ({ change, stage }) => {
    let finishSave!: () => void;
    let effectSignal: AbortSignal | null | undefined;
    let saved = false;
    let effects = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        const path = String(input);
        if (
          path === "/api/operation-admission" ||
          path === "/api/metadata-action"
        ) {
          const effect = path === "/api/metadata-action";
          if (effect) effects += 1;
          const response = () => {
            if (effect) saved = true;
            return effect
              ? mutationReply(body)
              : operationAdmissionResponse("7");
          };
          if ((stage === "effect") === effect) {
            effectSignal = init?.signal;
            return new Promise<Response>((resolve) => {
              finishSave = () => resolve(response());
            });
          }
          return response();
        }
        return new Response(
          JSON.stringify({
            result: {
              dimensionId: "Entity",
              name: "Entity",
              status: "Active",
              readTags: ["North"],
              writeTags: saved ? [] : ["NorthWrite"],
              securityString: saved
                ? "read=North;write="
                : "read=North;write=NorthWrite",
              metadataRevision: saved ? 8 : 7,
              securityRevision: saved ? 4 : 3,
            },
          }),
        );
      }),
    );
    const grants = catalog([
      "security.application.dimension-metadata-tags.read",
      "metadata.dimension.security-string.set",
    ]);
    const initial = {
      ...grants,
      accessContext: "a".repeat(64),
      revisions: {
        ...grants.revisions,
        metadata: 6,
        security: change === "security-catch-up" ? 2 : 3,
      },
    };
    const changed = vi.fn(async () => undefined);
    const props = {
      app,
      catalog: initial,
      targetKind: "Dimension" as const,
      targetId: "Entity",
      onChanged: changed,
    };
    const view = render(<MetadataSecurityStringEditor {...props} />);
    await screen.findByLabelText("Dimension Security String");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Write tag NorthWrite" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save access tags" }));
    await waitFor(() => expect(finishSave).toBeTypeOf("function"));
    view.rerender(
      <MetadataSecurityStringEditor
        {...props}
        catalog={{
          ...initial,
          accessContext: "b".repeat(64),
          applicationAccess:
            change === "identity"
              ? { ...initial.applicationAccess, subjectId: "another-user" }
              : initial.applicationAccess,
          revisions: {
            ...initial.revisions,
            metadata: change === "metadata" ? 7 : 6,
            security: change === "security" ? 4 : 3,
          },
        }}
      />,
    );
    expect(effectSignal?.aborted).toBe(
      ["security", "identity"].includes(change),
    );
    await act(async () => finishSave());
    if (change === "metadata" || change === "security-catch-up") {
      await waitFor(() => expect(changed).toHaveBeenCalledOnce());
      expect(
        await screen.findByText("The access tags were saved."),
      ).toBeVisible();
      await waitFor(() =>
        expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
          "read=North;write=",
        ),
      );
      expect(
        screen.queryByRole("heading", {
          name: "Security string change awaiting confirmation",
        }),
      ).not.toBeInTheDocument();
    } else expect(changed).not.toHaveBeenCalled();
    expect(effects).toBe(
      stage === "admission" && ["security", "identity"].includes(change)
        ? 0
        : 1,
    );
  },
);

it.each(["metadata", "security"] as const)(
  "keeps a reviewed draft current when %s catches up, but refuses a newer revision",
  async (revision) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              result: {
                dimensionId: "Entity",
                name: "Entity",
                status: "Active",
                readTags: ["North"],
                writeTags: ["NorthWrite"],
                securityString: "read=North;write=NorthWrite",
                metadataRevision: 7,
                securityRevision: 3,
              },
            }),
          ),
      ),
    );
    const grants = catalog([
      "security.application.dimension-metadata-tags.read",
      "metadata.dimension.security-string.set",
    ]);
    const initial = {
      ...grants,
      revisions: {
        ...grants.revisions,
        [revision]: grants.revisions[revision] - 1,
      },
    };
    const props = {
      app,
      catalog: initial,
      targetKind: "Dimension" as const,
      targetId: "Entity",
      onChanged: vi.fn(async () => undefined),
    };
    const view = render(<MetadataSecurityStringEditor {...props} />);
    await screen.findByLabelText("Dimension Security String");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Write tag NorthWrite" }),
    );
    const save = screen.getByRole("button", { name: "Save access tags" });
    expect(save).toBeEnabled();
    view.rerender(<MetadataSecurityStringEditor {...props} catalog={grants} />);
    expect(save).toBeEnabled();
    expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
      "read=North;write=",
    );
    view.rerender(
      <MetadataSecurityStringEditor
        {...props}
        catalog={{
          ...grants,
          revisions: {
            ...grants.revisions,
            [revision]: grants.revisions[revision] + 1,
          },
        }}
      />,
    );
    expect(save).toBeDisabled();
    expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
      "read=North;write=",
    );
    expect(props.onChanged).not.toHaveBeenCalled();
  },
);

it("reads and writes a dimension Security String through governed contracts", async () => {
  const calls: Array<{
    path: string;
    body: { program: { function: string; arguments: Record<string, unknown> } };
  }> = [];
  let saved = false;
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
        return operationAdmissionResponse("7");
      if (path === "/api/security")
        return new Response(
          JSON.stringify({
            result: {
              dimensionId: "Entity",
              name: "Entity",
              status: "Active",
              readTags: ["North"],
              writeTags: ["NorthWrite"],
              securityString: saved
                ? "read=North;write="
                : "read=North;write=NorthWrite",
              metadataRevision: saved ? 8 : 7,
              securityRevision: saved ? 4 : 3,
            },
          }),
        );
      saved = true;
      return mutationReply(body);
    }),
  );
  const changed = vi.fn(async () => undefined);
  render(
    <MetadataSecurityStringEditor
      app={app}
      catalog={catalog([
        "security.application.dimension-metadata-tags.read",
        "metadata.dimension.security-string.set",
      ])}
      targetKind="Dimension"
      targetId="Entity"
      onChanged={changed}
    />,
  );
  const input = await screen.findByLabelText("Dimension Security String");
  expect(input).toHaveValue("read=North;write=NorthWrite");
  expect(calls[0]).toEqual({
    path: "/api/security",
    body: {
      workspaceId: "ws",
      applicationId: "app",
      program: {
        languageVersion: 2,
        function: "security.application.dimension-metadata-tags.read",
        arguments: { dimensionId: "Entity" },
      },
    },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Write tag NorthWrite" }),
  );
  expect(input).toHaveValue("read=North;write=");

  fireEvent.click(screen.getByRole("button", { name: "Save access tags" }));
  await waitFor(() =>
    expect(
      calls.some(
        (call) =>
          call.path === "/api/metadata-action" &&
          call.body.program.function ===
            "metadata.dimension.security-string.set" &&
          call.body.program.arguments.securityString === "read=North;write=" &&
          call.body.program.arguments.expectedMetadataRevision === 7,
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(await screen.findByLabelText("Dimension Security String")).toHaveValue(
    "read=North;write=",
  );
});

it("uses the relationship identity and hides itself without read authority", async () => {
  const { rerender } = render(
    <MetadataSecurityStringEditor
      app={app}
      catalog={catalog([])}
      targetKind="Relationship"
      targetId="edge-1"
      onChanged={async () => undefined}
    />,
  );
  expect(screen.queryByText("Relationship access")).toBeNull();
  rerender(
    <MetadataSecurityStringEditor
      app={app}
      catalog={catalog(["security.application.relationship-tags.read"])}
      targetKind="Relationship"
      targetId="edge-1"
      onChanged={async () => undefined}
    />,
  );
  expect(screen.getByText("Relationship access")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save access tags" })).toBeNull();
});

it("checks the original member receipt before retrying the exact packet after remount", async () => {
  const calls: Array<{ path: string; body: Record<string, any> }> = [];
  const memberCatalog = catalog([
    "security.application.member-tags.read",
    "metadata.member.security-string.set",
    "application.operation.receipt.read",
  ]);
  let saved = false;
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
        return operationAdmissionResponse("8");
      if (path === "/api/read")
        return new Response(
          JSON.stringify({ code: "OPERATION_RECEIPT_NOT_FOUND" }),
          { status: 400 },
        );
      if (path === "/api/security")
        return new Response(
          JSON.stringify({
            result: {
              dimensionId: "Account",
              memberId: "Revenue",
              status: "Active",
              readTags: ["North"],
              writeTags: ["NorthWrite"],
              securityString: saved
                ? "read=North;write="
                : "read=North;write=NorthWrite",
              metadataRevision: saved ? 8 : 7,
              securityRevision: saved ? 4 : 3,
            },
          }),
        );
      if (
        calls.filter((call) => call.path === "/api/metadata-action").length ===
        1
      )
        throw new Error("Response interrupted");
      saved = true;
      return mutationReply(body);
    }),
  );
  const props = {
    app,
    catalog: memberCatalog,
    targetKind: "Member" as const,
    targetId: "Revenue",
    dimensionId: "Account",
    onChanged: async () => undefined,
  };
  const first = render(<MetadataSecurityStringEditor {...props} />);
  const input = await screen.findByLabelText("Member Security String");
  fireEvent.change(input, { target: { value: "read=North;write=" } });

  fireEvent.click(screen.getByRole("button", { name: "Save access tags" }));
  await screen.findByRole("heading", {
    name: "Security string change awaiting confirmation",
  });
  first.unmount();

  render(<MetadataSecurityStringEditor {...props} />);
  const check = await screen.findByRole("button", {
    name: "Check original security string receipt",
  });
  await waitFor(() => expect(check).toBeEnabled());
  expect(screen.getByLabelText("Member Security String")).toHaveValue(
    "read=North;write=",
  );
  const review = screen.getByRole("button", { name: "Save access tags" });

  expect(review).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Refresh current security" }),
  ).toBeDisabled();
  expect(
    screen.queryByRole("button", {
      name: "Retry original security string change",
    }),
  ).toBeNull();
  fireEvent.click(check);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Retry original security string change",
    }),
  );
  await screen.findByText("The access tags were saved.");
  await waitFor(() =>
    expect(screen.getByLabelText("Member Security String")).toHaveValue(
      "read=North;write=",
    ),
  );
  expect(
    calls.filter((call) => call.path === "/api/operation-admission"),
  ).toHaveLength(1);
  const writes = calls.filter((call) => call.path === "/api/metadata-action");
  expect(writes[1].body).toEqual(writes[0].body);
  expect(writes[1].body.program).toEqual({
    languageVersion: 2,
    function: "metadata.member.security-string.set",
    arguments: {
      dimensionId: "Account",
      memberId: "Revenue",
      securityString: "read=North;write=",
      expectedMetadataRevision: 7,
    },
  });
  expect(calls[0].body.program.arguments).toEqual({
    dimensionId: "Account",
    memberId: "Revenue",
  });
});

it("preserves typed security across changed revisions without silently rebasing its reviewed snapshot", async () => {
  let metadataRevision = 7;
  let securityRevision = 3;
  const securityCatalog = catalog([
    "security.application.dimension-metadata-tags.read",
    "metadata.dimension.security-string.set",
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              dimensionId: "Entity",
              name: "Entity",
              status: "Active",
              readTags: ["North"],
              writeTags: ["NorthWrite"],
              securityString: "read=North;write=NorthWrite",
              metadataRevision,
              securityRevision,
            },
          }),
        ),
    ),
  );
  const props = {
    app,
    catalog: securityCatalog,
    targetKind: "Dimension" as const,
    targetId: "Entity",
    onChanged: async () => undefined,
  };
  const { rerender } = render(<MetadataSecurityStringEditor {...props} />);
  fireEvent.change(await screen.findByLabelText("Dimension Security String"), {
    target: { value: "read=North;write=" },
  });
  const review = screen.getByRole("button", { name: "Save access tags" });

  metadataRevision = 8;
  securityRevision = 4;
  rerender(
    <MetadataSecurityStringEditor
      {...props}
      catalog={{
        ...securityCatalog,
        revisions: {
          ...securityCatalog.revisions,
          metadata: metadataRevision,
          security: securityRevision,
        },
      }}
    />,
  );
  expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
    "read=North;write=",
  );

  expect(review).toBeDisabled();
  expect(screen.queryByText(/metadata revision 7/)).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Save access tags" }),
  ).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh current security" }),
  );
  await waitFor(() => expect(review).toBeEnabled());
  expect(screen.queryByText(/metadata revision 8/)).not.toBeInTheDocument();
  expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
    "read=North;write=",
  );
});

it("rejects a security read for a different target and requires a member dimension", async () => {
  const memberCatalog = catalog([
    "security.application.member-tags.read",
    "metadata.member.security-string.set",
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            result: {
              dimensionId: "OtherDimension",
              memberId: "Revenue",
              status: "Active",
              readTags: [],
              writeTags: [],
              securityString: "read=;write=",
              metadataRevision: 7,
              securityRevision: 3,
            },
          }),
        ),
    ),
  );
  const props = {
    app,
    catalog: memberCatalog,
    targetKind: "Member" as const,
    targetId: "Revenue",
    onChanged: async () => undefined,
  };
  const { rerender } = render(<MetadataSecurityStringEditor {...props} />);
  expect(
    screen.queryByRole("button", { name: "Retry access read" }),
  ).toBeNull();
  rerender(<MetadataSecurityStringEditor {...props} dimensionId="Account" />);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "does not match the selected metadata object",
  );
  expect(screen.queryByLabelText("Member Security String")).toBeNull();
});

it.each([
  {
    kind: "Dimension",
    targetId: "Axis",
    key: "dimensionId",
    read: "dimension-metadata-tags",
  },
  { kind: "Member", targetId: "Member", key: "memberId", read: "member-tags" },
  {
    kind: "Relationship",
    targetId: "placement",
    key: "relationshipId",
    read: "relationship-tags",
  },
] as const)(
  "recovers a committed $kind security string after remount under receipt-read authority",
  async ({ kind, targetId, key, read }) => {
    const readFunction = `security.application.${read}.read`;
    const writeFunction = `metadata.${kind.toLowerCase()}.security-string.set`;
    const receiptFunction = "application.operation.receipt.read";
    const props = {
      app,
      catalog: catalog([readFunction, writeFunction, receiptFunction]),
      targetKind: kind,
      targetId,
      dimensionId: "Axis",
      onChanged: vi.fn(async () => {}),
    };
    const packets: Array<{ path: string; body: any }> = [];
    let receiptActor = "different-actor";
    vi.stubGlobal(
      "confirm",
      vi.fn(() => true),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const body = JSON.parse(String(init?.body));
        packets.push({ path, body });
        if (path === "/api/operation-admission")
          return operationAdmissionResponse("a");
        if (path === "/api/security")
          return new Response(
            JSON.stringify({
              result: {
                dimensionId: "Axis",
                [key]: targetId,
                status: "Active",
                readTags: ["Before"],
                writeTags: [],
                securityString: "read=Before;write=",
                metadataRevision: 7,
                securityRevision: 3,
              },
            }),
          );
        if (path === "/api/metadata-action")
          throw new TypeError("Response interrupted");
        return new Response(
          JSON.stringify({
            result: {
              operationId: packets.find(
                (packet) => packet.path === "/api/metadata-action",
              )!.body.idempotencyKey,
              actorId: receiptActor,
              committedRevision: 8,
              committedAt: "2026-11-20T15:00:00Z",
              commandDigest: "a".repeat(64),
              outcome: { changedCount: 1 },
            },
          }),
        );
      }),
    );
    const first = render(<MetadataSecurityStringEditor {...props} />);
    fireEvent.change(await screen.findByLabelText(`${kind} Security String`), {
      target: { value: "read=After;write=" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Save access tags" }));
    const pending = await screen.findByRole("heading", {
      name: "Security string change awaiting confirmation",
    });
    await waitFor(() => expect(pending).toHaveFocus());
    first.unmount();

    const other = render(
      <MetadataSecurityStringEditor {...props} targetId="different-target" />,
    );
    expect(
      screen.queryByRole("button", {
        name: "Check original security string receipt",
      }),
    ).toBeNull();
    other.unmount();
    const reader = catalog([receiptFunction]);
    render(
      <MetadataSecurityStringEditor
        {...props}
        catalog={{
          ...reader,
          applicationAccess: { ...reader.applicationAccess, role: "Reader" },
        }}
        showEditor={false}
      />,
    );
    const check = await screen.findByRole("button", {
      name: "Check original security string receipt",
    });
    await waitFor(() => expect(check).toBeEnabled());
    expect(screen.queryByLabelText(`${kind} Security String`)).toBeNull();
    fireEvent.click(check);
    await screen.findByText(
      "The receipt could not confirm the original security string change.",
    );
    expect(props.onChanged).not.toHaveBeenCalled();

    receiptActor = "admin";
    fireEvent.click(check);
    await screen.findByText(
      "The original Security String change was recorded.",
    );
    await waitFor(() => expect(props.onChanged).toHaveBeenCalledTimes(1));
    expect(packets.filter(({ path }) => path === "/api/security")).toHaveLength(
      1,
    );
    expect(
      packets.filter(({ path }) => path === "/api/operation-admission"),
    ).toHaveLength(1);
    const mutations = packets.filter(
      ({ path }) => path === "/api/metadata-action",
    );
    expect(mutations).toHaveLength(1);
    const { idempotencyKey, program: applied } = mutations[0].body;
    expect(applied).toEqual({
      languageVersion: 2,
      function: writeFunction,
      arguments: {
        ...(kind === "Member" ? { dimensionId: "Axis" } : {}),
        [key]: targetId,
        securityString: "read=After;write=",
        expectedMetadataRevision: 7,
      },
    });
    expect(
      packets
        .filter(({ path }) => path === "/api/read")
        .map(({ body }) => body),
    ).toEqual(
      Array.from({ length: 2 }, () => ({
        workspaceId: "ws",
        applicationId: "app",
        program: {
          languageVersion: 2,
          function: receiptFunction,
          arguments: { operationId: idempotencyKey },
        },
      })),
    );
  },
);

it("reads only an opened access editor and preserves its restored draft without an automatic rebase", async () => {
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          result: {
            dimensionId: "Entity",
            status: "Active",
            readTags: ["North"],
            writeTags: [],
            securityString: "read=North;write=",
            metadataRevision: 7,
            securityRevision: 3,
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  const props = {
    app,
    catalog: catalog([
      "security.application.dimension-metadata-tags.read",
      "metadata.dimension.security-string.set",
    ]),
    targetKind: "Dimension" as const,
    targetId: "Entity",
    onChanged: async () => {},
  };
  const view = render(
    <MetadataSecurityStringEditor {...props} showEditor={false} />,
  );
  await act(async () => {});
  expect(fetch).not.toHaveBeenCalled();
  view.rerender(<MetadataSecurityStringEditor {...props} showEditor />);
  const input = await screen.findByLabelText("Dimension Security String");
  expect(input.tagName).toBe("TEXTAREA");
  expect(input).toHaveValue("read=North;write=");
  expect(fetch).toHaveBeenCalledOnce();
  fireEvent.change(input, { target: { value: "read=North;write=North" } });
  view.unmount();
  render(<MetadataSecurityStringEditor {...props} />);
  await waitFor(() =>
    expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
      "read=North;write=North",
    ),
  );
  expect(fetch).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "Save access tags" }),
  ).toBeDisabled();
});

it("does not display a delayed access read for a previously selected object", async () => {
  let finishOld: ((value: Response) => void) | undefined;
  const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.program.arguments.dimensionId === "Entity")
      return new Promise<Response>((resolve) => {
        finishOld = resolve;
      });
    return new Response(
      JSON.stringify({
        result: {
          dimensionId: "Account",
          status: "Active",
          readTags: ["Planning"],
          writeTags: [],
          securityString: "read=Planning;write=",
          metadataRevision: 7,
          securityRevision: 3,
        },
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);
  const props = {
    app,
    catalog: catalog([
      "security.application.dimension-metadata-tags.read",
      "metadata.dimension.security-string.set",
    ]),
    targetKind: "Dimension" as const,
    targetId: "Entity",
    onChanged: async () => {},
  };
  const view = render(<MetadataSecurityStringEditor {...props} />);
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  view.rerender(<MetadataSecurityStringEditor {...props} targetId="Account" />);
  await waitFor(() =>
    expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
      "read=Planning;write=",
    ),
  );
  await act(async () =>
    finishOld!(
      new Response(
        JSON.stringify({
          result: {
            dimensionId: "Entity",
            status: "Active",
            readTags: ["North"],
            writeTags: [],
            securityString: "read=North;write=",
            metadataRevision: 7,
            securityRevision: 3,
          },
        }),
      ),
    ),
  );
  expect(screen.getByLabelText("Dimension Security String")).toHaveValue(
    "read=Planning;write=",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
