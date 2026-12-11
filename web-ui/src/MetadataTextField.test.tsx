import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MetadataTextArea, MetadataTextInput } from "./MetadataTextField";

it.each(["input", "textarea"])(
  "preserves full Unicode %s entry with an associated limit error and stable label",
  (kind) => {
    const changed = vi.fn();
    const initial = "𠀀".repeat(200);
    function Field() {
      const [value, setValue] = useState(initial);
      const Control = kind === "input" ? MetadataTextInput : MetadataTextArea;
      return (
        <label>
          Display name
          <Control
            aria-label="Display name"
            limit={200}
            value={value}
            aria-describedby="name-hint"
            onValueChange={(next) => {
              changed(next);
              setValue(next);
            }}
          />
          <span id="name-hint">Name shown in the model.</span>
        </label>
      );
    }
    render(<Field />);
    const field = screen.getByRole("textbox", { name: "Display name" });
    expect(field).toHaveValue(initial);
    expect(field).not.toHaveAttribute("maxlength");
    expect(field).not.toHaveAttribute("aria-invalid");
    fireEvent.change(field, { target: { value: initial + "X" } });
    expect(changed).toHaveBeenLastCalledWith(initial + "X");
    expect(field).toHaveValue(initial + "X");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleName("Display name");
    expect(field).toHaveAccessibleDescription(
      "Name shown in the model. 201 characters; use 200 or fewer.",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "201 characters; use 200 or fewer.",
    );
    fireEvent.change(field, { target: { value: initial } });
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("status")).toBeNull();
  },
);

it("keeps unchanged CRLF spans and the raw description bound while editing the visible text", () => {
  const changed = vi.fn();
  const initial = "A\r\n" + "x".repeat(497);
  function Field() {
    const [value, setValue] = useState(initial);
    return (
      <MetadataTextArea
        aria-label="Description"
        limit={500}
        value={value}
        onValueChange={(next) => {
          changed(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Field />);
  const field = screen.getByRole("textbox", { name: "Description" });
  expect(field).toHaveValue("A\n" + "x".repeat(497));
  fireEvent.change(field, { target: { value: "B\n" + "x".repeat(497) } });
  expect(changed).toHaveBeenLastCalledWith("B\r\n" + "x".repeat(497));
  expect(field).not.toHaveAttribute("aria-invalid");
  fireEvent.change(field, { target: { value: "B\n" + "x".repeat(498) } });
  expect(changed).toHaveBeenLastCalledWith("B\r\n" + "x".repeat(498));
  expect(field).toHaveAccessibleDescription(
    "501 characters; use 500 or fewer.",
  );
});
