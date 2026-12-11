import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { AttributeConstraintsEditor } from "./AttributeConstraintsEditor";
import { ViewMemoryProvider } from "./view-memory";

const dimensions = [
  { dimension_id: "Entity", name: "Reporting entities", status: "Active" },
];
function setup(
  initial = "{}",
  type: "Text" | "Decimal" | "Boolean" | "MemberReference" = "Text",
) {
  const changed = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    const [valueType, setType] = useState(type);
    return (
      <>
        <select
          aria-label="Type"
          value={valueType}
          onChange={(e) => setType(e.target.value as typeof type)}
        >
          {["Text", "Decimal", "Boolean", "MemberReference"].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <AttributeConstraintsEditor
          label="Code"
          viewOwner="test-app-authority"
          valueType={valueType}
          value={value}
          dimensions={dimensions}
          disabled={false}
          onChange={(next) => {
            changed(next);
            setValue(next);
          }}
        />
      </>
    );
  }
  render(<Host />);
  const raw = () =>
    (screen.getByLabelText("Code constraints") as HTMLTextAreaElement).value;
  const edit = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  return { changed, raw, edit };
}

it("preserves explicit nulls and exact text until the corresponding field is edited", () => {
  const initial = ' { "allowedValues": null, "maximumLength": null } ';
  const { raw, edit, changed } = setup(initial);
  expect(changed).not.toHaveBeenCalled();
  expect(raw()).toBe(initial);
  edit("Code maximum length", "40");
  expect(JSON.parse(raw())).toEqual({ allowedValues: null, maximumLength: 40 });
  edit("Code allowed text", "listed");
  expect(JSON.parse(raw())).toEqual({ allowedValues: [], maximumLength: 40 });
  expect(screen.getByText(/Any text is allowed until/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add value" }));
  expect(screen.getByLabelText("Code allowed value 1")).toHaveFocus();
  edit("Code allowed value 1", " Zürich \nreported\n");
  expect(JSON.parse(raw()).allowedValues).toEqual([" Zürich \nreported\n"]);
  edit("Code maximum length", "-");
  expect(screen.getByLabelText("Code maximum length")).toHaveValue("-");
  expect(JSON.parse(raw()).maximumLength).toBe("-");
  edit("Code maximum length", "50");
  expect(JSON.parse(raw()).allowedValues).toEqual([" Zürich \nreported\n"]);
});

it("locates an over-limit entry beyond the first page without changing search, list order or exact text", () => {
  const allowedValues = [
    ...Array.from({ length: 23 }, (_, i) => String(i).padStart(2, "0")),
    "EMEA",
    "😀A",
    "\r\n",
  ];
  const initial = JSON.stringify({ allowedValues, maximumLength: 2 });
  const { raw, edit, changed } = setup(initial);
  edit("Code find a value", "EMEA");
  fireEvent.click(screen.getByRole("button", { name: "Go to value 24" }));
  const field = screen.getByLabelText("Code allowed value 24");
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription(
    expect.stringContaining("Exceeds the 2-character limit."),
  );
  expect(screen.getByLabelText("Code find a value")).toHaveValue("EMEA");
  expect(changed).not.toHaveBeenCalled();
  expect(raw()).toBe(initial);
  edit("Code allowed value 24", "EU");
  expect(screen.queryByRole("button", { name: /Go to value/ })).toBeNull();
  expect(JSON.parse(raw())).toEqual({
    allowedValues: allowedValues.map((v, i) => (i === 23 ? "EU" : v)),
    maximumLength: 2,
  });
  edit("Code maximum length", "1");
  fireEvent.click(screen.getByRole("button", { name: "Go to value 1" }));
  expect(screen.getByLabelText("Code allowed value 1")).toHaveFocus();
  expect(screen.getByLabelText("Code find a value")).toHaveValue("EMEA");
  edit("Code maximum length", "-");
  expect(screen.queryByRole("button", { name: /Go to value/ })).toBeNull();
  expect(JSON.parse(raw()).maximumLength).toBe("-");
});

it("allows read-only users to locate an unavailable value without changing the definition", () => {
  const change = vi.fn();
  render(
    <AttributeConstraintsEditor
      label="Read only"
      viewOwner="read-only"
      valueType="Text"
      value={JSON.stringify({ maximumLength: 2, allowedValues: ["EMEA"] })}
      dimensions={dimensions}
      disabled={false}
      readOnly
      onChange={change}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Go to value 1" }));
  expect(screen.getByLabelText("Read only allowed value 1")).toHaveFocus();
  expect(screen.getByLabelText("Read only allowed value 1")).toHaveAttribute(
    "readonly",
  );
  expect(change).not.toHaveBeenCalled();
});

it("preserves decimal spelling, unfinished bounds and incompatible keys through type changes", () => {
  const { raw, edit } = setup(
    '{"minimum":"-0.12500001","maximum":"9007199254740993.00000002"}',
    "Decimal",
  );
  expect(screen.getByLabelText("Code maximum")).toHaveValue(
    "9007199254740993.00000002",
  );
  edit("Code minimum", "-");
  edit("Type", "Boolean");
  expect(JSON.parse(raw())).toEqual({
    minimum: "-",
    maximum: "9007199254740993.00000002",
  });
  expect(screen.getByRole("button", { name: "Remove minimum" })).toBeVisible();
  edit("Type", "Decimal");
  expect(screen.getByLabelText("Code minimum")).toHaveValue("-");
  edit("Code minimum", "-0.12500001");
  edit("Code maximum", "");
  expect(JSON.parse(raw())).toEqual({ minimum: "-0.12500001" });
});

it("retains malformed, ambiguous and unrepresentable JSON verbatim until explicitly edited", () => {
  const { raw, edit, changed } = setup('{"minimum":');
  expect(changed).not.toHaveBeenCalled();
  for (const text of [
    '{"maximumLength":9007199254740993}',
    '{"maximumLength":-0}',
    '{"maximumLength":4,"maximumLength":8}',
    '{"allowedValues":[true]}',
    '{"maximumLength":{"count":4}}',
    '{"minimum":null}',
  ]) {
    edit("Code constraints", text);
    expect(raw()).toBe(text);
    expect(
      screen.queryByLabelText("Code maximum length"),
    ).not.toBeInTheDocument();
  }
  edit("Code constraints", '{"maximumLength":30}');
  expect(screen.getByLabelText("Code maximum length")).toHaveValue("30");
});

it("bounds a thousand ordered choices and retains focus and exact values across pages and removal", () => {
  const values = Array.from(
    { length: 1000 },
    (_, i) => `Value ${i + 1}\n detail `,
  );
  const { raw, edit } = setup(JSON.stringify({ allowedValues: values }));
  expect(
    screen.getAllByRole("textbox", { name: /allowed value \d/ }),
  ).toHaveLength(20);
  expect(screen.getByRole("button", { name: "Add value" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Next values" }));
  expect(screen.getByLabelText("Code allowed value 21")).toHaveValue(
    values[20],
  );
  edit("Code allowed value 21", " Exact\nnew value ");
  values[20] = " Exact\nnew value ";
  expect(JSON.parse(raw()).allowedValues).toEqual(values);
  fireEvent.click(screen.getByRole("button", { name: "Code remove value 21" }));
  values.splice(20, 1);
  expect(screen.getByLabelText("Code allowed value 21")).toHaveFocus();
  expect(JSON.parse(raw()).allowedValues).toEqual(values);
  fireEvent.click(screen.getByRole("button", { name: "Add value" }));
  expect(screen.getByLabelText("Code allowed value 1000")).toHaveFocus();
  edit("Code allowed value 1000", "Last");
  expect(JSON.parse(raw()).allowedValues).toEqual([...values, "Last"]);
});

it("keeps an unavailable reference selected and uses the current dimension catalogue", () => {
  const { raw, edit, changed } = setup(
    '{"referenceDimensionId":"Archived"}',
    "MemberReference",
  );
  expect(changed).not.toHaveBeenCalled();
  expect(
    screen.getByRole("option", { name: "Archived — unavailable" }),
  ).toBeInTheDocument();
  expect(screen.getByLabelText("Code reference dimension")).toHaveValue(
    "Archived",
  );
  edit("Code reference dimension", "Entity");
  expect(JSON.parse(raw())).toEqual({ referenceDimensionId: "Entity" });
});

it("keeps the keyboard in the constraint editor when incompatible constraints are removed", () => {
  const { raw } = setup('{"minimum":"1","maximum":"2"}', "Boolean");
  const remove = screen.getByRole("button", { name: "Remove minimum" });
  remove.focus();
  fireEvent.click(remove);
  expect(screen.getByRole("button", { name: "Remove maximum" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Remove maximum" }));
  expect(screen.getByText("Edit JSON", { selector: "summary" })).toHaveFocus();
  expect(JSON.parse(raw())).toEqual({});
});

it("retains unchanged mixed line endings when an existing choice is edited", () => {
  const value = "North\r\nSouth\rEast";
  const { raw, edit } = setup(
    JSON.stringify({ allowedValues: [value, " Keep "] }),
  );
  expect(screen.getByLabelText("Code allowed value 1")).toHaveValue(
    "North\nSouth\nEast",
  );
  edit("Code allowed value 1", "North\nSouth\nEast updated");
  expect(JSON.parse(raw()).allowedValues).toEqual([
    value + " updated",
    " Keep ",
  ]);
});

it("finds across bounded pages without changing the ordered draft or removing an edited match", () => {
  const values = Array.from(
    { length: 1000 },
    (_, i) => `Division ${i + 1}\n Zürich `,
  );
  values[986] = "Treasury\r\nNorth\rEast";
  values[998] = " Treasury South ";
  const initial = JSON.stringify({ allowedValues: values });
  const { raw, edit, changed } = setup(initial);
  edit("Code find a value", "TREASURY");
  expect(
    screen.getByRole("status", { name: "Code value matches" }),
  ).toHaveTextContent("2 matches");
  expect(raw()).toBe(initial);
  expect(changed).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByLabelText("Code find a value"), {
    key: "Enter",
    isComposing: true,
  });
  expect(screen.queryByLabelText("Code allowed value 987")).toBeNull();
  fireEvent.keyDown(screen.getByLabelText("Code find a value"), {
    key: "Enter",
  });
  expect(screen.getByLabelText("Code allowed value 987")).toHaveFocus();
  expect(
    screen.getByRole("list", { name: "Code listed values" }),
  ).toHaveAttribute("start", "981");
  expect(
    screen.getAllByRole("textbox", { name: /allowed value \d/ }),
  ).toHaveLength(20);
  fireEvent.keyDown(screen.getByLabelText("Code allowed value 987"), {
    key: "F3",
  });
  expect(screen.getByLabelText("Code allowed value 999")).toHaveFocus();
  fireEvent.keyDown(screen.getByLabelText("Code allowed value 999"), {
    key: "F3",
    shiftKey: true,
  });
  const field = screen.getByLabelText("Code allowed value 987");
  expect(field).toHaveFocus();
  edit("Code allowed value 987", "Finance\nNorth\nEast");
  expect(screen.getByLabelText("Code allowed value 987")).toBe(field);
  expect(field).toHaveFocus();
  values[986] = "Finance\r\nNorth\rEast";
  expect(JSON.parse(raw()).allowedValues).toEqual(values);
  expect(
    screen.getByRole("status", { name: "Code value matches" }),
  ).toHaveTextContent("1 match");
  fireEvent.click(screen.getByRole("button", { name: "Find next" }));
  expect(screen.getByLabelText("Code allowed value 999")).toHaveFocus();
  edit("Code find a value", "not in the list");
  expect(
    screen.getByRole("status", { name: "Code value matches" }),
  ).toHaveTextContent("No matches");
  expect(screen.getByRole("button", { name: "Find next" })).toBeDisabled();
  expect(screen.getByLabelText("Code allowed value 987")).toHaveValue(
    "Finance\nNorth\nEast",
  );
  expect(JSON.parse(raw()).allowedValues).toEqual(values);
  edit("Code find a value", " Treasury South ");
  fireEvent.click(screen.getByRole("button", { name: "Find next" }));
  expect(screen.getByLabelText("Code allowed value 999")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Find next" }));
  expect(screen.getByLabelText("Code allowed value 999")).toHaveFocus();
  edit("Code find a value", "Treasury South  ");
  expect(
    screen.getByRole("status", { name: "Code value matches" }),
  ).toHaveTextContent("No matches");
});

it("keeps match navigation and add/remove focus correct when indices shift and raw JSON changes", () => {
  const values = Array.from({ length: 42 }, (_, i) => `Value ${i + 1}`);
  values[20] = "Match one";
  values[41] = "Match two";
  const { raw, edit } = setup(JSON.stringify({ allowedValues: values }));
  edit("Code find a value", "Match");
  fireEvent.click(screen.getByRole("button", { name: "Find previous" }));
  expect(screen.getByLabelText("Code allowed value 42")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Code remove value 41" }));
  expect(screen.getByLabelText("Code allowed value 41")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Find previous" }));
  expect(screen.getByLabelText("Code allowed value 21")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Code remove value 21" }));
  expect(screen.getByLabelText("Code allowed value 21")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Find next" }));
  expect(screen.getByLabelText("Code allowed value 40")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Add value" }));
  expect(screen.getByLabelText("Code allowed value 41")).toHaveFocus();
  expect(JSON.parse(raw()).allowedValues.at(-1)).toBe("");
  edit("Code constraints", JSON.stringify({ allowedValues: ["Replacement"] }));
  expect(
    screen.getByRole("status", { name: "Code value matches" }),
  ).toHaveTextContent("No matches");
  edit("Code find a value", "replacement");
  fireEvent.click(screen.getByRole("button", { name: "Find next" }));
  expect(screen.getByLabelText("Code allowed value 1")).toHaveFocus();
});

it("does not navigate or edit a disabled list through search keyboard shortcuts", () => {
  const changed = vi.fn();
  const value = JSON.stringify({
    allowedValues: Array.from({ length: 30 }, (_, i) => `Value ${i + 1}`),
  });
  const editor = (disabled: boolean) => (
    <AttributeConstraintsEditor
      label="Code"
      viewOwner="test-app-authority"
      valueType="Text"
      value={value}
      dimensions={dimensions}
      disabled={disabled}
      onChange={changed}
    />
  );
  const view = render(editor(false));
  fireEvent.change(screen.getByLabelText("Code find a value"), {
    target: { value: "Value 30" },
  });
  view.rerender(editor(true));
  expect(screen.getByLabelText("Code find a value")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Find next" })).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText("Code allowed value 1"), {
    key: "F3",
  });
  expect(screen.queryByLabelText("Code allowed value 30")).toBeNull();
  expect(changed).not.toHaveBeenCalled();
});

it("restores a search and page only in its application authority and definition", () => {
  const value = JSON.stringify({
    allowedValues: Array.from({ length: 1000 }, (_, i) => `Value ${i + 1}`),
  });
  const show = (owner: string, visible = true, identity = "person-one") => (
    <ViewMemoryProvider identity={identity}>
      {visible && (
        <AttributeConstraintsEditor
          label="Code"
          viewOwner={owner}
          valueType="Text"
          value={value}
          dimensions={dimensions}
          disabled={false}
          onChange={() => {}}
        />
      )}
    </ViewMemoryProvider>
  );
  const view = render(show("application-a-authority-one"));
  fireEvent.change(screen.getByLabelText("Code find a value"), {
    target: { value: "Value 987" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find next" }));
  view.rerender(show("application-a-authority-one", false));
  view.rerender(show("application-a-authority-one"));
  expect(screen.getByLabelText("Code find a value")).toHaveValue("Value 987");
  expect(screen.getByLabelText("Code allowed value 987")).toBeInTheDocument();
  view.rerender(show("application-b-authority-one"));
  expect(screen.getByLabelText("Code find a value")).toHaveValue("");
  expect(screen.getByLabelText("Code allowed value 1")).toBeInTheDocument();
  view.rerender(show("application-a-authority-two"));
  expect(screen.getByLabelText("Code find a value")).toHaveValue("");
  view.rerender(show("application-a-authority-one", true, "person-two"));
  expect(screen.getByLabelText("Code find a value")).toHaveValue("");
});

it("lets a reader find and inspect a value without enabling any mutation", () => {
  const changed = vi.fn();
  const value = JSON.stringify({
    allowedValues: Array.from({ length: 30 }, (_, i) => `Value ${i + 1}`),
    maximumLength: 40,
  });
  render(
    <AttributeConstraintsEditor
      label="Code"
      viewOwner="reader-authority"
      valueType="Text"
      value={value}
      dimensions={dimensions}
      disabled={false}
      readOnly
      onChange={changed}
    />,
  );
  const search = screen.getByLabelText("Code find a value");
  expect(search).toBeEnabled();
  fireEvent.change(search, { target: { value: "Value 30" } });
  fireEvent.keyDown(search, { key: "Enter" });
  const field = screen.getByLabelText("Code allowed value 30");
  expect(field).toHaveFocus();
  expect(field).toHaveAttribute("readonly");
  expect(screen.getByLabelText("Code allowed text")).toBeDisabled();
  expect(screen.getByLabelText("Code maximum length")).toHaveAttribute(
    "readonly",
  );
  expect(screen.getByRole("button", { name: "Add value" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Code remove value 30" }),
  ).toBeDisabled();
  fireEvent.change(field, { target: { value: "Must not change" } });
  fireEvent.change(screen.getByLabelText("Code maximum length"), {
    target: { value: "50" },
  });
  fireEvent.change(screen.getByLabelText("Code constraints"), {
    target: { value: "{}" },
  });
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Code constraints")).toHaveValue(value);
});
