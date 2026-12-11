import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  AttributeTextChoices,
  allowedAttributeTextValues,
} from "./AttributeTextChoices";

const exact = "Line one\r\nLine two";
const choices = [
  exact,
  "Line one\nLine two",
  "  Padded  ",
  ...Array.from({ length: 997 }, (_, i) => `Category ${i}`),
];
const props = {
  choices,
  value: null,
  name: "Planning category",
  context: "Member · Plan",
  disabled: false,
};

it("explains over-limit choices without changing the draft and counts Unicode code points", () => {
  const change = vi.fn();
  render(
    <AttributeTextChoices
      {...props}
      choices={["US", "EMEA", "😀A", "\r\n"]}
      maximumLength={2}
      onChange={change}
    />,
  );
  const opener = screen.getByRole("button", { name: "Choose allowed value" });
  opener.focus();
  fireEvent.click(opener);
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "EMEA" } });
  const unavailable = screen.getByRole("button", { name: "EMEA" });
  expect(unavailable).toHaveAttribute("aria-disabled", "true");
  expect(unavailable).toHaveAccessibleDescription(
    "Exceeds the 2-character limit.",
  );
  unavailable.focus();
  expect(unavailable).toHaveFocus();
  fireEvent.click(unavailable);
  expect(change).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(search).toHaveValue("EMEA");
  fireEvent.change(search, { target: { value: "😀" } });
  fireEvent.click(screen.getByRole("button", { name: "😀A" }));
  expect(change).toHaveBeenCalledExactlyOnceWith("😀A");
  expect(opener).toHaveFocus();
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: '"\\r\\n"' }));
  expect(change).toHaveBeenLastCalledWith("\r\n");
});

it("ends an open selection when its length limit changes and does not revive it", () => {
  const change = vi.fn();
  const view = render(
    <AttributeTextChoices {...props} maximumLength={2} onChange={change} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  view.rerender(
    <AttributeTextChoices {...props} maximumLength={4} onChange={change} />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(
    <AttributeTextChoices {...props} maximumLength={2} onChange={change} />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

it.each([undefined, null, "2"])(
  "preserves choices when no numeric length limit is defined (%s)",
  (maximumLength) => {
    const change = vi.fn();
    render(
      <AttributeTextChoices
        {...props}
        choices={["EMEA"]}
        maximumLength={maximumLength}
        onChange={change}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Choose allowed value" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "EMEA" }));
    expect(change).toHaveBeenCalledExactlyOnceWith("EMEA");
  },
);

it("explains a list with no usable value without discarding the list or current text", () => {
  const change = vi.fn();
  render(
    <AttributeTextChoices
      {...props}
      choices={["EMEA"]}
      value="EMEA"
      maximumLength={2}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  expect(
    screen.getByText(/No listed values fit the 2-character limit/),
  ).toBeVisible();
  const option = screen.getByRole("button", { name: "EMEA" });
  expect(option).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(option);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(change).not.toHaveBeenCalled();
});

it("browses a bounded long list without changing the draft and chooses the original exact string", () => {
  const change = vi.fn();
  render(<AttributeTextChoices {...props} onChange={change} />);
  const opener = screen.getByRole("button", { name: "Choose allowed value" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", {
    name: "Choose Planning category",
  });
  const search = within(dialog).getByRole("searchbox", {
    name: "Find allowed values",
  });
  expect(search).toHaveFocus();
  expect(
    within(dialog).getAllByRole("button", { pressed: false }),
  ).toHaveLength(8);
  fireEvent.click(within(dialog).getByRole("button", { name: "Next" }));
  fireEvent.change(search, { target: { value: "Category 996" } });
  expect(
    within(dialog).getByRole("button", { name: "Category 996" }),
  ).toBeVisible();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(opener).toHaveFocus();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(opener);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Line one" },
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: '"Line\\u0020one\\r\\nLine\\u0020two"',
    }),
  );
  expect(change).toHaveBeenCalledExactlyOnceWith(exact);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(opener).toHaveFocus();
});

it("closes when the definition or authority changes and never reopens an old choice session", () => {
  const change = vi.fn();
  const view = render(<AttributeTextChoices {...props} onChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  view.rerender(<AttributeTextChoices {...props} disabled onChange={change} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<AttributeTextChoices {...props} onChange={change} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  view.rerender(
    <AttributeTextChoices
      {...props}
      choices={["Replacement"]}
      onChange={change}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<AttributeTextChoices {...props} onChange={change} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

it("preserves whitespace and renders no chooser for unrestricted or non-Text attributes", () => {
  const change = vi.fn();
  render(
    <AttributeTextChoices
      {...props}
      choices={["  Padded  "]}
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose allowed value" }));
  fireEvent.click(
    screen.getByRole("button", {
      name: '"\\u0020\\u0020Padded\\u0020\\u0020"',
    }),
  );
  expect(change).toHaveBeenCalledExactlyOnceWith("  Padded  ");
  for (const constraints of [
    undefined,
    {},
    { allowedValues: null },
    { allowedValues: [] },
  ])
    expect(
      allowedAttributeTextValues({
        value_type: "Text",
        validation_constraints: constraints,
      }),
    ).toEqual([]);
  expect(
    allowedAttributeTextValues({
      value_type: "Decimal",
      validation_constraints: { allowedValues: ["1"] },
    }),
  ).toEqual([]);
});
