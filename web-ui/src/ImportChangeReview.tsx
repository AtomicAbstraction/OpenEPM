import { useState } from "react";
import { MetadataTextValue } from "./metadata-text";
import "./import-change-review.css";
type Value = {
  present: boolean;
  amount?: string;
  text?: string;
  items?: Array<{ description: string; amount: string }>;
};
type Example = {
  action: "set" | "clear";
  members: Record<string, string>;
  valueKind: "numeric" | "text" | "detail";
  sourceRef: string | null;
  before: Value;
  after: Value;
  companionChanges?: Array<{
    valueKind: "numeric" | "text" | "detail";
    before: Value;
    after: Value;
  }>;
};
export type ImportReview = {
  format: "openepm-source-change-review-v1";
  mode: string;
  scopeMembers: Record<string, string>;
  scopeAll: boolean;
  periodSelection: unknown;
  metadataRevision: number;
  dataRevision: number;
  commitRevision: number;
  sampleLimitPerAction: number;
  setsComplete: boolean;
  clearsComplete: boolean;
  readRestricted: boolean;
  examples: Example[];
};

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const members = (value: unknown): value is Record<string, string> =>
  object(value) &&
  Object.entries(value).every(
    ([key, item]) =>
      key.length > 0 && typeof item === "string" && item.length > 0,
  );
const decimal = (value: unknown) =>
  typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value);
function validValue(value: unknown, kind: unknown): value is Value {
  if (!object(value) || typeof value.present !== "boolean") return false;
  if (!value.present) return Object.keys(value).length === 1;
  if (kind === "text")
    return Object.keys(value).length === 2 && typeof value.text === "string";
  if (kind === "numeric")
    return Object.keys(value).length === 2 && decimal(value.amount);
  return (
    Object.keys(value).length === 3 &&
    decimal(value.amount) &&
    Array.isArray(value.items) &&
    value.items.length <= 500 &&
    value.items.every(
      (item) =>
        object(item) &&
        Object.keys(item).length === 2 &&
        typeof item.description === "string" &&
        decimal(item.amount),
    )
  );
}

export function validateImportReview(
  value: unknown,
  mode: string,
  counts: { setCount: number; clearCount: number },
  factDimensions?: readonly string[],
): ImportReview {
  if (
    !object(value) ||
    value.format !== "openepm-source-change-review-v1" ||
    value.mode !== mode ||
    !members(value.scopeMembers) ||
    typeof value.scopeAll !== "boolean" ||
    ![value.metadataRevision, value.dataRevision, value.commitRevision].every(
      (pin) => Number.isSafeInteger(pin) && Number(pin) >= 0,
    ) ||
    value.sampleLimitPerAction !== 20 ||
    ![value.setsComplete, value.clearsComplete, value.readRestricted].every(
      (flag) => typeof flag === "boolean",
    ) ||
    !Array.isArray(value.examples) ||
    value.examples.length > 40 ||
    !value.examples.every(
      (item) =>
        object(item) &&
        ["set", "clear"].includes(String(item.action)) &&
        members(item.members) &&
        Object.keys(item.members).length > 0 &&
        ["numeric", "text", "detail"].includes(String(item.valueKind)) &&
        validValue(item.before, item.valueKind) &&
        validValue(item.after, item.valueKind) &&
        (item.companionChanges === undefined ||
          (Array.isArray(item.companionChanges) &&
            item.companionChanges.length <= 2 &&
            item.companionChanges.every(
              (change) =>
                object(change) &&
                ["numeric", "text", "detail"].includes(
                  String(change.valueKind),
                ) &&
                validValue(change.before, change.valueKind) &&
                validValue(change.after, change.valueKind),
            ))) &&
        (item.action === "set"
          ? typeof item.sourceRef === "string" &&
            item.sourceRef.length > 0 &&
            item.after.present
          : item.sourceRef === null &&
            item.before.present &&
            !item.after.present),
    )
  )
    throw new Error("INVALID_SOURCE_CHANGE_REVIEW");
  const fixedScope = Object.entries(value.scopeMembers);
  if (
    value.examples.some((item) =>
      fixedScope.some(
        ([axis, member]) =>
          !Object.hasOwn(item.members, axis) || item.members[axis] !== member,
      ),
    )
  )
    throw new Error(
      "A change example falls outside the selected destination scope.",
    );
  if (
    factDimensions &&
    value.examples.some(
      ({ members }) =>
        Object.keys(members).length !== factDimensions.length ||
        factDimensions.some((axis) => !Object.hasOwn(members, axis)),
    )
  )
    throw new Error(
      "A change example does not match the selected fact dimensions.",
    );
  if (mode === "merge" && counts.clearCount !== 0)
    throw new Error("A merge preview cannot clear omitted values.");
  const sets = value.examples.filter((item) => item.action === "set").length;
  const clears = value.examples.length - sets;
  if (
    sets > 20 ||
    clears > 20 ||
    sets > counts.setCount ||
    clears > counts.clearCount ||
    value.setsComplete !== (sets === counts.setCount) ||
    value.clearsComplete !== (clears === counts.clearCount)
  )
    throw new Error("INVALID_SOURCE_CHANGE_REVIEW_COMPLETENESS");
  const identities = value.examples.map((item) =>
    JSON.stringify([
      item.action,
      item.valueKind,
      Object.entries(item.members).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    ]),
  );
  if (
    new Set(identities).size !== identities.length ||
    value.examples.some((item) => {
      const kinds = (item.companionChanges || []).map(
        (change: { valueKind: string }) => change.valueKind,
      );
      return (
        kinds.includes(item.valueKind) || new Set(kinds).size !== kinds.length
      );
    })
  )
    throw new Error("INVALID_SOURCE_CHANGE_REVIEW_DUPLICATE");
  return value as ImportReview;
}

