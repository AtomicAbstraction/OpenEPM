import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  ParameterFields,
  definitionParameterSchema,
  applicationRuleParameterSchema,
  parameterInputError,
} from "./ParameterFields";

it("distinguishes a current rule's omitted declarations from an unknown schema", () => {
  const program = {
    languageVersion: 2,
    function: "application.rule.plan",
    arguments: {
      format: "openepm-application-rule-v1",
      name: "Forecast",
      units: [
        {
          name: "calculate",
          operations: [
            {
              languageVersion: 2,
              function: "facts.numeric.batch",
              arguments: { mutations: [] },
            },
          ],
        },
      ],
    },
  };
  expect(applicationRuleParameterSchema(program)).toEqual(
    definitionParameterSchema([]),
  );
  expect(
    applicationRuleParameterSchema({
      ...program,
      arguments: { ...program.arguments, parameters: null },
    }),
  ).toBeUndefined();
  expect(
    applicationRuleParameterSchema({
      function: "application.rule.plan",
      arguments: {},
    }),
  ).toBeUndefined();
  expect(applicationRuleParameterSchema(undefined)).toBeUndefined();
});

it("exposes retained values omitted from named fields and lets the user repair the exact object", () => {
  render(
    <Form
      schema={definitionParameterSchema([{ name: "amount", type: "Amount" }])}
      initial={'{"amount":"1.00000000","retired":"2.00"}'}
    />,
  );
  expect(screen.getByLabelText("amount")).toHaveValue("1.00000000");
  expect(screen.getByLabelText("Advanced bindings")).toHaveValue(
    '{"amount":"1.00000000","retired":"2.00"}',
  );
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "retired: not declared by this definition",
  );
  fireEvent.change(screen.getByLabelText("Advanced bindings"), {
    target: { value: '{"amount":"1.00000000"}' },
  });
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
    '{"amount":"1.00000000"}',
  );
  expect(screen.queryByLabelText("Advanced bindings")).toBeNull();
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it("does not hide stale values behind a no-parameters message", () => {
  render(
    <Form
      schema={definitionParameterSchema([])}
      initial={'{"retired":"9.00000000"}'}
    />,
  );
  expect(screen.queryByText("No parameters are required.")).toBeNull();
  expect(screen.getByLabelText("Advanced bindings")).toHaveValue(
    '{"retired":"9.00000000"}',
  );
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "retired: not declared",
  );
});

