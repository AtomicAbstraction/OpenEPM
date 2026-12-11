import { canonicalMemberListExpression } from "./member-selection/selection-types";
import {
  navigation,
  navigationLabels,
} from "./member-selection/native-selection";

export type SavedExpression = Record<string, unknown>;
export type ExpressionPath = (string | number)[];
export type ListInput = {
  name: string;
  type: "Member" | "String" | "Decimal" | "Boolean" | "Date";
  required: boolean;
};
export const listInputTypes = [
  "Member",
  "String",
  "Decimal",
  "Boolean",
  "Date",
] as const;
export const legacyHierarchyKinds = [
  "parents",
  "base",
  "children",
  "descendants",
  "ancestors",
  "siblings",
  "leaves",
];
export const expressionKinds = [
  ["explicit", "Selected members"],
  ["navigation", "Dimension or hierarchy"],
  ["attribute", "Member attribute"],
  ["parameter", "Member input"],
  ["union", "Combine selections"],
  ["intersection", "Keep members in common"],
  ["difference", "Exclude members"],
  ["order", "Order members"],
  ["parents", "Parents"],
  ["base", "This member if base"],
  ["children", "Children"],
  ["descendants", "Descendants"],
  ["ancestors", "Ancestors"],
  ["siblings", "Siblings"],
  ["leaves", "Strict leaf descendants (legacy)"],
] as const;
export function expressionObject(value: unknown): value is SavedExpression {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function expressionChildren(
  value: SavedExpression,
): { key: ExpressionPath; label: string; value: SavedExpression }[] {
  if (
    (value.kind === "union" || value.kind === "intersection") &&
    Array.isArray(value.items)
  )
    return value.items.map((item, index) => ({
      key: ["items", index],
      label: `${index + 1}.`,
      value: item,
    }));
  if (value.kind === "difference")
    return [
      {
        key: ["source"],
        label: "From",
        value: value.source as SavedExpression,
      },
      {
        key: ["subtract"],
        label: "Exclude",
        value: value.subtract as SavedExpression,
      },
    ];
  if (value.kind === "order")
    return [
      {
        key: ["source"],
        label: "Selection",
        value: value.source as SavedExpression,
      },
    ];
  return [];
}
export function expressionAt(
  root: SavedExpression,
  path: ExpressionPath,
): SavedExpression {
  let current: unknown = root;
  for (const key of path)
    current = (current as Record<string | number, unknown>)[key];
  return current as SavedExpression;
}
export function replaceExpression(
  root: SavedExpression,
  path: ExpressionPath,
  replacement: SavedExpression,
): SavedExpression {
  if (!path.length) return replacement;
  const [key, ...rest] = path;
  if (key === "items") {
    const [index, ...tail] = rest;
    return {
      ...root,
      items: (root.items as SavedExpression[]).map((item, i) =>
        i === index ? replaceExpression(item, tail, replacement) : item,
      ),
    };
  }
  return {
    ...root,
    [key]: replaceExpression(root[key] as SavedExpression, rest, replacement),
  };
}
export function newSavedExpression(
  kind: string,
  existing?: SavedExpression,
): SavedExpression {
  const source = existing ?? { kind: "explicit", memberIds: [] };
  if (kind === "explicit") return { kind, memberIds: [] };
  if (kind === "navigation") return navigation("all", null);
  if (kind === "attribute")
    return { kind, attributeId: "", operator: "eq", value: "" };
  if (kind === "parameter") return { kind, name: "" };
  if (kind === "union" || kind === "intersection") {
    return { kind, items: [source, { kind: "explicit", memberIds: [] }] };
  }
  if (kind === "difference")
    return { kind, source, subtract: { kind: "explicit", memberIds: [] } };
  if (kind === "order")
    return {
      kind,
      source,
      by: "member_id",
      direction: "ascending",
      attributeId: null,
    };
  return { kind, hierarchyId: "", memberId: "", includeSelf: false };
}

/** UI representability only. Saved parameters never enter the inline grammar. */
export function canComposeExpression(value: unknown): value is SavedExpression {
  let count = 0;
  function visit(value: unknown, depth: number): boolean {
    if (++count > 1000 || depth > 16 || !expressionObject(value)) return false;
    const keys = Object.keys(value).sort().join(",");
    if (value.kind === "parameter")
      return keys === "kind,name" && typeof value.name === "string";
    if (value.kind === "union" || value.kind === "intersection")
      return (
        keys === "items,kind" &&
        Array.isArray(value.items) &&
        value.items.length >= 2 &&
        value.items.length <= 64 &&
        value.items.every((item) => visit(item, depth + 1))
      );
    if (value.kind === "difference")
      return (
        keys === "kind,source,subtract" &&
        visit(value.source, depth + 1) &&
        visit(value.subtract, depth + 1)
      );
    if (value.kind === "order") {
      canonicalMemberListExpression({
        ...value,
        source: navigation("all", null),
        attributeId:
          value.by === "attribute" && value.attributeId === ""
            ? "draft"
            : value.attributeId,
      });
      return visit(value.source, depth + 1);
    }
    // Empty fields are representable form drafts. Validate their shape with
    // placeholders, while retaining every original field in the draft.
    const shape = { ...value };
    if (
      shape.kind === "explicit" &&
      Array.isArray(shape.memberIds) &&
      !shape.memberIds.length
    )
      shape.memberIds = ["draft"];
    if (shape.kind === "attribute" && shape.attributeId === "")
      shape.attributeId = "draft";
    if (legacyHierarchyKinds.includes(String(shape.kind))) {
      if (shape.hierarchyId === "") shape.hierarchyId = "draft";
      if (shape.memberId === "") shape.memberId = "draft";
    }
    if (shape.kind === "navigation") {
      if (shape.hierarchyId === "") shape.hierarchyId = "draft";
      if (expressionObject(shape.anchor) && shape.anchor.memberId === "")
        shape.anchor = { ...shape.anchor, memberId: "draft" };
    }
    canonicalMemberListExpression(shape);
    return true;
  }
  try {
    return visit(value, 1);
  } catch {
    return false;
  }
}
export function canComposeInputs(value: unknown): value is ListInput[] {
  return (
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every(
      (item) =>
        expressionObject(item) &&
        Object.keys(item).sort().join(",") === "name,required,type" &&
        typeof item.name === "string" &&
        listInputTypes.includes(item.type as ListInput["type"]) &&
        typeof item.required === "boolean",
    ) &&
    inputNameErrors(value.map((item) => item.name)).every((error) => !error)
  );
}

export function inputNameErrors(names: string[]): string[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return names.map((name) =>
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(name)
      ? "Use 1–200 letters, digits, periods, underscores, colons or hyphens, starting with a letter or digit."
      : counts.get(name)! > 1
        ? "Input names must be unique."
        : "",
  );
}
export function expressionSize(value: SavedExpression): {
  nodes: number;
  depth: number;
} {
  const children = expressionChildren(value).map((child) =>
    expressionSize(child.value),
  );
  return {
    nodes: 1 + children.reduce((sum, child) => sum + child.nodes, 0),
    depth: children.length
      ? 1 + Math.max(...children.map((child) => child.depth))
      : 1,
  };
}
export function referencesInput(value: SavedExpression, name: string): boolean {
  return (
    (value.kind === "parameter" && value.name === name) ||
    expressionChildren(value).some((child) =>
      referencesInput(child.value, name),
    )
  );
}
export function renameInputs(
  value: SavedExpression,
  names: ReadonlyMap<string, string>,
): SavedExpression {
  if (value.kind === "parameter") {
    const next = names.get(String(value.name));
    return next !== undefined && next !== value.name
      ? { ...value, name: next }
      : value;
  }
  // Visit each original reference once: A→B and B→C must not turn both into C.
  let next = value;
  for (const child of expressionChildren(value)) {
    const changed = renameInputs(child.value, names);
    if (changed === child.value) continue;
    if (next === value) next = { ...value };
    const [key, index] = child.key;
    if (index === undefined) next[key] = changed;
    else {
      if (next[key] === value[key])
        next[key] = [...(value[key] as SavedExpression[])];
      (next[key] as SavedExpression[])[index as number] = changed;
    }
  }
  return next;
}
export function expressionHeading(value: SavedExpression): string {
  if (value.kind === "explicit")
    return `Selected members · ${(value.memberIds as unknown[]).length}`;
  if (value.kind === "parameter")
    return `Member input · ${value.name || "Choose input"}`;
  if (value.kind === "navigation")
    return `${navigationLabels[value.operation as keyof typeof navigationLabels]}${value.hierarchyId ? ` · ${value.hierarchyId}` : ""}`;
  if (value.kind === "attribute")
    return `${value.attributeId || "Member attribute"} · ${value.operator}`;
  if (value.kind === "order")
    return `Order by ${value.by === "attribute" ? value.attributeId || "attribute" : String(value.by).replaceAll("_", " ")} · ${value.direction}`;
  return (
    expressionKinds.find(([kind]) => kind === value.kind)?.[1] ??
    String(value.kind)
  );
}

export function validEditorFields(
  container: HTMLElement | null,
  excluded?: HTMLElement | null,
): boolean {
  const invalid = [
    ...(container?.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >("input:invalid, select:invalid, textarea:invalid") ?? []),
  ].find((element) => !excluded?.contains(element));
  if (invalid) {
    invalid.reportValidity();
    invalid.focus();
    return false;
  }
  return true;
}
