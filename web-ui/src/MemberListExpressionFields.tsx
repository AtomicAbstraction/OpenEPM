import { useEffect, useId, useRef, useState } from "react";
import type { ApplicationCatalog, ApplicationSummary } from "./types";
import type { MetadataHierarchy } from "./metadata-hierarchies";
import { parseParameterJson } from "./exact-parameters";
import { MemberSelectionDialog } from "./member-selection/MemberSelectionDialog";
import { NativeNavigationControls } from "./member-selection/NativeNavigationControls";
import {
  explicitMemberIds,
  type NavigationExpression,
} from "./member-selection/selection-types";
import {
  validEditorFields,
  legacyHierarchyKinds,
  type ListInput,
  type SavedExpression,
} from "./member-list-composition";

export type ListAttribute = {
  attribute_id: string;
  display_name: string;
  value_type: string;
  status: string;
};
type Scalar = string | number | boolean | null;

/** A partial keystroke is form state, never a replacement for the last valid literal. */
function ScalarField({
  value,
  label,
  suggestedType,
  onChange,
  onDraftChange,
}: {
  value: Scalar;
  label: string;
  suggestedType?: string;
  onChange: (value: Scalar) => void;
  onDraftChange: () => void;
}) {
  const kindOf = (value: Scalar) =>
    value === null
      ? "Null"
      : typeof value === "boolean"
        ? "Boolean"
        : typeof value === "number"
          ? "Integer"
          : value === "" && suggestedType === "Boolean"
            ? "Boolean"
            : "Text";
  const [kind, setKind] = useState(kindOf(value));
  const [text, setText] = useState(String(value ?? ""));
  const emitted = useRef(value);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (value !== emitted.current) {
      setKind(kindOf(value));
      setText(String(value ?? ""));
    }
    emitted.current = value;
  }, [value, suggestedType]);
  function emit(next: Scalar) {
    emitted.current = next;
    onChange(next);
  }
  return (
    <div className="member-list-scalar">
      <label>
        {label} type
        <select
          value={kind}
          onChange={(event) => {
            const next = event.target.value;
            setKind(next);
            setText("");
            onDraftChange();
            input.current?.setCustomValidity("");
            if (next === "Null") emit(null);
            else if (next === "Integer") {
              setText("0");
              emit(0);
            } else if (next === "Boolean") emit(false);
            else emit("");
          }}
        >
          <option>Text</option>
          <option>Boolean</option>
          <option>Integer</option>
          <option>Null</option>
        </select>
      </label>
      {kind === "Boolean" ? (
        <label>
          {label}
          <select
            value={typeof value === "boolean" ? String(value) : ""}
            required
            onChange={(event) => emit(event.target.value === "true")}
          >
            <option value="">Choose a value</option>
            <option value="true">True</option>
            <option value="false">False</option>
          </select>
        </label>
      ) : kind !== "Null" ? (
        <label>
          {label}
          <input
            ref={input}
            value={text}
            inputMode={kind === "Integer" ? "numeric" : undefined}
            onChange={(event) => {
              const next = event.target.value;
              setText(next);
              onDraftChange();
              if (kind === "Integer") {
                try {
                  const parsed = parseParameterJson(next);
                  if (
                    typeof parsed !== "number" ||
                    !Number.isSafeInteger(parsed)
                  )
                    throw new Error();
                  event.target.setCustomValidity("");
                  emit(parsed);
                } catch {
                  event.target.setCustomValidity(
                    "Enter an exact safe integer. Use Text for decimal values.",
                  );
                }
              } else {
                event.target.setCustomValidity("");
                emit(next);
              }
            }}
          />
        </label>
      ) : (
        <span className="member-list-null">No value (null)</span>
      )}
    </div>
  );
}