it("keeps permitted additional values editable without claiming they are invalid", () => {
  render(
    <Form
      schema={{ type: "object", properties: {}, additionalProperties: true }}
      initial={'{"custom":"value"}'}
    />,
  );
  expect(screen.getByLabelText("Advanced bindings")).toHaveValue(
    '{"custom":"value"}',
  );
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it.each([true, undefined, { type: "string" }])(
  "lets an empty open schema accept its first custom parameter (%j)",
  (additionalProperties) => {
    render(
      <Form
        schema={{ type: "object", properties: {}, additionalProperties }}
      />,
    );
    expect(screen.queryByText("No parameters are required.")).toBeNull();
    const editor = screen.getByLabelText("Advanced bindings");
    fireEvent.change(editor, {
      target: { value: '{"region":"Europe","amount":"9007199254740993.125"}' },
    });
    expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
      '{"region":"Europe","amount":"9007199254740993.125"}',
    );
    expect(screen.getByLabelText("Advanced bindings")).toBe(editor);
  },
);

it("keeps named inputs visible and permits additional fields inside a nested open object", () => {
  render(
    <Form
      schema={{
        type: "object",
        additionalProperties: false,
        properties: {
          scope: { type: "object", properties: { entity: { type: "string" } } },
        },
      }}
    />,
  );
  expect(screen.getByLabelText("scope.entity")).toBeVisible();
  const editor = screen.getByLabelText("Advanced bindings");
  expect(editor.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(screen.getByText("Additional parameters (JSON)"));
  fireEvent.change(editor, {
    target: { value: '{"scope":{"entity":"North","region":"Europe"}}' },
  });
  expect(screen.getByLabelText("scope.entity")).toHaveValue("North");
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
  expect(screen.getByLabelText("Advanced bindings")).toBe(editor);
});

it("keeps an explicitly closed empty schema compact and an unknown schema editable", () => {
  const { rerender } = render(
    <ParameterFields
      label="Inputs"
      advancedLabel="Exact inputs"
      value="{}"
      schema={definitionParameterSchema([])}
      onChange={() => {}}
    />,
  );
  expect(screen.getByText("No parameters are required.")).toBeVisible();
  expect(screen.queryByLabelText("Exact inputs")).toBeNull();
  rerender(
    <ParameterFields
      label="Inputs"
      advancedLabel="Exact inputs"
      value="{}"
      onChange={() => {}}
    />,
  );
  expect(screen.queryByText("No parameters are required.")).toBeNull();
  expect(screen.getByLabelText("Exact inputs")).toBeVisible();
});

it("offers additional-key entry at the deepest represented object level", () => {
  let schema: Record<string, unknown> = {
    type: "object",
    properties: { name: { type: "string" } },
  };
  for (let level = 0; level < 4; level++) {
    schema = {
      type: "object",
      additionalProperties: false,
      properties: { scope: schema },
    };
  }
  render(<Form schema={schema} />);
  expect(screen.getByLabelText("scope.scope.scope.scope.name")).toBeVisible();
  expect(
    screen.getByLabelText("Advanced bindings").closest("details"),
  ).not.toHaveAttribute("open");
});

it("keeps saved values inspectable when native fields cannot display them, including read-only views", () => {
  const value =
    '{"enabled":"formerly-enabled","period":"2027-02-31","scope":"retired-scope","choice":"retired-choice"}';
  render(
    <ParameterFields
      label="Saved parameters"
      advancedLabel="Exact saved object"
      value={value}
      disabled
      schema={{
        type: "object",
        properties: {
          enabled: { type: "boolean" },
          period: { type: "string", format: "date" },
          scope: { type: "object", properties: { entity: { type: "string" } } },
          choice: { type: "string", enum: ["current-choice"] },
        },
      }}
      onChange={() => {
        throw new Error("Read-only values must not change");
      }}
    />,
  );
  expect(screen.getByLabelText("Exact saved object")).toHaveValue(value);
  expect(screen.getByLabelText("Exact saved object")).toBeDisabled();
});

function Form({
  schema,
  initial = "{}",
}: {
  schema?: Record<string, unknown>;
  initial?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <ParameterFields
        label="Rule parameters"
        advancedLabel="Advanced bindings"
        schema={schema}
        value={value}
        onChange={setValue}
      />
      <output aria-label="Submitted bindings">{value}</output>
      <output aria-label="Input error">
        {parameterInputError(value, schema)}
      </output>
    </>
  );
}

it("preserves multiline string parameters and unchanged line endings while editing", () => {
  const original = "North\r\nSouth\rWest\n東京";
  render(
    <Form
      schema={definitionParameterSchema([
        { name: "comment", type: "String", sample: "Example" },
        { name: "amount", type: "Amount", sample: "1" },
      ])}
      initial={JSON.stringify({ comment: original, amount: "12.12345678" })}
    />,
  );
  const comment = screen.getByLabelText("comment");
  expect(comment).toHaveValue("North\nSouth\nWest\n東京");
  fireEvent.change(comment, {
    target: { value: "North\nSouth edited\nWest\n東京" },
  });
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({
    comment: "North\r\nSouth edited\rWest\n東京",
    amount: "12.12345678",
  });
  expect(screen.getByLabelText("amount").tagName).toBe("INPUT");
});

it("accepts a first newline in an initially empty ordinary string", () => {
  render(
    <Form
      schema={{
        type: "object",
        properties: { note: { type: "string" } },
        additionalProperties: false,
      }}
    />,
  );
  const note = screen.getByLabelText("note");
  fireEvent.change(note, { target: { value: "First line\nSecond line" } });
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({ note: "First line\nSecond line" });
  fireEvent.click(
    screen.getByRole("button", { name: "Remove note parameter" }),
  );
  expect(note).toHaveFocus();
  expect(note).toHaveValue("");
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({});
});

it("uses declared fields without applying sample values and preserves exact decimal strings", () => {
  render(
    <Form
      schema={definitionParameterSchema([
        { name: "amount", type: "Amount", sample: "1" },
        { name: "ratio", type: "Ratio", sample: "2" },
        { name: "enabled", type: "Boolean", sample: true },
        {
          name: "scenario",
          type: "Member",
          dimensionId: "Scenario",
          sample: "Budget",
        },
      ])}
    />,
  );
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent("{}");
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "amount: provide a value",
  );
  fireEvent.change(screen.getByLabelText("amount"), {
    target: { value: "99999999999999999999.12345678" },
  });
  fireEvent.change(screen.getByLabelText("ratio"), {
    target: { value: "1.123456789012" },
  });
  fireEvent.change(screen.getByLabelText("enabled"), {
    target: { value: "false" },
  });
  fireEvent.change(screen.getByLabelText("scenario"), {
    target: { value: "Budget" },
  });
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({
    amount: "99999999999999999999.12345678",
    ratio: "1.123456789012",
    enabled: false,
    scenario: "Budget",
  });
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it("keeps saved member-list identity, version and nested bindings in their server types", () => {
  render(
    <Form
      schema={definitionParameterSchema([
        {
          name: "entities",
          type: "MemberList",
          dimensionId: "Entity",
          sample: ["France"],
        },
      ])}
    />,
  );
  fireEvent.change(screen.getByLabelText("entities.listId"), {
    target: { value: "europe" },
  });
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({
    entities: { listId: "europe", parameters: {} },
  });
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
  fireEvent.change(screen.getByLabelText("entities.parameters"), {
    target: { value: '{"region":"Europe"}' },
  });
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({
    entities: {
      listId: "europe",
      parameters: { region: "Europe" },
    },
  });
});

it("honors source enum value types and allows an optional boolean to be unset", () => {
  render(
    <Form
      schema={{
        type: "object",
        properties: { mode: { enum: [1, "one"] }, flag: { type: "boolean" } },
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("mode"), {
    target: { value: '"one"' },
  });
  fireEvent.change(screen.getByLabelText("flag"), {
    target: { value: "true" },
  });
  fireEvent.change(screen.getByLabelText("flag"), { target: { value: "" } });
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
    '{"mode":"one"}',
  );
  fireEvent.change(screen.getByLabelText("mode"), { target: { value: "1" } });
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
    '{"mode":1}',
  );
});

it("preserves numeric typing drafts and refuses unsafe integers without rounding them", () => {
  render(
    <Form
      schema={{ type: "object", properties: { factor: { type: "number" } } }}
    />,
  );
  fireEvent.change(screen.getByLabelText("factor"), {
    target: { value: "1." },
  });
  expect(screen.getByLabelText("factor")).toHaveValue("1.");
  fireEvent.change(screen.getByLabelText("factor"), {
    target: { value: "1.25" },
  });
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
    '{"factor":"1.25"}',
  );
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "Declare exact decimal parameters as strings",
  );
  fireEvent.change(screen.getByLabelText("factor"), {
    target: { value: "9007199254740993" },
  });
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
    '{"factor":"9007199254740993"}',
  );
  expect(screen.getByLabelText("Input error")).not.toBeEmptyDOMElement();
});

