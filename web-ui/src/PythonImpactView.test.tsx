import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PythonImpactView as ImpactView } from "./PythonImpactView";
import { parsePythonTestImpact } from "./python-test-impact";
function PythonImpactView({
  text,
  complete,
  sourceDigest,
}: {
  text: string;
  complete: boolean;
  sourceDigest: string;
}) {
  return (
    <ImpactView
      impact={complete ? parsePythonTestImpact(text, sourceDigest) : undefined}
    />
  );
}

const digest = "a".repeat(64);
function artifact(rows: unknown[]) {
  return JSON.stringify({
    format: "openepm-python-impact-v1",
    status: "complete",
    sourceDigest: digest,
    businessDataChanged: false,
    baseline: { data_revision: 12, metadata_revision: 4, policy_revision: 2 },
    counts: {
      selected: rows.length,
      changed: rows.length,
      created: 0,
      cleared: 0,
    },
    rows,
  });
}
it("renders each side independently and preserves decimal precision across numeric, text and detail transitions", async () => {
  render(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={artifact([
        {
          seriesKey: "1",
          members: { Account: "Revenue" },
          before: { present: true, amount: "99999999999999999.12345678" },
          after: {
            present: true,
            kind: "text",
            text: "<script>text</script>",
            amount: null,
          },
          delta: null,
        },
        {
          seriesKey: "2",
          members: { Account: "Costs" },
          before: { present: false, amount: null },
          after: {
            present: true,
            kind: "line-detail",
            amount: "1.00000001",
            items: [{ description: "A", amount: "1.00000001" }],
          },
          delta: "1.00000001",
        },
      ])}
    />,
  );
  expect(screen.getByText("99999999999999999.12345678")).toBeInTheDocument();
  expect(screen.getByText("<script>text</script>")).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();
  expect(screen.getByText("Not applicable")).toBeInTheDocument();
  expect(screen.getByText("Not present")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Detail total: 1.00000001 (1 lines)"));
  expect(await screen.findByText("A: 1.00000001")).toBeInTheDocument();
});

it("pages complete cell effects and never presents a partial or foreign-source artifact as complete", () => {
  const rows = Array.from({ length: 51 }, (_, index) => ({
    seriesKey: String(index),
    members: { axis: `member-${index}` },
    before: { present: false, amount: null },
    after: { present: true, amount: "1.00000000" },
    delta: "1.00000000",
  }));
  const text = artifact(rows);
  const { rerender } = render(
    <PythonImpactView complete={false} sourceDigest={digest} text={text} />,
  );
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  rerender(
    <PythonImpactView complete sourceDigest={"b".repeat(64)} text={text} />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "incomplete or no longer matches",
  );
  rerender(<PythonImpactView complete sourceDigest={digest} text={text} />);
  expect(screen.getAllByRole("row")).toHaveLength(51);
  expect(
    screen.getByRole("region", {
      name: "Before and after effects scroll area",
    }),
  ).toHaveAttribute("tabindex", "0");
  fireEvent.click(screen.getByRole("button", { name: "Next cells" }));
  expect(screen.getAllByRole("row")).toHaveLength(2);
  expect(screen.getByText("member-50")).toBeInTheDocument();
});
it("renders bounded typed member-list and calculation results without persisting or rounding values", () => {
  const base = JSON.parse(artifact([]));
  const { rerender } = render(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify({
        ...base,
        definitionResult: {
          kind: "MemberList",
          definitionId: "list",
          dimensionId: "Product",
          memberIds: Array.from(
            { length: 101 },
            (_, index) => `selected-${index}`,
          ),
          memberCount: 101,
          bindings: {},
        },
      })}
    />,
  );
  expect(screen.getAllByRole("listitem")).toHaveLength(100);
  fireEvent.click(screen.getByRole("button", { name: "Next tested members" }));
  expect(screen.getByText("selected-100")).toBeInTheDocument();
  rerender(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify({
        ...base,
        definitionResult: {
          kind: "CalculatedMember",
          definitionId: "calc",
          evaluation: "dynamic",
          persisted: false,
          rowCount: 1,
          bindings: {},
          rows: [
            {
              members: { Account: "Margin" },
              value: {
                type: "AmountLiteral",
                decimal: "99999999999999999.12345678",
              },
            },
          ],
        },
      })}
    />,
  );
  expect(screen.getByText("99999999999999999.12345678")).toBeInTheDocument();
  expect(screen.getByText(/no persisted result/)).toBeInTheDocument();
});

