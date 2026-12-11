import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ImportChangeReview, validateImportReview } from "./ImportChangeReview";

const review = {
  format: "openepm-source-change-review-v1",
  mode: "replace",
  scopeMembers: { Department: "D1", Period: "P1" },
  scopeAll: false,
  periodSelection: null,
  metadataRevision: 3,
  dataRevision: 5,
  commitRevision: 9,
  sampleLimitPerAction: 20,
  setsComplete: true,
  clearsComplete: true,
  readRestricted: false,
  examples: [
    {
      action: "set",
      members: { Department: "D1", Period: "P1", Measure: "Cost" },
      valueKind: "numeric",
      sourceRef: "row-1",
      before: { present: false },
      after: { present: true, amount: "0.00000000" },
    },
    {
      action: "set",
      members: { Department: "D1", Period: "P1", Measure: "Comment" },
      valueKind: "text",
      sourceRef: "row-2",
      before: { present: false },
      after: { present: true, text: "" },
    },
    {
      action: "clear",
      members: { Department: "D1", Period: "P1", Measure: "Old" },
      valueKind: "numeric",
      sourceRef: null,
      before: { present: true, amount: "100.00000001" },
      after: { present: false },
    },
  ],
};

describe("typed import change review", () => {
  it("shows exact business coordinates, present zero, empty text and omitted clears distinctly", () => {
    render(
      <ImportChangeReview
        review={validateImportReview(review, "replace", {
          setCount: 2,
          clearCount: 1,
        })}
      />,
    );
    expect(screen.getByText("0.00000000")).toBeInTheDocument();
    expect(screen.getByText("Empty text (present)")).toBeInTheDocument();
    expect(screen.getByText("100.00000001")).toBeInTheDocument();
    expect(screen.getByText("Clear omitted value")).toBeInTheDocument();
    expect(screen.getByText("Old").closest("dl")).toHaveTextContent(
      "Measure:Old",
    );
    expect(
      screen.getByLabelText("Members shared by displayed examples"),
    ).toHaveTextContent("DepartmentD1PeriodP1");
    fireEvent.click(
      screen.getByRole("button", { name: "Show full coordinates" }),
    );
    expect(screen.getByText("Old").closest("dl")).toHaveTextContent(
      "Department:D1Period:P1Measure:Old",
    );
    expect(screen.getAllByText("Absent")).toHaveLength(3);
  });
  it("does not describe a bounded or restricted sample as all changes", () => {
    render(
      <ImportChangeReview
        review={validateImportReview(
          { ...review, setsComplete: false, readRestricted: true },
          "replace",
          { setCount: 3, clearCount: 1 },
        )}
      />,
    );
    expect(
      screen.queryByText("All changes are shown."),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Some examples are withheld/)).toBeInTheDocument();
  });
  it("refuses float-coerced amounts, changed mode and contradictory presence", () => {
    expect(() =>
      validateImportReview(review, "merge", { setCount: 2, clearCount: 1 }),
    ).toThrow("INVALID_SOURCE_CHANGE_REVIEW");
    for (const after of [
      { present: true, amount: 0 },
      { present: false, amount: "0" },
      { present: true, amount: "NaN" },
    ])
      expect(() =>
        validateImportReview(
          { ...review, examples: [{ ...review.examples[0], after }] },
          "replace",
          { setCount: 2, clearCount: 1 },
        ),
      ).toThrow("INVALID_SOURCE_CHANGE_REVIEW");
    for (const example of [
      { ...review.examples[0], sourceRef: null },
      { ...review.examples[2], sourceRef: "row-3" },
    ])
      expect(() =>
        validateImportReview({ ...review, examples: [example] }, "replace", {
          setCount: 2,
          clearCount: 1,
        }),
      ).toThrow("INVALID_SOURCE_CHANGE_REVIEW");
  });
  it("rejects a claim of complete examples that does not match the full count", () => {
    expect(() =>
      validateImportReview(review, "replace", { setCount: 3, clearCount: 1 }),
    ).toThrow("INVALID_SOURCE_CHANGE_REVIEW_COMPLETENESS");
  });
  it.each([{ Department: "Other", Period: "P1" }, { Department: "D1" }])(
    "refuses an example outside the fixed destination scope %j",
    (coordinate) => {
      expect(() =>
        validateImportReview(
          {
            ...review,
            examples: [
              { ...review.examples[0], members: coordinate },
              ...review.examples.slice(1),
            ],
          },
          "replace",
          { setCount: 2, clearCount: 1 },
        ),
      ).toThrow(
        "A change example falls outside the selected destination scope.",
      );
    },
  );
  it("shows linked supporting-detail removal beside the exact numeric clear", () => {
    const detailed = {
      ...review,
      examples: [
        {
          ...review.examples[2],
          companionChanges: [
            {
              valueKind: "detail",
              before: {
                present: true,
                amount: "100.00000001",
                items: [
                  { description: "Travel", amount: "60.00000001" },
                  { description: "Training", amount: "40" },
                ],
              },
              after: { present: false },
            },
          ],
        },
      ],
    };
    render(
      <ImportChangeReview
        review={validateImportReview(detailed, "replace", {
          setCount: 0,
          clearCount: 1,
        })}
      />,
    );
    expect(screen.getByText("Travel: 60.00000001")).toBeInTheDocument();
    expect(screen.getByText("Training: 40")).toBeInTheDocument();
    expect(screen.getAllByText(/Linked detail/)).toHaveLength(2);
  });
});

