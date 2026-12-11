import { useState } from "react";
import { AssignmentIdentityChoice } from "./AssignmentIdentityChoice";
import { AssignmentScopeChoices } from "./AssignmentScopeChoices";
import { authorizationActionLabel } from "./authorization-display";
import {
  scopeLabel,
  type Action,
  type Privilege,
  type ResourceScope,
} from "./authorization-config";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Presentation follows the published contract; this does not authorize a grant. */
export function assignmentPrivilegeLimit(specification: unknown) {
  const program = object(object(specification)?.programSchema);
  const args = object(object(program?.properties)?.arguments);
  const changes = object(object(args?.properties)?.changes);
  const variants = object(changes?.items)?.oneOf;
  if (!Array.isArray(variants)) return undefined;
  const assignments = variants
    .map((variant) => object(object(variant)?.properties))
    .filter((properties) => object(properties?.op)?.const === "putAssignment");
  if (assignments.length !== 1) return undefined;
  const privileges = object(assignments[0]?.privileges);
  const limit = privileges?.maxItems;
  return privileges?.type === "array" &&
    Number.isSafeInteger(limit) &&
    (limit as number) > 0
    ? (limit as number)
    : undefined;
}

export function AssignmentPermissions({
  roleActions,
  actions,
  scopes,
  privileges,
  disabled,
  privilegeLimit,
  onChange,
}: {
  roleActions: string[];
  actions: Action[];
  scopes: ResourceScope[];
  privileges: Privilege[];
  disabled: boolean;
  privilegeLimit?: number;
  onChange: (privileges: Privilege[]) => void;
}) {
  const [commonScope, setCommonScope] = useState("");
  const byAction = new Map(actions.map((action) => [action.action, action]));
  const availableByKinds = new Map<string, ResourceScope[]>();
  const selected = new Map<string, Set<string>>();
  for (const privilege of privileges) {
    if (!selected.has(privilege.action))
      selected.set(privilege.action, new Set());
    selected.get(privilege.action)!.add(privilege.scopeId);
  }
  const rows = roleActions.map((action) => {
    const permission = byAction.get(action);
    const kinds = permission?.scopeKinds ?? [];
    const key = JSON.stringify([...kinds].sort());
    if (!availableByKinds.has(key))
      availableByKinds.set(
        key,
        scopes.filter((scope) => kinds.includes(scope.scopeKind)),
      );
    return {
      action,
      label: authorizationActionLabel(action),
      canDelegate: Boolean(permission?.canDelegate),
      available: availableByKinds.get(key)!,
      selectedIds: [...(selected.get(action) ?? [])],
    };
  });
  const compatibleByKind = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.canDelegate) continue;
    for (const kind of byAction.get(row.action)?.scopeKinds ?? []) {
      if (!compatibleByKind.has(kind)) compatibleByKind.set(kind, []);
      compatibleByKind.get(kind)!.push(row);
    }
  }
  const commonChoices = scopes.flatMap((scope) => {
    const compatible = compatibleByKind.get(scope.scopeKind) ?? [];
    return compatible.length > 1 ? [{ scope, compatible }] : [];
  });
  const chosen = commonChoices.find(
    (choice) => choice.scope.scopeId === commonScope,
  );
  const additions =
    chosen?.compatible
      .filter((row) => !selected.get(row.action)?.has(commonScope))
      .map((row) => ({ action: row.action, scopeId: commonScope })) ?? [];
  const total = privileges.length + additions.length;
  const overLimit = privilegeLimit !== undefined && total > privilegeLimit;
  const assigned = rows.filter((row) => row.selectedIds.length).length;
  return (
    <section className="assignment-permissions" aria-label="Permission scopes">
      <div className="assignment-permissions-heading">
        <h4>Permission scopes</h4>
        <p role="status">
          {assigned} of {rows.length} permissions assigned
        </p>
      </div>
      {!disabled &&
        privilegeLimit !== undefined &&
        commonChoices.length > 0 && (
          <details className="assignment-common-scope">
            <summary>Use a scope for multiple permissions</summary>
            <div className="assignment-common-scope-controls">
              <AssignmentIdentityChoice
                label="Common resource scope"
                noun="scope"
                value={commonScope}
                disabled={disabled}
                choices={commonChoices.map(({ scope, compatible }) => ({
                  id: scope.scopeId,
                  name: scope.name,
                  detail: `${scopeLabel(scope)} · ${compatible.length} compatible permissions`,
                  optionLabel: `${scope.name} · ${scopeLabel(scope)}`,
                }))}
                onChange={setCommonScope}
              />
              <button
                type="button"
                disabled={disabled || !additions.length || overLimit}
                onClick={() => {
                  if (disabled || !additions.length || overLimit) return;
                  onChange([...privileges, ...additions]);
                }}
              >
                {chosen
                  ? `Add scope to ${additions.length} ${additions.length === 1 ? "permission" : "permissions"}`
                  : "Add scope"}
              </button>
            </div>
            {chosen && (
              <p className="assignment-common-scope-description">
                {additions.length
                  ? `Adds ${chosen.scope.name} to the permissions listed below. Existing scopes remain selected.`
                  : "All compatible permissions already use this scope."}
              </p>
            )}
            {overLimit && (
              <p role="status">
                This would create {total} scope grants. The application allows{" "}
                {privilegeLimit} per assignment.
              </p>
            )}
            {additions.length > 0 && (
              <details className="assignment-common-scope-affected">
                <summary>{additions.length} permissions to update</summary>
                <ul>
                  {additions.map(({ action }) => (
                    <li key={action}>{authorizationActionLabel(action)}</li>
                  ))}
                </ul>
              </details>
            )}
          </details>
        )}
      <div className="assignment-permissions-columns" aria-hidden="true">
        <span>Permission</span>
        <span>Resource scopes</span>
      </div>
      <div className="authorization-assignment-scopes">
        {rows.map((row) => (
          <AssignmentScopeChoices
            key={row.action}
            label={row.label}
            available={row.available}
            selectedIds={row.selectedIds}
            disabled={disabled}
            canDelegate={row.canDelegate}
            onToggle={(scopeId, checked) => {
              if (
                disabled ||
                !row.canDelegate ||
                !row.available.some((scope) => scope.scopeId === scopeId)
              )
                return;
              const exists = selected.get(row.action)?.has(scopeId) ?? false;
              if (exists === checked) return;
              onChange(
                checked
                  ? [...privileges, { action: row.action, scopeId }]
                  : privileges.filter(
                      (p) => p.action !== row.action || p.scopeId !== scopeId,
                    ),
              );
            }}
          />
        ))}
      </div>
    </section>
  );
}
