import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  editTextareaText,
  MetadataTextValue,
  textareaText,
} from "./metadata-text";

it("preserves untouched mixed line endings through a visible-text edit", () => {
  const source = "First\r\nSecond\rThird\n🧮";
  expect(textareaText(source)).toBe("First\nSecond\nThird\n🧮");
  expect(editTextareaText(source, textareaText(source))).toBe(source);
  expect(editTextareaText(source, "First\nSecond revised\nThird\n🧮")).toBe(
    "First\r\nSecond revised\rThird\n🧮",
  );
  expect(editTextareaText(source, "First\nSecond\nThird\n🧮 done")).toBe(
    source + " done",
  );
  expect(editTextareaText(source, "First\nInserted\nSecond\nThird\n🧮")).toBe(
    "First\r\nInserted\nSecond\rThird\n🧮",
  );
  expect(editTextareaText(source, "FirstThird\n🧮")).toBe("FirstThird\n🧮");
  expect(editTextareaText(source, "")).toBe("");
  expect(editTextareaText("", "New\ntext")).toBe("New\ntext");
});

it("reads exact text without passing editing or clipboard events to the table, then returns focus", () => {
  const edit = vi.fn();
  const text = "  Line one\r\nLine two\rLine three\nLine four 🧮  ";
  render(
    <div
      onClick={edit}
      onDoubleClick={edit}
      onMouseDown={edit}
      onPointerDown={edit}
      onKeyDown={edit}
      onCopy={edit}
      onCut={edit}
      onPaste={edit}
    >
      <MetadataTextValue text={text} label="Planning note for Revenue" />
    </div>,
  );
  const trigger = screen.getByRole("button", {
    name: "Read full text: Planning note for Revenue",
  });
  trigger.focus();
  fireEvent.pointerDown(trigger);
  fireEvent.mouseDown(trigger);
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Full text" });
  expect(dialog).toHaveAccessibleDescription("Planning note for Revenue");
  const content = within(dialog).getByRole("region", { name: "Text value" });
  expect(content.textContent).toBe(text);
  expect(content).toHaveFocus();
  fireEvent.pointerDown(content);
  fireEvent.mouseDown(content);
  fireEvent.click(content);
  fireEvent.doubleClick(content);
  fireEvent.keyDown(content, { key: "End" });
  expect(fireEvent.copy(content)).toBe(true);
  expect(fireEvent.cut(content)).toBe(true);
  expect(fireEvent.paste(content)).toBe(true);
  expect(edit).not.toHaveBeenCalled();
  fireEvent.keyDown(content, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
  expect(edit).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
});

it.each(["value", "context"])(
  "withdraws an obsolete reader when its %s changes without reopening on return",
  (change) => {
    const text = "Line one\nLine two\nLine three\nLine four";
    const label = "Planning note for Revenue";
    const view = render(<MetadataTextValue text={text} label={label} />);
    fireEvent.click(
      screen.getByRole("button", { name: `Read full text: ${label}` }),
    );
    view.rerender(
      <MetadataTextValue
        text={change === "value" ? text + " revised" : text}
        label={change === "context" ? "Planning note for Cost" : label}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<MetadataTextValue text={text} label={label} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<MetadataTextValue text="short text" label={label} />);
    expect(screen.queryByRole("button")).toBeNull();
  },
);