export function MemberListExpressionFields({
  app,
  catalog,
  dimensionId,
  dimensionName,
  enabled,
  expression,
  inputs,
  hierarchies,
  attributes,
  onChange,
  onDraftChange,
}: {
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  dimensionId: string;
  dimensionName: string;
  enabled: boolean;
  expression: SavedExpression;
  inputs: ListInput[];
  hierarchies: MetadataHierarchy[];
  attributes: ListAttribute[];
  onChange: (value: SavedExpression) => void;
  onDraftChange: () => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [picker, setPicker] = useState<"explicit" | "anchor" | null>(null);
  const memberIds =
    expression.kind === "explicit" ? (expression.memberIds as string[]) : [];
  const idsKey = JSON.stringify(memberIds);
  const emittedIds = useRef(idsKey);
  const [memberText, setMemberText] = useState(memberIds.join("\n"));
  useEffect(() => {
    if (idsKey !== emittedIds.current) setMemberText(memberIds.join("\n"));
    emittedIds.current = idsKey;
  }, [idsKey]);
  useEffect(
    () => setPicker(null),
    [
      dimensionId,
      enabled,
      expression.kind,
      app.workspaceId,
      app.applicationId,
      catalog.accessContext,
      catalog.revisions.metadata,
      catalog.revisions.policy,
      catalog.revisions.security,
    ],
  );
  function field(key: string, value: unknown) {
    onChange({ ...expression, [key]: value });
  }
  const anchor =
    expression.kind === "navigation"
      ? (expression as NavigationExpression).anchor?.memberId
      : expression.memberId;
  const canChoose =
    Boolean(catalog.functions["metadata.member.select"]) &&
    Boolean(dimensionId);
  const attribute = attributes.find(
    (item) => item.attribute_id === expression.attributeId,
  );
  const values =
    expression.operator === "in" ? (expression.value as Scalar[]) : [];
  return (
    <div ref={root} className="member-list-part-fields">
      {picker && enabled && (
        <MemberSelectionDialog
          app={app}
          catalog={catalog}
          request={{
            title:
              picker === "explicit"
                ? "Choose selection members"
                : "Choose starting member",
            dimensionId,
            dimensionName,
            metadataRevision: catalog.revisions.metadata,
            cardinality:
              picker === "explicit"
                ? { kind: "one-or-more" }
                : { kind: "exactly-one" },
            capability: {
              allowExplicitMembers: true,
              allowNativeBrowse: true,
              allowHierarchySelector: false,
              allowNamedMemberList: false,
              allowAttributeSelector: false,
              allowInlineExpression: false,
              allowExclusion: false,
              orderMatters: picker === "explicit",
            },
            initial:
              picker === "explicit"
                ? memberIds.length
                  ? { kind: "members", memberIds }
                  : null
                : anchor
                  ? { kind: "member", memberId: String(anchor) }
                  : null,
          }}
          members={[]}
          onCancel={() => setPicker(null)}
          onApply={(result) => {
            const ids = explicitMemberIds(result.include);
            if (picker === "explicit") field("memberIds", ids);
            else if (ids.length === 1) {
              if (expression.kind === "navigation")
                field("anchor", {
                  memberId: ids[0],
                  pathRelationshipIds:
                    anchor === ids[0]
                      ? (expression as NavigationExpression).anchor!
                          .pathRelationshipIds
                      : null,
                });
              else field("memberId", ids[0]);
            }
            setPicker(null);
          }}
        />
      )}
      {expression.kind === "explicit" && (
        <section aria-label="Selected members" className="member-list-explicit">
          <div className="member-list-explicit-summary">
            {Boolean(catalog.functions["metadata.member.select"]) && (
              <button
                type="button"
                disabled={!canChoose}
                aria-haspopup="dialog"
                onClick={() => setPicker("explicit")}
              >
                Choose members
              </button>
            )}
            <p>{memberIds.length} members selected · order is retained</p>
          </div>
          <details open={!catalog.functions["metadata.member.select"]}>
            <summary>Member IDs</summary>
            <label>
              Member IDs, one per line
              <textarea
                rows={5}
                value={memberText}
                onChange={(event) => {
                  setMemberText(event.target.value);
                  const ids = event.target.value
                    .split(/\n/)
                    .map((value) => value.trim())
                    .filter(Boolean);
                  emittedIds.current = JSON.stringify(ids);
                  field("memberIds", ids);
                }}
              />
            </label>
          </details>
        </section>
      )}
      {expression.kind === "navigation" && (
        <NativeNavigationControls
          value={expression as NavigationExpression}
          hierarchies={hierarchies}
          onChange={onChange}
          onChooseAnchor={canChoose ? () => setPicker("anchor") : undefined}
        />
      )}
      {legacyHierarchyKinds.includes(String(expression.kind)) && (
        <div className="member-list-identity-grid">
          <label>
            Hierarchy
            <input
              list={`${id}-hierarchies`}
              value={String(expression.hierarchyId ?? "")}
              onChange={(event) => field("hierarchyId", event.target.value)}
            />
          </label>
          <datalist id={`${id}-hierarchies`}>
            {hierarchies.map((item) => (
              <option key={item.hierarchyId} value={item.hierarchyId}>
                {item.name}
              </option>
            ))}
          </datalist>
          <label>
            Starting member ID
            <input
              value={String(expression.memberId ?? "")}
              onChange={(event) => field("memberId", event.target.value)}
            />
          </label>
          {canChoose && (
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => setPicker("anchor")}
            >
              Choose starting member
            </button>
          )}
          {expression.kind !== "base" ? (
            <label>
              <input
                type="checkbox"
                checked={expression.includeSelf === true}
                onChange={(event) => field("includeSelf", event.target.checked)}
              />
              Include starting member
            </label>
          ) : (
            <p>
              Base includes the starting member when it belongs to the hierarchy
              and has no qualifying children.
            </p>
          )}
        </div>
      )}
      {expression.kind === "parameter" && (
        <div>
          <label>
            Member input
            <select
              value={String(expression.name)}
              required
              aria-describedby={
                !inputs.some((input) => input.type === "Member")
                  ? `${id}-member-input-help`
                  : undefined
              }
              onChange={(event) => field("name", event.target.value)}
            >
              <option value="">Choose input</option>
              {inputs
                .filter((input) => input.type === "Member")
                .map((input, index) => (
                  <option key={index} value={input.name}>
                    {input.name || "Unnamed input"}
                  </option>
                ))}
            </select>
          </label>
          {!inputs.some((input) => input.type === "Member") && (
            <p id={`${id}-member-input-help`}>
              Add a Member input below, then choose it here.
            </p>
          )}
        </div>
      )}
      {expression.kind === "attribute" && (
        <>
          <div className="member-list-identity-grid">
            <label>
              Member attribute
              <input
                list={`${id}-attributes`}
                value={String(expression.attributeId ?? "")}
                onChange={(event) => field("attributeId", event.target.value)}
              />
            </label>
            <label>
              Attribute comparison
              <select
                value={String(expression.operator)}
                onChange={(event) =>
                  onChange({
                    ...expression,
                    operator: event.target.value,
                    value:
                      event.target.value === "exists"
                        ? true
                        : event.target.value === "in"
                          ? [""]
                          : "",
                  })
                }
              >
                {[
                  ["eq", "Equals"],
                  ["ne", "Does not equal"],
                  ["lt", "Less than"],
                  ["lte", "At most"],
                  ["gt", "Greater than"],
                  ["gte", "At least"],
                  ["contains", "Contains"],
                  ["starts_with", "Starts with"],
                  ["in", "Is one of"],
                  ["exists", "Has a value"],
                ].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {expression.operator === "exists" ? (
            <label>
              Attribute value
              <select
                value={String(expression.value)}
                onChange={(event) =>
                  field("value", event.target.value === "true")
                }
              >
                <option value="true">True</option>
                <option value="false">False</option>
              </select>
            </label>
          ) : expression.operator === "in" ? (
            <div className="member-list-values">
              {values.map((value, index) => (
                <div key={index}>
                  <ScalarField
                    label={`Value ${index + 1}`}
                    value={value}
                    onDraftChange={onDraftChange}
                    onChange={(next) =>
                      field(
                        "value",
                        values.map((item, i) => (i === index ? next : item)),
                      )
                    }
                  />
                  <button
                    type="button"
                    disabled={values.length <= 1}
                    onClick={(event) => {
                      if (
                        validEditorFields(
                          root.current,
                          event.currentTarget.parentElement,
                        )
                      )
                        field(
                          "value",
                          values.filter((_, i) => i !== index),
                        );
                    }}
                  >
                    Remove value {index + 1}
                  </button>
                </div>
              ))}
              <button
                type="button"
                disabled={values.length >= 100}
                onClick={() => field("value", [...values, ""])}
              >
                Add value
              </button>
            </div>
          ) : (
            <ScalarField
              key={`${expression.operator}:${expression.attributeId}`}
              label="Attribute value"
              value={expression.value as Scalar}
              suggestedType={attribute?.value_type}
              onDraftChange={onDraftChange}
              onChange={(value) => field("value", value)}
            />
          )}
          <p className="member-list-field-hint">
            Decimal and date values use text, preserving every digit.
          </p>
        </>
      )}
      {(expression.kind === "attribute" || expression.kind === "order") && (
        <datalist id={`${id}-attributes`}>
          {attributes.map((item) => (
            <option key={item.attribute_id} value={item.attribute_id}>
              {item.display_name} ({item.value_type})
            </option>
          ))}
        </datalist>
      )}
      {expression.kind === "order" && (
        <div className="member-list-identity-grid">
          <label>
            Order by
            <select
              value={String(expression.by)}
              onChange={(event) =>
                onChange({
                  ...expression,
                  by: event.target.value,
                  attributeId: event.target.value === "attribute" ? "" : null,
                })
              }
            >
              <option value="member_id">Member ID</option>
              <option value="name">Member name</option>
              <option value="attribute">Member attribute</option>
            </select>
          </label>
          <label>
            Direction
            <select
              value={String(expression.direction)}
              onChange={(event) => field("direction", event.target.value)}
            >
              <option value="ascending">Ascending</option>
              <option value="descending">Descending</option>
            </select>
          </label>
          {expression.by === "attribute" && (
            <label>
              Ordering attribute
              <input
                list={`${id}-attributes`}
                value={String(expression.attributeId ?? "")}
                onChange={(event) => field("attributeId", event.target.value)}
              />
            </label>
          )}
        </div>
      )}
    </div>
  );
}