function valueText(value: Value, kind: string): string {
  if (!value.present) return "Absent";
  if (kind === "text")
    return value.text === "" ? "Empty text (present)" : value.text!;
  if (kind === "detail")
    return `${value.amount} · ${value.items!.length} detail items`;
  return value.amount!;
}

function ReviewedValue({
  value,
  kind,
  label,
}: {
  value: Value;
  kind: string;
  label: string;
}) {
  const text = valueText(value, kind);
  return (
    <>
      {kind === "text" ? <MetadataTextValue text={text} label={label} /> : text}
      {value.present && kind === "detail" && (
        <details>
          <summary>Supporting detail items</summary>
          <ul>
            {value.items!.map((item, index) => (
              <li key={index}>
                {item.description}: {item.amount}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function coordinateText(coordinate: Record<string, string>) {
  return Object.entries(coordinate)
    .map(([dimension, member]) => `${dimension}: ${member}`)
    .join("; ");
}

export function ImportChangeReview({
  review,
  scenarioSource,
  showTarget = true,
}: {
  review: ImportReview | null;
  showTarget?: boolean;
  scenarioSource?: { dimensionId: string; memberId: string };
}) {
  const [fullCoordinates, setFullCoordinates] = useState(false);
  if (!review)
    return (
      <p role="status">
        Preview the current input to inspect authorized before/after examples.
        Counts alone do not describe individual changes.
      </p>
    );
  const sharedMembers =
    review.examples.length > 1
      ? Object.entries(review.examples[0].members).filter(
          ([dimension, member]) =>
            review.examples.every((item) => item.members[dimension] === member),
        )
      : [];
  const sharedDimensions = new Set(
    sharedMembers.map(([dimension]) => dimension),
  );
  return (
    <section
      className="import-change-review"
      aria-label={
        scenarioSource
          ? "Scenario copy change examples"
          : "Import change examples"
      }
    >
      <p className="change-review-explanation">
        {review.mode === "replace"
          ? "Replace clears omitted values only within the selected scope."
          : "Merge preserves omitted values."}{" "}
        Zero, empty text and absence are distinct.
      </p>
      {showTarget && (
        <p className="change-review-target">
          Target:{" "}
          {review.scopeAll
            ? "whole application"
            : coordinateText(review.scopeMembers)}
          .{" "}
          {review.periodSelection != null
            ? "An additional period selection applies to this intent."
            : ""}
        </p>
      )}
      <p>
        {review.setsComplete && review.clearsComplete
          ? "All changes are shown."
          : `Bounded examples: at most ${review.sampleLimitPerAction} sets and ${review.sampleLimitPerAction} clears. Use the full counts above to understand scope.`}{" "}
        {review.readRestricted
          ? "Some examples are withheld by current read permissions."
          : ""}
      </p>
      {sharedMembers.length > 0 && (
        <div className="change-shared-context">
          <div className="change-coordinate-controls">
            <strong>Shared by these examples</strong>
            <button
              type="button"
              aria-pressed={fullCoordinates}
              onClick={() => setFullCoordinates((current) => !current)}
            >
              {fullCoordinates
                ? "Show differing members"
                : "Show full coordinates"}
            </button>
          </div>
          <dl aria-label="Members shared by displayed examples">
            {sharedMembers.map(([dimension, member]) => (
              <div key={dimension}>
                <dt>{dimension}</dt>
                <dd>{member}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <div className="react-grid-scroll">
        <table className="react-cube-grid" role="table">
          <caption>Before and after</caption>
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">
                {scenarioSource ? "Destination coordinate" : "Coordinate"}
              </th>
              <th scope="col" role="columnheader">
                Before
              </th>
              <th scope="col" role="columnheader">
                After
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {review.examples.map((item, index) => (
              <tr key={index} role="row">
                <th className="change-coordinate" scope="row" role="rowheader">
                  <dl>
                    {Object.entries(item.members)
                      .filter(
                        ([dimension]) =>
                          fullCoordinates || !sharedDimensions.has(dimension),
                      )
                      .map(([dimension, member]) => (
                        <div key={dimension}>
                          <dt>{dimension}:</dt>
                          <dd>{member}</dd>
                        </div>
                      ))}
                  </dl>
                  {!fullCoordinates &&
                    Object.keys(item.members).every((dimension) =>
                      sharedDimensions.has(dimension),
                    ) && <span>Shared coordinate above</span>}
                  <div className="change-action">
                    <span>
                      {item.action === "clear"
                        ? "Clear omitted value"
                        : item.before.present
                          ? "Replace supplied value"
                          : "Add supplied value"}
                    </span>
                    {" · "}
                    {item.valueKind}
                  </div>
                  {item.action === "clear" ? (
                    <div className="change-source-note">
                      {scenarioSource
                        ? "Omitted from source"
                        : "Omitted from input"}
                    </div>
                  ) : (
                    <details className="change-source">
                      <summary>
                        {scenarioSource
                          ? "Source coordinate"
                          : "Source reference"}
                      </summary>
                      {scenarioSource && (
                        <p>
                          {coordinateText({
                            ...item.members,
                            [scenarioSource.dimensionId]:
                              scenarioSource.memberId,
                          })}
                        </p>
                      )}
                      {item.sourceRef && <code>{item.sourceRef}</code>}
                    </details>
                  )}
                </th>
                <td
                  role="cell"
                  className={
                    item.valueKind === "text" ? "change-text" : "change-number"
                  }
                >
                  <span className="change-value-label" aria-hidden="true">
                    Before
                  </span>
                  <ReviewedValue
                    value={item.before}
                    kind={item.valueKind}
                    label={`Before change · ${coordinateText(item.members)}`}
                  />
                  {item.companionChanges?.map((change, i) => (
                    <div key={i}>
                      Linked {change.valueKind}:{" "}
                      <ReviewedValue
                        value={change.before}
                        kind={change.valueKind}
                        label={`Before change · Linked ${change.valueKind} · ${coordinateText(item.members)}`}
                      />
                    </div>
                  ))}
                </td>
                <td
                  role="cell"
                  className={
                    item.valueKind === "text" ? "change-text" : "change-number"
                  }
                >
                  <span className="change-value-label" aria-hidden="true">
                    After
                  </span>
                  <ReviewedValue
                    value={item.after}
                    kind={item.valueKind}
                    label={`After change · ${coordinateText(item.members)}`}
                  />
                  {item.companionChanges?.map((change, i) => (
                    <div key={i}>
                      Linked {change.valueKind}:{" "}
                      <ReviewedValue
                        value={change.after}
                        kind={change.valueKind}
                        label={`After change · Linked ${change.valueKind} · ${coordinateText(item.members)}`}
                      />
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="change-review-revisions">
        <summary>Review revisions</summary>
        <p>
          Metadata {review.metadataRevision} · Data {review.dataRevision} ·
          Commit {review.commitRevision}
        </p>
      </details>
    </section>
  );
}