it.each(["📈", "e\u0301", "👩🏽‍💻"])(
  "keeps %s intact in compact and expanded import text",
  (character) => {
    const text = "a".repeat(179) + character + '\r\n café, "東京"  ';
    render(
      <ImportChangeReview
        review={validateImportReview(
          {
            ...review,
            examples: [
              { ...review.examples[1], after: { present: true, text } },
            ],
          },
          "replace",
          { setCount: 1, clearCount: 0 },
        )}
      />,
    );
    const toggle = screen.getByRole("button", {
      name: "Read full text: After change · Department: D1; Period: P1; Measure: Comment",
    });
    expect(
      toggle.parentElement?.querySelector(".metadata-text-content")
        ?.textContent,
    ).toBe(text);
    fireEvent.click(toggle);
    const dialog = screen.getByRole("dialog", { name: "Full text" });
    expect(dialog).toHaveAccessibleDescription(
      "After change · Department: D1; Period: P1; Measure: Comment",
    );
    expect(screen.getByRole("region", { name: "Text value" }).textContent).toBe(
      text,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(toggle).toHaveFocus();
    // One example has no repeated context to factor out.
    expect(
      screen.queryByRole("button", { name: "Show full coordinates" }),
    ).toBeNull();
    expect(screen.getByText("Comment").closest("dl")).toHaveTextContent(
      "Department:D1Period:P1Measure:Comment",
    );
  },
);

it("does not promote differing or omitted members into shared example context", () => {
  const examples = [
    {
      ...review.examples[0],
      members: { Entity: "E1", Period: "P1", Account: "A" },
    },
    {
      ...review.examples[1],
      members: { Entity: "E1", Period: "P2", Account: "B" },
    },
    { ...review.examples[2], members: { Entity: "E1", Account: "C" } },
  ];
  render(
    <ImportChangeReview
      review={validateImportReview(
        { ...review, scopeAll: true, scopeMembers: {}, examples },
        "replace",
        { setCount: 2, clearCount: 1 },
      )}
    />,
  );
  const common = screen.getByLabelText("Members shared by displayed examples");
  expect(common).toHaveTextContent("EntityE1");
  expect(common).not.toHaveTextContent("Period");
  expect(screen.getByText("A").closest("dl")).toHaveTextContent(
    "Period:P1Account:A",
  );
  expect(screen.getByText("B").closest("dl")).toHaveTextContent(
    "Period:P2Account:B",
  );
  expect(screen.getByText("C").closest("dl")).toHaveTextContent("Account:C");
  fireEvent.click(
    screen.getByRole("button", { name: "Show full coordinates" }),
  );
  expect(screen.getByText("C").closest("dl")).toHaveTextContent(
    "Entity:E1Account:C",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Show differing members" }),
  );
  expect(screen.getByText("C").closest("dl")).toHaveTextContent("Account:C");
});

it("rejects excess samples per action and duplicate coordinate-kind examples", () => {
  const examples = Array.from({ length: 21 }, (_, index) => ({
    ...review.examples[0],
    members: { ...review.scopeMembers, Measure: `M${index}` },
  }));
  expect(() =>
    validateImportReview({ ...review, examples }, "replace", {
      setCount: 21,
      clearCount: 0,
    }),
  ).toThrow("INVALID_SOURCE_CHANGE_REVIEW_COMPLETENESS");
  expect(() =>
    validateImportReview(
      { ...review, examples: [review.examples[0], review.examples[0]] },
      "replace",
      { setCount: 2, clearCount: 0 },
    ),
  ).toThrow("INVALID_SOURCE_CHANGE_REVIEW_DUPLICATE");
});
