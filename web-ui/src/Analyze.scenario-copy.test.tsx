import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Analyze } from "./Analyze";
import type { ApplicationCatalog } from "./types";

// The real source-publication and receipt paths are tested in ScenarioPromotion.
// Here, isolate the handoff's treatment of an in-progress cell edit.
vi.mock("./ScenarioPromotion", () => ({
  canCopyScenario: () => true,
  ScenarioPromotion: ({ onPublished }: { onPublished: () => void }) => (
    <button onClick={onPublished}>Confirm published copy</button>
  ),
}));
afterEach(() => vi.unstubAllGlobals());

it.each([false, true])(
  "refreshes current values without overwriting a pending edit (%s)",
  async (draft) => {
    const coordinate = {
      Account: "Revenue",
      Period: "January",
      Scenario: "Plan",
    };
    let amount = "17.12500001";
    let revision = 1;
    const calls: Array<{
      function: string;
      arguments: Record<string, unknown>;
    }> = [];
    const result = (value: unknown) => Response.json({ result: value });
    const catalog: ApplicationCatalog = {
      applicationAccess: {
        issuer: "i",
        subjectId: "s",
        role: "Editor",
        workspaceAdministrator: false,
      },
      enabledCapabilities: [],
      revisions: { metadata: 1, data: 1, policy: 0, security: 0, commit: 1 },
      functions: Object.fromEntries(
        [
          "metadata.dimension.list",
          "metadata.member.list",
          "facts.cube.scan",
          "facts.cell.editability.read",
          "facts.numeric.batch",
        ].map((name) => [name, {}]),
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const { program } = JSON.parse(init.body);
        calls.push(program);
        if (program.function === "metadata.dimension.list")
          return result({
            rows: Object.keys(coordinate).map((id) => ({
              dimension_id: id,
              name: id,
              model_role: id,
              status: "Active",
            })),
            metadataRevision: 1,
            nextAfterDimensionId: null,
          });
        if (program.function === "metadata.member.list") {
          const id =
            coordinate[program.arguments.dimension as keyof typeof coordinate];
          return result({
            rows: [{ member_id: id, name: id, status: "Active" }],
            metadataRevision: 1,
            nextAfterMemberId: null,
          });
        }
        if (program.function === "facts.cube.scan")
          return result({
            rows: [
              {
                members:
                  program.arguments.cursor || program.arguments.includeMissing
                    ? coordinate
                    : { ...coordinate, Account: "Costs" },
                kind: "numeric",
                amount:
                  program.arguments.cursor || program.arguments.includeMissing
                    ? amount
                    : "10.00000000",
                numericChangeId:
                  amount === "17.12500001" ? "original" : "copied",
                textChangeId: "",
                lastRevision: 1,
              },
            ],
            nextCursor:
              program.arguments.cursor || program.arguments.includeMissing
                ? null
                : `copy-page-two-${revision}`,
            snapshotRevision: revision,
          });
        if (program.function === "facts.cell.editability.read")
          return result({
            editable: true,
            reasonCode: "EDITABLE",
            source: "raw",
          });
        throw new Error(`Unexpected ${program.function}`);
      }),
    );
    render(
      <Analyze
        app={{
          workspaceId: "w",
          applicationId: "a",
          name: "Model",
          status: "Active",
        }}
        catalog={catalog}
        index={0}
        subject="s"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "New view" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Rows")).toContainHTML("Account"),
    );
    fireEvent.change(screen.getByLabelText("Rows"), {
      target: { value: "Account" },
    });
    fireEvent.change(screen.getByLabelText("Columns"), {
      target: { value: "Period" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply layout" }));
    await screen.findByRole("button", { name: /10\.00000000$/ });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /17\.12500001$/ }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save changes" }),
      ).toBeEnabled(),
    );
    const input = screen.getByRole("textbox", { name: "Value" });
    if (draft) fireEvent.change(input, { target: { value: "99.12500001" } });
    const before = calls.length;
    amount = "42.50000003";
    revision = 2;
    const publish = screen.getByRole("button", {
      name: "Confirm published copy",
    });
    publish.focus();
    fireEvent.click(publish);
    if (draft) {
      await act(async () => {});
      expect(input).toHaveValue("99.12500001");
      expect(calls).toHaveLength(before);
      fireEvent.click(
        screen.getByRole("button", { name: "Close cell details" }),
      );
    }
    expect(
      await screen.findByRole("button", { name: /42\.50000003$/ }),
    ).toBeVisible();
    if (!draft) {
      await waitFor(() => expect(input).toHaveValue("42.50000003"));
      expect(publish).toHaveFocus();
    }
    const following = calls.slice(before);
    expect(
      following.filter((call) => call.function === "facts.numeric.batch"),
    ).toHaveLength(0);
    expect(
      following.filter((call) => call.function === "facts.cube.scan").length,
    ).toBe(draft ? 2 : 3);
    expect(screen.getByRole("button", { name: "Previous page" })).toBeEnabled();
    expect(
      following
        .filter((call) => call.arguments.cursor)
        .map((call) => call.arguments.cursor),
    ).toEqual(["copy-page-two-2"]);
  },
);