it("retains malformed text for repair and offers an explicit reset", () => {
  render(
    <Form
      initial="{"
      schema={{ type: "object", properties: { factor: { type: "string" } } }}
    />,
  );
  expect(screen.getByLabelText("Advanced bindings")).toHaveValue("{");
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "valid object",
  );
  fireEvent.click(screen.getByRole("button", { name: "Reset parameters" }));
  expect(screen.getByLabelText("factor")).toHaveValue("");
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it("keeps near-integer and underflow drafts exact without requiring whole-object editing", () => {
  const schema = {
    type: "object",
    properties: { factor: { type: "number" }, note: { type: "string" } },
  };
  render(<Form schema={schema} />);
  for (const value of [
    "0.999999999999999999999",
    "9007199254740991.1",
    "1e-1000",
  ]) {
    fireEvent.change(screen.getByLabelText("factor"), { target: { value } });
    expect(screen.getByLabelText("factor")).toHaveValue(value);
    expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
      JSON.stringify({ factor: value }),
    );
    expect(screen.getByLabelText("Input error")).not.toBeEmptyDOMElement();
  }
  expect(screen.getByLabelText("Advanced bindings")).not.toBeVisible();
  expect(screen.getByLabelText("note")).toHaveValue("");
});

it("keeps invalid array drafts visible and blocks their submission as strings", () => {
  const schema = {
    type: "object",
    properties: {
      items: { type: "array", items: { type: "integer" } },
    },
  };
  render(<Form schema={schema} />);
  for (const value of ["[0.999999999999999999999]", "[1e-1000]", "[", "true"]) {
    fireEvent.change(screen.getByLabelText("items"), { target: { value } });
    expect(screen.getByLabelText("items")).toHaveValue(value);
    expect(screen.getByLabelText("Input error")).toHaveTextContent(
      "enter an array",
    );
  }
  fireEvent.change(screen.getByLabelText("items"), {
    target: { value: '["wrong"]' },
  });
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "Parameters.items[0]",
  );
  fireEvent.change(screen.getByLabelText("items"), {
    target: { value: "[1,2]" },
  });
  expect(screen.getByLabelText("Submitted bindings")).toHaveTextContent(
    '{"items":[1,2]}',
  );
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it("can remove an optional binding without confusing empty text, false or zero with absence", () => {
  const initial = {
    requiredText: "kept",
    note: "",
    amount: "9007199254740993.12345678",
    count: 0,
    enabled: false,
    day: "2026-12-02",
    items: [],
    options: {},
  };
  render(
    <Form
      initial={JSON.stringify(initial)}
      schema={{
        type: "object",
        additionalProperties: false,
        required: ["requiredText"],
        properties: {
          requiredText: { type: "string" },
          note: { type: "string", default: "Do not insert this" },
          amount: { type: "string", inputMode: "decimal" },
          count: { type: "integer" },
          enabled: { type: "boolean" },
          day: { type: "string", format: "date" },
          items: { type: "array", items: { type: "string" } },
          options: { type: "object" },
        },
      }}
    />,
  );
  const submitted = () =>
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!);
  expect(submitted()).toEqual(initial);
  fireEvent.change(screen.getByLabelText("note"), {
    target: { value: "Temporary" },
  });
  fireEvent.change(screen.getByLabelText("note"), { target: { value: "" } });
  expect(submitted().note).toBe("");
  expect(
    screen.queryByRole("button", { name: "Remove requiredText parameter" }),
  ).toBeNull();
  const remaining: Record<string, unknown> = { ...initial };
  for (const name of [
    "note",
    "amount",
    "count",
    "enabled",
    "day",
    "items",
    "options",
  ]) {
    const control = screen.getByLabelText(name);
    fireEvent.click(
      screen.getByRole("button", { name: `Remove ${name} parameter` }),
    );
    delete remaining[name];
    expect(submitted()).toEqual(remaining);
    expect(control).toHaveFocus();
    expect(control).toHaveAccessibleDescription("Optional · not provided");
  }
  fireEvent.change(screen.getByLabelText("note"), {
    target: { value: "Re-entered" },
  });
  expect(submitted()).toEqual({ requiredText: "kept", note: "Re-entered" });
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it("removes an optional nested value or whole object without discarding sibling inputs", () => {
  render(
    <Form
      initial={
        '{"scope":{"entity":"North","note":"temporary"},"amount":"1.23000000"}'
      }
      schema={{
        type: "object",
        additionalProperties: false,
        required: ["amount"],
        properties: {
          amount: { type: "string" },
          scope: {
            type: "object",
            required: ["entity"],
            additionalProperties: false,
            properties: {
              entity: { type: "string" },
              note: { type: "string" },
            },
          },
        },
      }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Remove scope.note parameter" }),
  );
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({ scope: { entity: "North" }, amount: "1.23000000" });
  expect(
    screen.queryByRole("button", { name: "Remove scope.entity parameter" }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Remove scope parameter" }),
  );
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({ amount: "1.23000000" });
  expect(screen.getByRole("group", { name: "scope" })).toHaveFocus();
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
  fireEvent.change(screen.getByLabelText("scope.entity"), {
    target: { value: "South" },
  });
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({ scope: { entity: "South" }, amount: "1.23000000" });
});

it("keeps a literal dotted name distinct from the same nested path when labelling and removing inputs", () => {
  render(
    <Form
      initial={'{"scope.note":"literal","scope":{"note":"nested"}}'}
      schema={{
        type: "object",
        additionalProperties: false,
        properties: {
          "scope.note": { type: "string" },
          scope: {
            type: "object",
            additionalProperties: false,
            properties: { note: { type: "string" } },
          },
        },
      }}
    />,
  );
  const fields = screen.getAllByLabelText("scope.note");
  expect(fields).toHaveLength(2);
  expect(fields[0].id).not.toBe(fields[1].id);
  expect(fields[0]).toHaveValue("literal");
  expect(fields[1]).toHaveValue("nested");
  fireEvent.click(
    screen.getAllByRole("button", { name: "Remove scope.note parameter" })[0],
  );
  expect(fields[0]).toHaveFocus();
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({ scope: { note: "nested" } });
});

it("treats inherited JavaScript property names as absent until explicitly supplied", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["constructor"],
    properties: {
      constructor: { type: "string" },
      toString: { type: "string" },
    },
  };
  render(<Form schema={schema} />);
  expect(screen.getByLabelText("constructor")).toHaveValue("");
  expect(screen.getByLabelText("toString")).toHaveValue("");
  expect(screen.getByLabelText("Input error")).toHaveTextContent(
    "constructor: provide a value",
  );
  expect(
    screen.queryByRole("button", { name: "Remove toString parameter" }),
  ).toBeNull();
  fireEvent.change(screen.getByLabelText("constructor"), {
    target: { value: "Provided" },
  });
  fireEvent.change(screen.getByLabelText("toString"), {
    target: { value: "Also provided" },
  });
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
  fireEvent.click(
    screen.getByRole("button", { name: "Remove toString parameter" }),
  );
  expect(
    JSON.parse(screen.getByLabelText("Submitted bindings").textContent!),
  ).toEqual({ constructor: "Provided" });
  expect(screen.getByLabelText("Input error")).toBeEmptyDOMElement();
});

it("keeps explicit object entry available when a generated definition has no named inputs", () => {
  function Fixture() {
    const [value, setValue] = useState("{}");
    return (
      <ParameterFields
        label="Rule inputs"
        advancedLabel="Full rule inputs"
        schema={definitionParameterSchema([])}
        value={value}
        onChange={setValue}
        allowFullObject
      />
    );
  }
  render(<Fixture />);
  expect(screen.getByText("No parameters are required.")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Full parameter object"));
  const input = screen.getByLabelText("Full rule inputs");
  fireEvent.change(input, {
    target: { value: '{"newInput":"9007199254740993.12345678"}' },
  });
  expect(input).toHaveValue('{"newInput":"9007199254740993.12345678"}');
  expect(
    screen.queryByText("No parameters are required."),
  ).not.toBeInTheDocument();
});

it("associates a server input error with the named field and provides a keyboard correction target", () => {
  render(
    <ParameterFields
      label="Inputs"
      advancedLabel="Exact inputs"
      schema={definitionParameterSchema([{ name: "Rate", type: "Ratio" }])}
      value={'{"Rate":"bad"}'}
      onChange={() => {}}
      inputError={{ parameter: "Rate", message: "Rate: Enter a valid ratio." }}
    />,
  );
  const input = screen.getByLabelText("Rate");
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription(/Rate: Enter a valid ratio/);
  fireEvent.click(screen.getByRole("button", { name: "Go to Rate" }));
  expect(input).toHaveFocus();
  expect(input).toHaveValue("bad");
});