it("distinguishes calculation generations from raw cells at the same coordinate without rounding ratios", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    render(
      <PythonImpactView
        complete
        sourceDigest={digest}
        text={artifact([
          {
            seriesKey: "same",
            members: { Account: "Margin" },
            before: { present: false, amount: null },
            after: { present: true, amount: "2.00000000" },
            delta: "2.00000000",
          },
          {
            storage: "calculation",
            resultKey: "margin",
            beforeResultStateToken: "a".repeat(64),
            seriesKey: "same",
            members: { Account: "Margin" },
            before: {
              present: true,
              amount: "0.123456789012",
              valueType: "RatioLiteral",
            },
            after: { present: false, amount: null },
            delta: "-0.123456789012",
          },
          {
            storage: "calculation",
            resultKey: "other",
            seriesKey: "same",
            members: { Account: "Margin" },
            before: { present: false, amount: null },
            after: {
              present: true,
              amount: "0.234567890123",
              valueType: "RatioLiteral",
            },
            delta: "0.234567890123",
          },
        ])}
      />,
    );
    expect(screen.getByText("Raw cell")).toBeInTheDocument();
    expect(screen.getAllByText("Calculation result")).toHaveLength(2);
    expect(screen.queryByText("margin")).not.toBeInTheDocument();
    expect(screen.queryByText("other")).not.toBeInTheDocument();
    expect(screen.getByText("0.123456789012 (ratio)")).toBeInTheDocument();
    expect(screen.getByText("0.234567890123 (ratio)")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(4);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    consoleError.mockRestore();
  }
});

