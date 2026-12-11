import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { RuleRunInputs } from "./RuleRunInputs";
import type { RuleRunOutcome } from "./application-rule-run";
import { ViewMemoryProvider } from "./view-memory";

// This component receives a run already validated by exactRuleRunRead.
const run = (
  bindings: Record<string, unknown>,
  memberListPins?: RuleRunOutcome["memberListPins"],
) => ({ bindings, memberListPins }) as RuleRunOutcome;

it("shows exact original values without converting decimal strings, dates or false", () => {
  render(
    <RuleRunInputs
      identity="original"
      run={run({
        Amount: "1.000000000000000000001",
        Date: "2027-01-01",
        Enabled: false,
        Notes: "",
      })}
    />,
  );
  const inputs = screen.getByRole("region", { name: "Inputs used" });
  expect(within(inputs).getByText("1.000000000000000000001")).toBeVisible();
  expect(within(inputs).getByText("2027-01-01")).toBeVisible();
  expect(within(inputs).getByText("False")).toBeVisible();
  expect(within(inputs).getByText("Empty text")).toBeVisible();
});

it("shows original list identity, execution membership count and typed list inputs", () => {
  const parameters = {
    Target: "Revenue",
    Include: false,
    Missing: null,
    Text: "",
  };
  render(
    <RuleRunInputs
      identity="original"
      run={run({ Accounts: { listId: "old-list", parameters } }, [
        {
          parameter: "Accounts",
          listId: "old-list",
          dimensionId: "Account",
          parameters,
          memberCount: 38,
          metadataRevision: 17,
          stateToken: "a".repeat(64),
          canonicalDigest: "b".repeat(64),
          memberIdsDigest: "c".repeat(64),
          resolutionDigest: "d".repeat(64),
        },
      ])}
    />,
  );
  expect(screen.getByText("old-list")).toBeVisible();
  expect(screen.getByText("Account · 38 members at execution")).toBeVisible();
  expect(screen.getByText("“Revenue”")).toBeVisible();
  expect(screen.getByText("False")).toBeVisible();
  expect(screen.getByText("No value (null)")).toBeVisible();
  expect(screen.getByText("Empty text")).not.toBeVisible();
  fireEvent.click(screen.getByText("1 more list input"));
  expect(screen.getByText("Empty text")).toBeVisible();
});

it("does not invent resolution counts for a legacy list without pins", () => {
  render(
    <RuleRunInputs
      identity="original"
      run={run({ Accounts: { listId: "old-list", parameters: {} } })}
    />,
  );
  expect(screen.getByText("old-list")).toBeVisible();
  expect(screen.getByText("No list inputs supplied")).toBeVisible();
  expect(screen.queryByText(/at execution/)).toBeNull();
});

it("bounds the initial context, searches all input names and restores only view state for this authority", () => {
  const value = run(
    Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        `Input${String(i).padStart(3, "0")}`,
        String(i),
      ]),
    ),
  );
  const show = (identity: string) => (
    <ViewMemoryProvider identity="user">
      <RuleRunInputs identity={identity} run={value} />
    </ViewMemoryProvider>
  );
  const { rerender } = render(show("original-authority"));
  expect(screen.getByText("Input005")).toBeVisible();
  expect(screen.queryByText("Input099")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find input" }), {
    target: { value: "input099" },
  });
  expect(screen.getByText("Input099")).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("1 of 100 inputs match");
  rerender(show("changed-authority"));
  expect(screen.getByRole("searchbox")).toHaveValue("");
  expect(screen.queryByText("Input099")).toBeNull();
  rerender(show("original-authority"));
  expect(screen.getByRole("searchbox")).toHaveValue("input099");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  const expand = screen.getByRole("button", { name: "Show all 100 inputs" });
  fireEvent.click(expand);
  expect(screen.getByText("Input099")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show fewer inputs" }));
  expect(screen.queryByText("Input099")).toBeNull();
});

it("retains every character of long text behind an explicit full-value disclosure", () => {
  const text = "Line one\n" + "Exact long value ".repeat(100);
  render(<RuleRunInputs identity="original" run={run({ Notes: text })} />);
  const details = screen
    .getByLabelText("Show full value for Notes")
    .closest("details")!;
  expect(details.open).toBe(false);
  expect(details.querySelector(".run-input-value")!.textContent).toBe(text);
  fireEvent.click(screen.getByLabelText("Show full value for Notes"));
  expect(details.open).toBe(true);
  expect(details.querySelector(".run-input-value")).toBeVisible();
});

it("shows the empty input state without a prerequisite click", () => {
  render(<RuleRunInputs identity="original" run={run({})} />);
  expect(screen.getByText("No input parameters.")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});
