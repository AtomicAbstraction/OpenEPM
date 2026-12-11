import { useEffect, useId, useRef, useState } from "react";
import "./parameter-fields.css";
import {
  MemberParameterField,
  type MemberParameterContext,
} from "./MemberParameterField";
import {
  exactIntegerInput,
  InexactParameterNumber,
  parseParameterJson,
} from "./exact-parameters";
import { editTextareaText, textareaText } from "./metadata-text";
import { MemberListParameterField } from "./MemberListParameterField";

function NumericParameter({
  id,
  value,
  integer,
  disabled,
  describedBy,
  invalid,
  required,
  onChange,
}: {
  id: string;
  value: unknown;
  integer: boolean;
  disabled?: boolean;
  describedBy?: string;
  invalid?: boolean;
  required?: boolean;
  onChange: (value: unknown) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const sent = useRef(value);
  useEffect(() => {
    if (value !== sent.current)
      setText(value === undefined ? "" : String(value));
    sent.current = value;
  }, [value]);
  return (
    <input
      id={id}
      disabled={disabled}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      aria-required={required}
      inputMode={integer ? "numeric" : "decimal"}
      value={text}
      onChange={(event) => {
        const raw = event.target.value;
        const next = exactIntegerInput(raw) ?? raw;
        setText(raw);
        sent.current = next;
        onChange(next);
      }}
    />
  );
}

export function parameterObject(
  value: unknown,
): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parameterValue(values: Record<string, unknown>, name: string) {
  return Object.hasOwn(values, name) ? values[name] : undefined;
}

/** Translate the fixed core's parameter declarations, preserving exact decimals
 * as strings. Samples are examples, never silently supplied execution bindings. */
export function definitionParameterSchema(
  value: unknown,
  memberDimensionId?: string,
): Record<string, unknown> | undefined {
  if (!Array.isArray(value)) return undefined;
  const properties: Record<string, unknown> = Object.create(null);
  const required: string[] = [];
  for (const item of value) {
    const spec = parameterObject(item);
    if (!spec || typeof spec.name !== "string") return undefined;
    const type = spec.type;
    // Member-list declarations inherit the list's dimension. Rule declarations
    // carry their own dimension; never recover this identity from display copy.
    const dimensionId =
      typeof spec.dimensionId === "string"
        ? spec.dimensionId
        : type === "Member"
          ? memberDimensionId
          : undefined;
    if (
      ![
        "Amount",
        "Ratio",
        "Decimal",
        "Member",
        "MemberList",
        "String",
        "Boolean",
        "Date",
      ].includes(String(type))
    )
      return undefined;
    properties[spec.name] =
      type === "MemberList"
        ? {
            type: "object",
            title: spec.name,
            nativeMemberListDimension: dimensionId,
            additionalProperties: false,
            description: `Saved member list for dimension ${String(spec.dimensionId)}.`,
            properties: {
              listId: { type: "string" },
              parameters: { type: "object", default: {} },
            },
            required: ["listId", "parameters"],
          }
        : {
            type: type === "Boolean" ? "boolean" : "string",
            ...(type === "Member" && dimensionId
              ? { nativeMemberDimension: dimensionId }
              : {}),
            ...(type === "Date" ? { format: "date" } : {}),
            ...(dimensionId
              ? {
                  description: `Member ID in dimension ${dimensionId}.`,
                }
              : {}),
            ...(["Amount", "Ratio", "Decimal"].includes(String(type))
              ? { description: "Exact decimal value.", inputMode: "decimal" }
              : {}),
            ...(typeof spec.sample === "string"
              ? { examples: [spec.sample] }
              : {}),
          };
    if (spec.required !== false) required.push(spec.name);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

/** The current rule format defines an omitted declaration list as empty. */
export function applicationRuleParameterSchema(program: unknown) {
  const envelope = parameterObject(program);
  const definition = parameterObject(envelope?.arguments);
  if (
    envelope?.languageVersion !== 2 ||
    envelope?.function !== "application.rule.plan" ||
    definition?.format !== "openepm-application-rule-v1" ||
    typeof definition.name !== "string" ||
    !Array.isArray(definition.units) ||
    !definition.units.length
  )
    return definitionParameterSchema(definition?.parameters);
  return definitionParameterSchema(
    Object.hasOwn(definition, "parameters") ? definition.parameters : [],
  );
}

function hasUnrepresentedValues(
  values: Record<string, unknown>,
  schema: Record<string, unknown>,
  depth = 0,
): boolean {
  const properties = parameterObject(schema.properties);
  if (!properties) return false;
  return Object.entries(values).some(([name, value]) => {
    if (!Object.hasOwn(properties, name)) return true;
    const declaration = parameterObject(properties[name]);
    if (!declaration) return false;
    if (Array.isArray(declaration.enum))
      return (
        !declaration.enum.some(
          (choice) => JSON.stringify(choice) === JSON.stringify(value),
        ) ||
        (value !== null && typeof value === "object")
      );
    if (declaration.type === "boolean") return typeof value !== "boolean";
    if (["integer", "number"].includes(String(declaration.type)))
      // NumericParameter deliberately retains invalid numeric text for repair.
      return typeof value !== "number" && typeof value !== "string";
    if (declaration.type === "string") {
      if (typeof value !== "string") return true;
      if (declaration.format === "date" && value) {
        const date = new Date(value);
        return (
          Number.isNaN(date.valueOf()) ||
          date.toISOString().slice(0, 10) !== value
        );
      }
    }
    if (
      declaration.type === "object" &&
      parameterObject(declaration.properties) &&
      depth < 4
    ) {
      const child = parameterObject(value);
      return !child || hasUnrepresentedValues(child, declaration, depth + 1);
    }
    return false;
  });
}

/** Small input checks only; the fixed server validator remains authoritative. */
export function parameterInputError(
  text: string,
  schema?: Record<string, unknown>,
): string | null {
  let values: unknown;
  try {
    values = parseParameterJson(text);
  } catch (error) {
    return error instanceof InexactParameterNumber
      ? error.message
      : "Parameters must form a valid object.";
  }
  if (!parameterObject(values)) return "Parameters must form an object.";
  function check(
    value: unknown,
    spec: Record<string, unknown>,
    path: string,
  ): string | null {
    if (value === undefined) return null;
    if (
      Array.isArray(spec.enum) &&
      !spec.enum.some(
        (choice) => JSON.stringify(choice) === JSON.stringify(value),
      )
    )
      return `${path}: choose a listed value.`;
    if (
      spec.type === "integer" &&
      (typeof value !== "number" || !Number.isSafeInteger(value))
    )
      return `${path}: enter a whole number within the exact integer range.`;
    if (
      spec.type === "number" &&
      (typeof value !== "number" || !Number.isSafeInteger(value))
    )
      return `${path}: enter a whole number within the exact integer range. Declare exact decimal parameters as strings.`;
    if (spec.type === "string" && typeof value !== "string")
      return `${path}: enter text.`;
    if (spec.type === "boolean" && typeof value !== "boolean")
      return `${path}: choose true or false.`;
    if (spec.type === "array") {
      if (!Array.isArray(value)) return `${path}: enter an array.`;
      const itemSchema = parameterObject(spec.items);
      if (itemSchema) {
        for (let index = 0; index < value.length; index++) {
          const error = check(value[index], itemSchema, `${path}[${index}]`);
          if (error) return error;
        }
      }
    }
    if (spec.type === "object") {
      const object = parameterObject(value);
      if (!object) return `${path}: enter an object.`;
      const properties = parameterObject(spec.properties) ?? {};
      if (spec.additionalProperties === false) {
        const unknown = Object.keys(object).find(
          (key) => !Object.hasOwn(properties, key),
        );
        if (unknown)
          return `${path}.${unknown}: not declared by this definition.`;
      }
      for (const key of Array.isArray(spec.required) ? spec.required : []) {
        if (
          typeof key === "string" &&
          parameterValue(object, key) === undefined
        )
          return `${path}.${key}: provide a value.`;
      }
      for (const [key, child] of Object.entries(properties)) {
        const error = check(
          parameterValue(object, key),
          parameterObject(child) ?? {},
          `${path}.${key}`,
        );
        if (error) return error;
      }
    }
    return null;
  }
  return schema ? check(values, schema, "Parameters") : null;
}

export type ParameterFieldError = { parameter: string; message: string };

export function ParameterFields({
  label,
  advancedLabel,
  value,
  schema,
  disabled,
  memberContext,
  allowFullObject = false,
  inputError,
  errorFocusRef,
  errorActions,
  onChange,
}: {
  label: string;
  advancedLabel: string;
  value: string;
  schema?: Record<string, unknown>;
  disabled?: boolean;
  memberContext?: MemberParameterContext;
  allowFullObject?: boolean;
  inputError?: ParameterFieldError;
  errorFocusRef?: React.Ref<HTMLDivElement>;
  errorActions?: React.ReactNode;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [objectExpanded, setObjectExpanded] = useState(false);
  let values: Record<string, unknown> | undefined;
  try {
    values = parameterObject(parseParameterJson(value));
  } catch {
    /* retain repairable text */
  }
  const properties = parameterObject(schema?.properties);
  const unrepresented = Boolean(
    values && schema && hasUnrepresentedValues(values, schema),
  );
  const repair = Boolean(properties && (!values || unrepresented));
  // Named fields do not cover additional keys allowed by an open object,
  // including an open object nested among otherwise closed declarations.
  function allowsAdditionalFields(
    spec: Record<string, unknown>,
    depth = 0,
  ): boolean {
    const named = parameterObject(spec.properties);
    return Boolean(
      named &&
        (spec.additionalProperties !== false ||
          Object.values(named).some((child) => {
            const object = parameterObject(child);
            return (
              depth < 4 &&
              object?.type === "object" &&
              allowsAdditionalFields(object, depth + 1)
            );
          })),
    );
  }
  const additional = Boolean(schema && allowsAdditionalFields(schema));
  const noNamedFields = !properties || Object.keys(properties).length === 0;
  const empty = Boolean(
    properties && values && !repair && !additional && noNamedFields,
  );
  const directObject = !empty && noNamedFields;
  const objectEditor = (
    <textarea
      aria-label={advancedLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        setObjectExpanded(true);
        onChange(event.target.value);
      }}
      rows={directObject && values && Object.keys(values).length === 0 ? 1 : 3}
      spellCheck={false}
    />
  );
  function field(
    path: string[],
    spec: Record<string, unknown>,
    item: unknown,
    update: (next: unknown) => void,
    depth: number,
    required: boolean,
  ): React.ReactNode {
    const name = path.join(".");
    const fieldId = `${id}-${encodeURIComponent(JSON.stringify(path))}`;
    const fieldError =
      path.length === 1 && inputError?.parameter === path[0]
        ? inputError
        : undefined;
    const errorId = `${fieldId}-error`;
    const errorText = fieldError && (
      <p id={errorId} className="parameter-input-message">
        {fieldError.message}
      </p>
    );
    const presenceId = `${fieldId}-presence`;
    const descriptionId = `${fieldId}-description`;
    const describedBy = [
      presenceId,
      fieldError ? errorId : "",
      typeof spec.description === "string" ? descriptionId : "",
    ]
      .filter(Boolean)
      .join(" ");
    const presence = (
      <small id={presenceId}>
        {required
          ? "Required"
          : item === undefined
            ? "Optional · not provided"
            : "Optional"}
      </small>
    );
    const remove = !required && item !== undefined && (
      <button
        type="button"
        className="parameter-remove"
        disabled={disabled}
        aria-label={`Remove ${name} parameter`}
        onClick={() => {
          update(undefined);
          document.getElementById(fieldId)?.focus();
        }}
      >
        Remove value
      </button>
    );
    const children = parameterObject(spec.properties);
    if (spec.type === "object" && children && depth < 4) {
      const defaults = Object.fromEntries(
        Object.entries(children).flatMap(([key, child]) => {
          const spec = parameterObject(child);
          return spec?.type === "object" && parameterObject(spec.default)
            ? [[key, spec.default]]
            : [];
        }),
      );
      const object = { ...defaults, ...parameterObject(item) };
      const nestedFields = (
        <div className="parameter-fields-list">
          {Object.entries(children).map(([key, child]) =>
            field(
              [...path, key],
              parameterObject(child) ?? {},
              parameterValue(object, key),
              (next) => update({ ...object, [key]: next }),
              depth + 1,
              Array.isArray(spec.required) && spec.required.includes(key),
            ),
          )}
        </div>
      );
      return (
        <fieldset
          key={name}
          id={fieldId}
          tabIndex={-1}
          className={fieldError ? "parameter-field-invalid" : undefined}
          aria-invalid={Boolean(fieldError) || undefined}
          aria-label={name}
          aria-describedby={describedBy}
        >
          <legend>{name}</legend>
          {errorText}
          <div className="parameter-field-heading">
            {presence}
            {remove}
          </div>
          {typeof spec.description === "string" && (
            <p id={descriptionId}>{spec.description}</p>
          )}
          {typeof spec.nativeMemberListDimension === "string" &&
          memberContext ? (
            <MemberListParameterField
              id={`${fieldId}-choose`}
              name={name}
              dimensionId={spec.nativeMemberListDimension}
              value={item}
              disabled={disabled}
              describedBy={describedBy}
              context={memberContext}
              onChange={update}
            >
              {nestedFields}
            </MemberListParameterField>
          ) : (
            nestedFields
          )}
        </fieldset>
      );
    }
    const simple = ["string", "boolean", "integer", "number"].includes(
      String(spec.type),
    );
    return (
      <div
        key={name}
        className={`parameter-field${fieldError ? " parameter-field-invalid" : ""}`}
      >
        <div className="parameter-field-heading">
          <label htmlFor={fieldId}>{name}</label>
          {presence}
          {remove}
        </div>
        {errorText}
        {Array.isArray(spec.enum) ? (
          <select
            id={fieldId}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={Boolean(fieldError) || undefined}
            aria-required={required}
            value={item === undefined ? "" : JSON.stringify(item)}
            onChange={(event) =>
              update(
                event.target.value === ""
                  ? undefined
                  : JSON.parse(event.target.value),
              )
            }
          >
            <option value="">
              {required ? "Choose a value" : "Not provided"}
            </option>
            {spec.enum.map((choice, index) => (
              <option key={index} value={JSON.stringify(choice)}>
                {String(choice)}
              </option>
            ))}
          </select>
        ) : spec.type === "boolean" ? (
          <select
            id={fieldId}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={Boolean(fieldError) || undefined}
            aria-required={required}
            value={item === undefined ? "" : String(item)}
            onChange={(event) =>
              update(
                event.target.value === ""
                  ? undefined
                  : event.target.value === "true",
              )
            }
          >
            <option value="">
              {required ? "Choose a value" : "Not provided"}
            </option>
            <option value="true">True</option>
            <option value="false">False</option>
          </select>
        ) : spec.type === "integer" || spec.type === "number" ? (
          <NumericParameter
            id={fieldId}
            disabled={disabled}
            describedBy={describedBy}
            invalid={Boolean(fieldError)}
            required={required}
            value={item}
            integer={spec.type === "integer"}
            onChange={update}
          />
        ) : spec.type === "string" &&
          typeof spec.nativeMemberDimension === "string" &&
          memberContext ? (
          <MemberParameterField
            id={fieldId}
            name={name}
            dimensionId={spec.nativeMemberDimension}
            value={item === undefined ? "" : String(item)}
            example={
              Array.isArray(spec.examples)
                ? String(spec.examples[0] ?? "")
                : undefined
            }
            disabled={disabled}
            describedBy={describedBy}
            invalid={Boolean(fieldError)}
            required={required}
            context={memberContext}
            onChange={update}
          />
        ) : spec.type === "string" &&
          spec.format !== "date" &&
          spec.inputMode !== "decimal" &&
          typeof spec.nativeMemberDimension !== "string" ? (
          <textarea
            id={fieldId}
            className="parameter-text"
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={Boolean(fieldError) || undefined}
            aria-required={required}
            rows={Math.min(
              6,
              textareaText(String(item ?? "")).split("\n").length,
            )}
            wrap="soft"
            value={textareaText(item === undefined ? "" : String(item))}
            placeholder={
              Array.isArray(spec.examples)
                ? String(spec.examples[0] ?? "")
                : undefined
            }
            onChange={(event) =>
              update(
                editTextareaText(
                  item === undefined ? "" : String(item),
                  event.target.value,
                ),
              )
            }
          />
        ) : simple ? (
          <input
            id={fieldId}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={Boolean(fieldError) || undefined}
            aria-required={required}
            type={spec.format === "date" ? "date" : "text"}
            inputMode={spec.inputMode === "decimal" ? "decimal" : undefined}
            value={item === undefined ? "" : String(item)}
            placeholder={
              Array.isArray(spec.examples)
                ? String(spec.examples[0] ?? "")
                : undefined
            }
            onChange={(event) => update(event.target.value)}
          />
        ) : (
          <textarea
            id={fieldId}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={Boolean(fieldError) || undefined}
            aria-required={required}
            value={
              typeof item === "string"
                ? item
                : item === undefined
                  ? ""
                  : JSON.stringify(item)
            }
            placeholder={spec.type === "array" ? "[]" : "{}"}
            onChange={(event) => {
              try {
                update(parseParameterJson(event.target.value));
              } catch {
                update(event.target.value);
              }
            }}
          />
        )}
        {typeof spec.description === "string" && (
          <small id={descriptionId}>{spec.description}</small>
        )}
      </div>
    );
  }
  return (
    <fieldset
      className={`parameter-fields${empty ? " parameter-fields--empty" : directObject ? " parameter-fields--object" : ""}`}
      disabled={disabled}
      aria-label={label}
    >
      <legend>
        {label}
        {directObject && <small> · JSON</small>}
      </legend>
      {inputError &&
        properties &&
        values &&
        Object.hasOwn(properties, inputError.parameter) && (
          <div
            className="parameter-input-summary"
            role="alert"
            tabIndex={-1}
            ref={errorFocusRef}
          >
            <p>{inputError.message}</p>
            <div className="actions">
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  const fieldId = `${id}-${encodeURIComponent(JSON.stringify([inputError.parameter]))}`;
                  (
                    document.getElementById(`${fieldId}-choose`) ||
                    document.getElementById(fieldId)
                  )?.focus();
                }}
              >
                Go to {inputError.parameter}
              </button>
              {errorActions}
            </div>
          </div>
        )}
      {properties && values ? (
        <div className="parameter-fields-list">
          {Object.entries(properties).map(([name, spec]) =>
            field(
              [name],
              parameterObject(spec) ?? {},
              parameterValue(values!, name),
              (next) => onChange(JSON.stringify({ ...values, [name]: next })),
              0,
              Array.isArray(schema?.required) && schema.required.includes(name),
            ),
          )}
        </div>
      ) : properties ? (
        <div>
          <p role="alert">
            These saved parameter values cannot be matched to the current named
            fields.
          </p>
          <button type="button" onClick={() => onChange("{}")}>
            Reset parameters
          </button>
        </div>
      ) : null}
      {empty && <p>No parameters are required.</p>}
      {unrepresented && !directObject && (
        <p role="alert">
          Some saved values are not described by these fields. Review the full
          parameter object below.
        </p>
      )}
      {!directObject && (repair || additional || allowFullObject) && (
        <details
          open={repair || objectExpanded}
          onToggle={(event) => setObjectExpanded(event.currentTarget.open)}
        >
          <summary>
            {repair || allowFullObject
              ? "Full parameter object"
              : "Additional parameters (JSON)"}
          </summary>
          {objectEditor}
        </details>
      )}
      {directObject && objectEditor}
    </fieldset>
  );
}