it("renders business-readable rule parameters without exposing backend identities or raw artifacts", () => {
  const token = "c".repeat(64);
  render(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify({
        ...JSON.parse(artifact([])),
        definitionResult: {
          kind: "ApplicationRule",
          definitionId: "margin",
          bindings: {
            Tolerance: "0.00000001",
            Enabled: false,
            Regions: {
              listId: "operating-regions",
              stateToken: token,
              parameters: {},
            },
            Entity: { dimensionId: "Entity", memberId: "Zurich" },
          },
        },
      })}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "Calculation rule test result" }),
  ).toBeInTheDocument();
  expect(screen.queryByText("margin")).not.toBeInTheDocument();
  expect(screen.getByText("Tolerance")).toBeInTheDocument();
  expect(screen.getByText("0.00000001")).toBeInTheDocument();
  expect(screen.getByText("False")).toBeInTheDocument();
  expect(
    screen.getByText("Saved selection: operating-regions"),
  ).toBeInTheDocument();
  expect(screen.getByText("Entity: Zurich")).toBeInTheDocument();
  expect(screen.queryByText(token)).not.toBeInTheDocument();
  expect(
    screen.queryByText("Technical impact artifact"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("region", { name: "Python impact artifact" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("shows each typed currency beside its exact amount and keeps cross-currency delta inapplicable", () => {
  const amount = "99999999999999999.12345678";
  render(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={artifact([
        {
          storage: "calculation",
          resultKey: "closing",
          seriesKey: "one",
          members: { Account: "Closing" },
          before: {
            present: true,
            amount,
            valueType: "AmountLiteral",
            outputUnit: { dimensionId: "Currency", memberId: "USD" },
          },
          after: {
            present: true,
            amount,
            valueType: "AmountLiteral",
            outputUnit: { dimensionId: "Currency", memberId: "EUR" },
          },
          delta: null,
        },
      ])}
    />,
  );
  expect(screen.getByText(`${amount} (Currency: USD)`)).toBeInTheDocument();
  expect(screen.getByText(`${amount} (Currency: EUR)`)).toBeInTheDocument();
  expect(screen.getByText("Not applicable")).toBeInTheDocument();
});

it.each([{ memberId: "USD" }, { dimensionId: "Currency", memberId: null }])(
  "does not silently display an amount with malformed unit %j as unitless",
  (outputUnit) => {
    render(
      <PythonImpactView
        complete
        sourceDigest={digest}
        text={artifact([
          {
            storage: "calculation",
            resultKey: "closing",
            seriesKey: "one",
            members: { Account: "Closing" },
            before: { present: false, amount: null },
            after: { present: true, amount: "7.00000000", outputUnit },
            delta: null,
          },
        ])}
      />,
    );
    expect(screen.getByText("Unrecognized value")).toBeInTheDocument();
    expect(screen.queryByText("7.00000000")).not.toBeInTheDocument();
  },
);

it("keeps shared context accurate across every result page and exposes varying dimensions as columns", () => {
  const base = JSON.parse(artifact([]));
  const rows = Array.from({ length: 51 }, (_, index) => ({
    members: {
      Year: "FY2027",
      Entity: index === 50 ? "Geneva" : "Zurich",
      Account: "Margin",
    },
    value: { type: "RatioLiteral", decimal: "0.123456789012" },
  }));
  const text = JSON.stringify({
    ...base,
    definitionResult: {
      kind: "CalculatedMember",
      definitionId: "margin",
      evaluation: "dynamic",
      persisted: false,
      rowCount: 51,
      rows,
      bindings: {},
    },
  });
  render(<PythonImpactView complete sourceDigest={digest} text={text} />);
  const table = screen.getByRole("table", { name: "Calculated test values" });
  expect(
    within(table).getByRole("columnheader", { name: "Entity" }),
  ).toBeInTheDocument();
  expect(
    within(table).queryByRole("columnheader", { name: "Year" }),
  ).toBeNull();
  expect(table).toHaveAccessibleDescription(/Year FY2027/);
  expect(table).toHaveAccessibleDescription(/Account Margin/);
  expect(table).not.toHaveAccessibleDescription(/Zurich/);
  expect(screen.getAllByText("FY2027")).toHaveLength(1);
  expect(within(table).getAllByText("0.123456789012")).toHaveLength(50);
  fireEvent.click(
    screen.getByRole("button", { name: "Next calculated values" }),
  );
  expect(
    within(table).getByRole("rowheader", { name: "Geneva" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Values 51–51 of 51")).toBeInTheDocument();
  expect(
    screen.queryByRole("table", { name: "Before and after effects" }),
  ).toBeNull();
  expect(
    screen.queryByRole("navigation", { name: "Cell effects pages" }),
  ).toBeNull();
  expect(
    screen.queryByRole("region", { name: "Tested rule parameters" }),
  ).toBeNull();
});

it("preserves missing and later-introduced dimensions without inventing a shared value", () => {
  const rows = [
    {
      seriesKey: "one",
      members: { Year: "FY2027", Entity: "Zurich" },
      before: { present: false },
      after: { present: true, amount: "0.00000000" },
      delta: "0.00000000",
    },
    {
      seriesKey: "two",
      members: { Year: "FY2027", Account: "Revenue" },
      before: { present: false },
      after: { present: true, amount: "99999999999999999.12345678" },
      delta: "99999999999999999.12345678",
    },
  ];
  render(
    <PythonImpactView complete sourceDigest={digest} text={artifact(rows)} />,
  );
  const table = screen.getByRole("table", { name: "Before and after effects" });
  expect(table).toHaveAccessibleDescription("Year FY2027");
  expect(within(table).getAllByText("Not specified")).toHaveLength(2);
  expect(
    within(table).getByRole("columnheader", { name: "Account" }),
  ).toBeInTheDocument();
  expect(
    within(table).getByRole("columnheader", { name: "Entity" }),
  ).toBeInTheDocument();
  expect(within(table).getAllByText("0.00000000")).toHaveLength(2);
  expect(within(table).getAllByText("99999999999999999.12345678")).toHaveLength(
    2,
  );
  expect(screen.queryByRole("button", { name: "Next cells" })).toBeNull();
});

it("distinguishes confirmed zero effects, zero calculated values and incomplete results", () => {
  const base = JSON.parse(artifact([]));
  const { rerender } = render(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify(base)}
    />,
  );
  expect(
    screen.getByText("This test has no cell effects."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  const calc = {
    kind: "CalculatedMember",
    definitionId: "empty",
    evaluation: "dynamic",
    persisted: false,
    rowCount: 0,
    rows: [],
    bindings: {},
  };
  rerender(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify({ ...base, definitionResult: calc })}
    />,
  );
  expect(
    screen.getByText("No calculated values were returned for this selection."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("table")).toBeNull();
  rerender(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify({
        ...base,
        counts: { selected: 1, changed: 1, created: 1, cleared: 0 },
      })}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Cell effect details are incomplete.",
  );
  expect(screen.queryByText("This test has no cell effects.")).toBeNull();
  rerender(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={JSON.stringify({
        ...base,
        definitionResult: { ...calc, rowCount: 1 },
      })}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The tested calculation result is incomplete.",
  );
  rerender(
    <PythonImpactView
      complete={false}
      sourceDigest={digest}
      text={JSON.stringify(base)}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "incomplete or no longer matches",
  );
  expect(screen.queryByText("This test has no cell effects.")).toBeNull();
});

it("starts a different effect result on its first page with its own context", () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    seriesKey: String(i),
    members: { Account: `account-${i}`, Year: "FY2027" },
    before: { present: false },
    after: { present: true, amount: "1.00000000" },
    delta: "1.00000000",
  }));
  const { rerender } = render(
    <PythonImpactView complete sourceDigest={digest} text={artifact(rows)} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Next cells" }));
  expect(screen.getByText("Cells 51–51 of 51")).toBeInTheDocument();
  rerender(
    <PythonImpactView
      complete
      sourceDigest={digest}
      text={artifact(
        rows.map((row) => ({
          ...row,
          members: { ...row.members, Year: "FY2028" },
        })),
      )}
    />,
  );
  expect(screen.getByText("Cells 1–50 of 51")).toBeInTheDocument();
  expect(screen.getByText("FY2028")).toBeInTheDocument();
  expect(screen.queryByText("FY2027")).toBeNull();
});
