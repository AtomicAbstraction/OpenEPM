import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { MemberListCriteria, MemberListDefinition } from "./MemberListCriteria";
import type { MemberListSummary } from "./member-list-data";

function saved(expression: unknown): MemberListSummary {
  return {
    listId: "operating",
    name: "Operating accounts",
    dimensionId: "Account",
    status: "Active",
    stateToken: "current",
    canonicalDigest: "digest",
    definition: { expression },
  } as MemberListSummary;
}

it("keeps inspection context visible and exact criteria available without duplicating the result preview", () => {
  const item = saved({ kind: "explicit", memberIds: ["Revenue", "Costs"] });
  const { container, rerender } = render(
    <MemberListCriteria selected={item} compact />,
  );
  expect(screen.getByText("Account")).toBeVisible();
  expect(screen.getByText("Active")).toBeVisible();
  const disclosure = container.querySelector<HTMLDetailsElement>(
    ".member-list-criteria-disclosure",
  )!;
  expect(disclosure).not.toHaveAttribute("open");
  expect(disclosure.querySelector("summary")).toHaveTextContent(
    "Saved criteria Selected members · 2",
  );
  expect(screen.getByText("Revenue")).not.toBeVisible();
  disclosure.open = true;
  expect(screen.getByText("Revenue")).toBeVisible();
  expect(screen.getByText("Costs")).toBeVisible();
  rerender(
    <MemberListCriteria
      selected={{
        ...item,
        stateToken: "next",
        definition: { expression: { kind: "explicit", memberIds: ["New"] } },
      }}
      compact
    />,
  );
  expect(
    container.querySelector(".member-list-criteria-disclosure"),
  ).not.toHaveAttribute("open");
  expect(screen.queryByText("Revenue")).not.toBeInTheDocument();
});

it("keeps unknown declarations inspectable exactly instead of inventing a partial input table", () => {
  const definition = {
    ...saved({ kind: "future-selector", exact: "0.1234567890123456789" })
      .definition,
    parameters: [
      {
        name: "Region",
        type: "String",
        required: true,
        futureConstraint: ["EMEA"],
      },
    ],
    futureOption: false,
  };
  const { container } = render(
    <MemberListDefinition definition={definition} current contextError="" />,
  );
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(
    screen.getByText(
      "Input declarations are available in the complete definition below.",
    ),
  ).toBeVisible();
  expect(container.querySelector("pre")).toBeNull();
  const disclosure = screen
    .getByText("Complete definition as JSON")
    .closest("details")!;
  disclosure.open = true;
  fireEvent(disclosure, new Event("toggle"));
  expect(JSON.parse(container.querySelector("pre")!.textContent!)).toEqual(
    definition,
  );
});

it("distinguishes no saved inputs from a bounded keyboard-scrollable declaration list", () => {
  const { rerender } = render(
    <MemberListDefinition
      definition={{ parameters: [] }}
      current
      contextError=""
    />,
  );
  expect(screen.getByText("This list has no inputs.")).toBeVisible();
  rerender(
    <MemberListDefinition
      definition={{
        parameters: Array.from({ length: 100 }, (_, i) => ({
          name: `Input${i}`,
          type: "String",
          required: i === 99,
        })),
      }}
      current
      contextError=""
    />,
  );
  expect(screen.getByRole("region", { name: "Saved inputs" })).toHaveAttribute(
    "tabindex",
    "0",
  );
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(
    101,
  );
  expect(screen.getByRole("row", { name: "Input99 String Yes" })).toBeVisible();
});

it("exposes exact members and nested set roles without opening JSON", () => {
  render(
    <MemberListCriteria
      selected={saved({
        kind: "difference",
        source: {
          kind: "union",
          items: [
            { kind: "explicit", memberIds: ["Revenue", "Costs"] },
            { kind: "parameter", name: "Target" },
          ],
        },
        subtract: { kind: "explicit", memberIds: ["Closed"] },
      })}
    />,
  );
  const outline = screen.getByRole("list", { name: "Selection criteria" });
  expect(within(outline).getByText("Revenue")).toBeVisible();
  expect(within(outline).getByText("Costs")).toBeVisible();
  expect(within(outline).getByText("Closed")).toBeVisible();
  expect(within(outline).getByText("From")).toBeVisible();
  expect(within(outline).getByText("Exclude")).toBeVisible();
  expect(within(outline).getByText("Member input · Target")).toBeVisible();
});

