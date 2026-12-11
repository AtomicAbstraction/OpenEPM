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
import { MetadataDimensionCreate } from "./MetadataDimensionCreate";
import { MetadataMemberGrid } from "./MetadataMemberGrid";
import { useLayoutReplacementRequest } from "./LayoutReplacementRequest";
import {
  metadataMutationResponse,
  operationAdmissionResponse,
} from "./test-setup";
import { setDraftIdentity, unsavedWorkSnapshot } from "./unsaved-work";
import type { ApplicationCatalog } from "./types";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const app = {
  workspaceId: "ws",
  applicationId: "plan",
  name: "Plan",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: {
    role: "Administrator",
    workspaceAdministrator: false,
    authorizationModel: "group_assignments",
    issuer: "https://issuer",
    subjectId: "creator",
  },
  enabledCapabilities: [],
  functions: { "metadata.dimension.create": {}, "metadata.member.create": {} },
  operationContracts: Object.fromEntries(
    ["metadata.dimension.create", "metadata.member.create"].map((name) => [
      name,
      {
        replay: {
          expiredAdmission: {
            supported: true,
            strategy: "lookup_original_accepted_intent_only",
            transports: { browserPath: "/api/metadata-action" },
          },
        },
      },
    ]),
  ),
  revisions: { metadata: 7, data: 1, policy: 1, security: 1, commit: 7 },
};
type Kind = "dimension" | "member";
type Body = Parameters<typeof metadataMutationResponse>[0];
function Editor({
  kind,
  current = catalog,
  scope = app,
  recorded,
}: {
  kind: Kind;
  current?: ApplicationCatalog;
  scope?: typeof app;
  recorded: () => Promise<void>;
}) {
  const [open, setOpen] = useState(true);
  const replacement = useLayoutReplacementRequest(scope, current);
  return kind === "dimension" ? (
    <MetadataDimensionCreate
      app={scope}
      catalog={current}
      metadataRevision={current.revisions.metadata}
      dimensions={[]}
      open={open}
      onClose={() => setOpen(false)}
      onResumeDraft={() => setOpen(true)}
      onCreated={recorded}
      replacement={replacement}
    />
  ) : (
    <MetadataMemberGrid
      app={scope}
      catalog={current}
      dimensionId="Product"
      members={[]}
      relationships={[]}
      metadataRevision={current.revisions.metadata}
      mode="members"
      selectedMemberId=""
      selectedRelationshipId=""
      onSelectedMember={() => undefined}
      onChanged={recorded}
    />
  );
}
async function submit(kind: Kind) {
  if (kind === "member")
    fireEvent.click(
      await screen.findByRole("button", { name: "+ New member" }),
    );
  fireEvent.change(await screen.findByLabelText(`New ${kind} stable ID`), {
    target: { value: "ProductA" },
  });
  fireEvent.change(screen.getByLabelText(`New ${kind} name`), {
    target: { value: "Product A" },
  });
  const action = screen.getByRole("button", { name: `Create ${kind}` });
  action.focus();
  fireEvent.click(action);
}
const pending = (kind: Kind) =>
  screen.findByRole("heading", {
    name: `${kind === "dimension" ? "Dimension" : "Member"} creation awaiting confirmation`,
  });

it.each<Kind>(["dimension", "member"])(
  "retains the exact %s request through lost reply, navigation, metadata change and a denied replay",
  async (kind) => {
    setDraftIdentity("creator");
    const writes: string[] = [];
    let admissions = 0;
    let deny = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse("b");
        }
        const raw = String(init?.body);
        const body = JSON.parse(raw) as Body;
        expect(url).toBe("/api/metadata-action");
        writes.push(raw);
        if (writes.length === 1)
          throw new TypeError("Response lost after commit");
        if (deny)
          return Response.json(
            {
              code: "APPLICATION_ACTION_REQUIRED",
              message: "Current access denied",
            },
            { status: 403 },
          );
        return metadataMutationResponse(body);
      }),
    );
    const recorded = vi.fn(async () => undefined);
    const display = (scope = app, current = catalog) => (
      <Editor
        key={scope.applicationId}
        kind={kind}
        scope={scope}
        current={current}
        recorded={recorded}
      />
    );
    const view = render(display());
    await submit(kind);
    await pending(kind);
    expect(screen.queryByLabelText(`New ${kind} stable ID`)).toBeNull();
    expect(
      unsavedWorkSnapshot().filter((item) => item.label.includes("creation")),
    ).toHaveLength(1);
    view.rerender(display({ ...app, applicationId: "independent" }));
    await act(async () => undefined);
    expect(
      screen.queryByRole("button", { name: `Retry original ${kind} creation` }),
    ).toBeNull();
    const refreshed = {
      ...catalog,
      revisions: { ...catalog.revisions, metadata: 12, commit: 12 },
    };
    view.rerender(display(app, refreshed));
    await pending(kind);
    const recoveryPanel = (await pending(kind)).parentElement!;
    expect(
      within(recoveryPanel).getByText("Product A", { exact: true }),
    ).toBeVisible();
    expect(
      within(recoveryPanel).getByText("ProductA", { exact: true }),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: `Retry original ${kind} creation` }),
    );
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(await pending(kind)).toBeVisible();
    expect(recorded).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(`New ${kind} stable ID`)).toBeNull();
    deny = false;
    fireEvent.click(
      screen.getByRole("button", { name: `Retry original ${kind} creation` }),
    );
    await waitFor(() => expect(recorded).toHaveBeenCalledTimes(1));
    expect(admissions).toBe(1);
    expect(writes).toHaveLength(3);
    expect(new Set(writes).size).toBe(1);
    expect(
      JSON.parse(writes[2]).program.arguments.expectedMetadataRevision,
    ).toBe(7);
    expect(unsavedWorkSnapshot()).toHaveLength(0);
  },
);

it.each<Kind>(["dimension", "member"])(
  "does not treat an unrelated %s receipt as success or disclose its pending request to another identity",
  async (kind) => {
    setDraftIdentity("creator");
    let exact = false;
    const writes: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/operation-admission")
          return operationAdmissionResponse("c");
        const body = JSON.parse(String(init?.body)) as Body;
        writes.push(String(init?.body));
        if (exact) return metadataMutationResponse(body);
        return Response.json({
          languageVersion: 2,
          function: body.program.function,
          result: {
            operationId: "another-operation",
            changedCount: 1,
            committedRevision: 8,
          },
        });
      }),
    );
    const recorded = vi.fn(async () => undefined);
    const view = render(<Editor kind={kind} recorded={recorded} />);
    await submit(kind);
    await pending(kind);
    expect(recorded).not.toHaveBeenCalled();
    setDraftIdentity("other");
    view.rerender(
      <Editor
        kind={kind}
        current={{
          ...catalog,
          applicationAccess: {
            ...catalog.applicationAccess,
            subjectId: "other",
          },
        }}
        recorded={recorded}
      />,
    );
    await act(async () => undefined);
    expect(
      screen.queryByRole("button", { name: `Retry original ${kind} creation` }),
    ).toBeNull();
    expect(screen.queryByText("Product A", { exact: true })).toBeNull();
    const otherDraft = screen.queryByLabelText(`New ${kind} stable ID`);
    if (otherDraft) expect(otherDraft).toHaveValue("");
    expect(writes).toHaveLength(1);
    setDraftIdentity("creator");
    view.rerender(<Editor kind={kind} recorded={recorded} />);
    await pending(kind);
    exact = true;
    const retry = await screen.findByRole("button", {
      name: `Retry original ${kind} creation`,
    });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    await waitFor(() => expect(recorded).toHaveBeenCalledOnce());
    expect(writes[1]).toBe(writes[0]);
  },
);