it("does not mount serialized criteria while the disclosure is closed", () => {
  const { container } = render(
    <MemberListCriteria
      selected={saved({ kind: "explicit", memberIds: ["Revenue"] })}
    />,
  );
  expect(container.querySelector("pre")).toBeNull();
  fireEvent.click(screen.getByText("Full criteria"));
  // Native details toggles are exercised in the browser; dispatch the event
  // explicitly in JSDOM, which does not implement their default activation.
  const disclosure = screen.getByText("Full criteria").closest("details")!;
  disclosure.open = true;
  fireEvent(disclosure, new Event("toggle"));
  expect(container.querySelector("pre")).toHaveTextContent('"Revenue"');
});

it("pages a large literal set in exact saved order and resets when another definition opens", () => {
  const ids = Array.from({ length: 10_000 }, (_, i) => `Account-${i}`);
  const item = saved({ kind: "explicit", memberIds: ids });
  const { container, rerender } = render(
    <MemberListCriteria selected={item} />,
  );
  expect(container.querySelectorAll("ol > li")).toHaveLength(5);
  const detail = screen
    .getByText("Show all 10,000 member IDs")
    .closest("details")!;
  detail.open = true;
  fireEvent(detail, new Event("toggle"));
  expect(container.querySelectorAll("ol > li")).toHaveLength(100);
  fireEvent.click(screen.getByRole("button", { name: "Next IDs" }));
  expect(container.querySelector("ol")).toHaveAttribute("start", "101");
  expect(container.querySelector("ol > li")).toHaveTextContent("Account-100");
  expect(
    screen.queryByText("Account-0", { exact: true }),
  ).not.toBeInTheDocument();
  rerender(
    <MemberListCriteria
      selected={{
        ...item,
        stateToken: "next",
        definition: {
          expression: { kind: "explicit", memberIds: ["NewAccount"] },
        },
      }}
    />,
  );
  expect(screen.getByText("NewAccount")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Next IDs" }),
  ).not.toBeInTheDocument();
});

it("distinguishes order, common members and exclusions while retaining exact navigation scope", () => {
  render(
    <MemberListCriteria
      selected={saved({
        kind: "order",
        by: "name",
        direction: "descending",
        attributeId: null,
        source: {
          kind: "intersection",
          items: [
            {
              kind: "navigation",
              operation: "descendants",
              scope: "hierarchy",
              hierarchyId: "Reporting",
              anchor: { memberId: "Total", pathRelationshipIds: ["P1", "P2"] },
              includeSelf: true,
              allParents: false,
            },
            {
              kind: "attribute",
              attributeId: "Open",
              operator: "eq",
              value: true,
            },
          ],
        },
      })}
    />,
  );
  const criteria = screen.getByRole("list", { name: "Selection criteria" });
  expect(
    within(criteria).getByText("Order by name · descending"),
  ).toBeVisible();
  expect(within(criteria).getByText("Keep members in common")).toBeVisible();
  expect(criteria).toHaveTextContent("Reporting");
  expect(criteria).toHaveTextContent("P1 / P2");
  expect(criteria).toHaveTextContent("including self where applicable");
  expect(criteria).toHaveTextContent("Open equals true");
});

it("declines unknown or excessive structures instead of inventing a partial outline", () => {
  const { rerender } = render(
    <MemberListCriteria selected={saved({ kind: "future-selector" })} />,
  );
  expect(
    screen.getByText(
      "A readable summary is unavailable for these saved criteria.",
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("list", { name: "Selection criteria" }),
  ).not.toBeInTheDocument();
  let expression: unknown = { kind: "explicit", memberIds: ["Account"] };
  for (let i = 0; i < 18; i++)
    expression = {
      kind: "order",
      source: expression,
      by: "name",
      direction: "ascending",
      attributeId: null,
    };
  rerender(<MemberListCriteria selected={saved(expression)} />);
  expect(
    screen.getByText(
      "A readable summary is unavailable for these saved criteria.",
    ),
  ).toBeVisible();
});