it.each<Kind>(["dimension", "member"])(
  "returns an expired, uncommitted %s request to its original draft",
  async (kind) => {
    let admissions = 0;
    let writes = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse("d");
        }
        writes++;
        return Response.json(
          {
            code: "OPERATION_ADMISSION_EXPIRED",
            message: "Original admission expired without a receipt",
          },
          { status: 409 },
        );
      }),
    );
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    const recorded = vi.fn(async () => undefined);
    const view = render(<Editor kind={kind} recorded={recorded} />);
    await submit(kind);
    await pending(kind);
    view.rerender(
      <Editor
        kind={kind}
        current={{
          ...catalog,
          revisions: { ...catalog.revisions, metadata: 9 },
        }}
        recorded={recorded}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: `Close unconfirmed ${kind} creation`,
      }),
    );
    expect(await screen.findByLabelText(`New ${kind} stable ID`)).toHaveValue(
      "ProductA",
    );
    expect(screen.getByLabelText(`New ${kind} name`)).toHaveValue("Product A");
    expect(
      screen.getByRole("button", { name: `Create ${kind}` }),
    ).toBeDisabled();
    expect(recorded).not.toHaveBeenCalled();
    expect(admissions).toBe(1);
    expect(writes).toBe(1);
    expect(confirm).toHaveBeenCalledOnce();
  },
);

it.each<Kind>(["dimension", "member"])(
  "keeps an editable %s draft after a definite first stale-metadata refusal",
  async (kind) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/operation-admission"
          ? operationAdmissionResponse("e")
          : Response.json(
              {
                code: "STALE_METADATA_REVISION",
                message: "The metadata changed before creation.",
              },
              { status: 409 },
            ),
      ),
    );
    const recorded = vi.fn(async () => undefined);
    render(<Editor kind={kind} recorded={recorded} />);
    await submit(kind);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The metadata changed before creation.",
    );
    expect(screen.getByLabelText(`New ${kind} stable ID`)).toHaveValue(
      "ProductA",
    );
    expect(
      screen.queryByRole("button", { name: `Retry original ${kind} creation` }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText(`New ${kind} name`), {
      target: { value: "Revised product" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(recorded).not.toHaveBeenCalled();
  },
);

it.each([
  ["missing", undefined],
  ["unsupported", { supported: false }],
  [
    "wrong endpoint",
    {
      supported: true,
      strategy: "lookup_original_accepted_intent_only",
      transports: { browserPath: "/api/other" },
    },
  ],
  [
    "unknown strategy",
    {
      supported: true,
      strategy: "unknown",
      transports: { browserPath: "/api/metadata-action" },
    },
  ],
])(
  "preserves an expired request when its native lookup contract is %s",
  async (_, contract) => {
    let admissions = 0;
    const writes: string[] = [];
    let found = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url === "/api/operation-admission") {
          admissions++;
          return operationAdmissionResponse("e");
        }
        writes.push(String(init.body));
        return found
          ? metadataMutationResponse(JSON.parse(String(init.body)), 8)
          : Response.json(
              { code: "OPERATION_ADMISSION_EXPIRED" },
              { status: 409 },
            );
      }),
    );
    const recorded = vi.fn(async () => undefined);
    const unsupported = {
      ...catalog,
      operationContracts: contract
        ? {
            "metadata.dimension.create": {
              replay: { expiredAdmission: contract },
            },
          }
        : undefined,
    };
    const view = render(
      <Editor kind="dimension" current={unsupported} recorded={recorded} />,
    );
    await submit("dimension");
    await screen.findByText(
      "The original request expired. Its outcome is still unconfirmed.",
    );
    expect(screen.queryByText(/server found no receipt/)).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Close unconfirmed dimension creation",
      }),
    ).toBeNull();
    expect(recorded).not.toHaveBeenCalled();
    found = true;
    view.rerender(<Editor kind="dimension" recorded={recorded} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Retry original dimension creation",
      }),
    );
    await waitFor(() => expect(recorded).toHaveBeenCalledOnce());
    expect(writes).toHaveLength(2);
    expect(writes[1]).toBe(writes[0]);
    expect(admissions).toBe(1);
  },
);
