import { useEffect, useRef, useState } from "react";
import {
  DimensionTagScopePicker,
  TAG_CATALOG,
} from "./DimensionTagScopePicker";
import { SavedViewScopePicker, OBJECT_CATALOG } from "./SavedViewScopePicker";
import { scopeLabel, validWorkflowDuties } from "./authorization-config";
import { StarterRoleTemplates } from "./StarterRoleTemplates";
import { AuthorizationCatalogue } from "./AuthorizationCatalogue";
import { RoleActionPicker } from "./RoleActionPicker";
import { authorizationActionLabel } from "./authorization-display";
import type { Configuration, Change } from "./authorization-config";
import type { ApplicationCatalog, ApplicationSummary } from "./types";

type Props = {
  panel: "roles" | "scopes";
  app: ApplicationSummary;
  catalog: ApplicationCatalog;
  config: Configuration;
  viewOwner: string;
  initialSelectedId: string;
  onSelect: (id: string, userInitiated?: boolean) => void;
  locked: boolean;
  editable: boolean;
  contextCurrent: boolean;
  dirty: boolean;
  edit: () => void;
  onReset: () => void;
  onPreview: (change: Change) => void;
  onAssignRole?: (roleId: string) => void;
  restoredChange?: Change | null;
  onRestored?: (change: Change) => void;
};
const kindLabels: Record<string, string> = {
  entire_application: "Entire application",
  dimension_tags: "Dimensional tags",
  exact_object: "Exact object",
};

export function AuthorizationDefinitions({
  panel,
  app,
  catalog,
  config,
  viewOwner,
  initialSelectedId,
  onSelect,
  locked,
  editable,
  contextCurrent,
  dirty,
  edit,
  onReset,
  onPreview,
  onAssignRole,
  restoredChange,
  onRestored,
}: Props) {
  const [id, setId] = useState("");
  const [open, setOpen] = useState(false);
  const [newRoleMethod, setNewRoleMethod] = useState<"starter" | "custom">(
    "starter",
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const returnButton = useRef<HTMLButtonElement | null>(null);
  const catalogue = useRef<HTMLDivElement>(null);
  const pendingRestore = useRef(initialSelectedId);
  const [returnNotice, setReturnNotice] = useState("");
  const restoreReturn = useRef(false);
  const [name, setName] = useState("");
  const [actions, setActions] = useState<string[]>([]);
  const [duties, setDuties] = useState<string[]>([]);
  const [exactDuty, setExactDuty] = useState("");
  const [scopeKind, setKind] = useState("");
  const [selector, setSelector] = useState<Record<string, unknown>>({});
  const rolePanel = panel === "roles";
  const noun = rolePanel ? "role" : "scope";
  const scopeKinds = new Set(
    config.actions.flatMap((action) => action.scopeKinds),
  );
  useEffect(() => {
    if (open) heading.current?.focus();
    else if (restoreReturn.current) {
      restoreReturn.current = false;
      if (returnButton.current?.isConnected) returnButton.current.focus();
      else catalogue.current?.querySelector("input")?.focus();
    }
  }, [open, id, newRoleMethod]);
  useEffect(() => {
    if (locked || !contextCurrent || dirty || !pendingRestore.current) return;
    const found = rolePanel
      ? config.roles.some((row) => row.roleId === pendingRestore.current)
      : config.scopes.some((row) => row.scopeId === pendingRestore.current);
    if (found) choose(pendingRestore.current);
    else if (config.nextAfter[panel]) {
      setReturnNotice(
        `The previously open ${noun} is not in the loaded page. Load more ${panel} to find it, or open another ${noun}.`,
      );
    } else {
      pendingRestore.current = "";
      onSelect("");
      setReturnNotice(
        `The previously open ${noun} is no longer available in the current configuration.`,
      );
    }
  }, [config, locked, contextCurrent, dirty]);
  useEffect(() => {
    if (!restoredChange || locked || !contextCurrent) return;
    if (
      restoredChange.op === "putAssignment" ||
      restoredChange.op === "removeAssignment"
    )
      return;
    const isRole = "roleId" in restoredChange;
    if (isRole !== rolePanel) return;
    const nextId = isRole ? restoredChange.roleId : restoredChange.scopeId;
    const role = config.roles.find((row) => row.roleId === nextId);
    const scope = config.scopes.find((row) => row.scopeId === nextId);
    pendingRestore.current = "";
    setReturnNotice("");
    setId(nextId);
    setNewRoleMethod("custom");
    setName(
      "name" in restoredChange
        ? restoredChange.name
        : (rolePanel ? role?.name : scope?.name) || "",
    );
    setActions(
      restoredChange.op === "putRole"
        ? restoredChange.actions
        : role?.actions || [],
    );
    setDuties(
      restoredChange.op === "putRole"
        ? (restoredChange.workflowDuties ?? role?.workflowDuties ?? [])
        : role?.workflowDuties || [],
    );
    setExactDuty("");
    setKind(
      restoredChange.op === "putScope"
        ? restoredChange.scopeKind
        : scope?.scopeKind || "",
    );
    setSelector(
      restoredChange.op === "putScope"
        ? restoredChange.selector
        : scope?.selector || {},
    );
    setOpen(true);
    onRestored?.(restoredChange);
  }, [restoredChange, locked, contextCurrent]);

  function choose(next: string, trigger?: HTMLButtonElement) {
    if (dirty && !window.confirm(`Discard the current ${noun} draft?`)) return;
    pendingRestore.current = "";
    setReturnNotice("");
    onSelect(next, Boolean(trigger));
    const role = rolePanel
      ? config.roles.find((row) => row.roleId === next)
      : undefined;
    const scope = rolePanel
      ? undefined
      : config.scopes.find((row) => row.scopeId === next);
    onReset();
    setId(next);
    setNewRoleMethod(config.roleTemplates?.length ? "starter" : "custom");
    setName(role?.name || scope?.name || "");
    setActions(role?.actions || []);
    setDuties(role?.workflowDuties || []);
    setExactDuty("");
    setKind(scope?.scopeKind || "");
    setSelector(scope?.selector || {});
    if (trigger) returnButton.current = trigger;
    setOpen(true);
  }
  function chooseRoleMethod(method: "starter" | "custom") {
    if (
      locked ||
      method === newRoleMethod ||
      (dirty && !window.confirm("Discard the current role draft?"))
    )
      return;
    onReset();
    setName("");
    setActions([]);
    setDuties([]);
    setExactDuty("");
    setNewRoleMethod(method);
  }
  function close() {
    if (
      locked ||
      (dirty && !window.confirm(`Discard the current ${noun} draft?`))
    )
      return;
    onReset();
    pendingRestore.current = "";
    setReturnNotice("");
    onSelect("", true);
    restoreReturn.current = true;
    setOpen(false);
  }

  function forward() {
    if (!name.trim() || !editable || locked) return;
    if (rolePanel && actions.length)
      onPreview({
        op: "putRole",
        roleId: id || `role-${crypto.randomUUID()}`,
        name: name.trim(),
        actions,
        ...(dutiesChanged ? { workflowDuties: duties } : {}),
      });
    else if (!rolePanel && scopeKind)
      onPreview({
        op: "putScope",
        scopeId: id || `scope-${crypto.randomUUID()}`,
        name: name.trim(),
        scopeKind,
        selector,
      });
  }
  const priorDuties =
    config.roles.find((role) => role.roleId === id)?.workflowDuties ?? [];
  const dutiesChanged =
    duties.length !== priorDuties.length ||
    duties.some((duty) => !priorDuties.includes(duty));
  const hasWriteActions =
    actions.includes("facts.read") && actions.includes("facts.write");
  const allowsDuty =
    config.authorizationMode === "group_assignments" && hasWriteActions;
  const editableDuties =
    editable && !locked && config.canManageWorkflowDuties === true;
  function toggleDuty(duty: string, checked: boolean) {
    if (!editableDuties || (checked && (!allowsDuty || duties.length >= 100)))
      return;
    edit();
    setDuties(
      checked
        ? [...new Set([...duties, duty])].sort()
        : duties.filter((item) => item !== duty),
    );
    setExactDuty("");
  }
  const maySave = Boolean(
    name.trim() &&
      (rolePanel
        ? actions.length && (hasWriteActions || !duties.length)
        : scopeKind === "entire_application" ||
          (scopeKind && Object.keys(selector).length > 0)),
  );
  const showStarterChoice =
    rolePanel && !id && Boolean(config.roleTemplates?.length);
  const useStarter = showStarterChoice && newRoleMethod === "starter";
  return (
    <>
      {returnNotice && <p role="status">{returnNotice}</p>}
      <div hidden={open} ref={catalogue}>
        <AuthorizationCatalogue
          viewOwner={viewOwner}
          name={rolePanel ? "Roles" : "Resource scopes"}
          columns={
            rolePanel
              ? ["Role", "Allowed work", "Loaded assignments"]
              : ["Resource scope", "Selection", "Loaded assignments"]
          }
          locked={locked}
          createLabel={rolePanel ? "New role" : "New resource scope"}
          onCreate={editable ? (trigger) => choose("", trigger) : undefined}
          onOpen={(next, trigger) => choose(next, trigger)}
          rows={
            rolePanel
              ? config.roles.map((role) => ({
                  id: role.roleId,
                  label: `role ${role.name}`,
                  search: [
                    role.name,
                    role.roleId,
                    ...role.actions,
                    ...role.actions.map(authorizationActionLabel),
                  ].join(" "),
                  cells: (query) => {
                    const term = query.trim().toLocaleLowerCase();
                    const matches = role.actions.filter(
                      (action) =>
                        term &&
                        `${action} ${authorizationActionLabel(action)}`
                          .toLocaleLowerCase()
                          .includes(term),
                    );
                    const visible = matches.length
                      ? matches
                      : role.actions.slice(0, 3);
                    const visibleActions = new Set(visible);
                    const remaining = role.actions.filter(
                      (action) => !visibleActions.has(action),
                    );
                    return [
                      <>
                        {role.name}
                        <span className="security-identity-secondary">
                          {role.roleId}
                        </span>
                      </>,
                      <>
                        <ul className="authorization-action-list">
                          {visible.map((action) => (
                            <li key={action}>
                              {authorizationActionLabel(action)}
                            </li>
                          ))}
                        </ul>
                        {remaining.length > 0 && (
                          <details key={term}>
                            <summary>
                              {remaining.length}{" "}
                              {matches.length ? "other" : "more"} actions
                            </summary>
                            <ul className="authorization-action-list">
                              {remaining.map((action) => (
                                <li key={action}>
                                  {authorizationActionLabel(action)}
                                </li>
                              ))}
                            </ul>
                          </details>
                        )}
                      </>,
                      config.assignments.filter(
                        (item) => item.roleId === role.roleId,
                      ).length,
                    ];
                  },
                }))
              : config.scopes.map((scope) => ({
                  id: scope.scopeId,
                  label: `resource scope ${scope.name}`,
                  search: [scope.name, scope.scopeId, scopeLabel(scope)].join(
                    " ",
                  ),
                  cells: [
                    <>
                      {scope.name}
                      <span className="security-identity-secondary">
                        {scope.scopeId}
                      </span>
                    </>,
                    scopeLabel(scope),
                    config.assignments.filter((item) =>
                      item.privileges.some(
                        (privilege) => privilege.scopeId === scope.scopeId,
                      ),
                    ).length,
                  ],
                }))
          }
        />
      </div>
      {open && (
        <article className="authorization-editor">
          <div className="section-heading-row">
            <h3 ref={heading} tabIndex={-1}>
              {id ? name || id : rolePanel ? "New role" : "New resource scope"}
            </h3>
            <div className="inline-actions">
              {rolePanel && id && onAssignRole && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => onAssignRole(id)}
                >
                  Assign to group
                </button>
              )}
              <button type="button" disabled={locked} onClick={close}>
                {rolePanel ? "All roles" : "All resource scopes"}
              </button>
            </div>
          </div>
          {id && (
            <p className="authorization-object-code">
              {rolePanel ? "Role" : "Scope"} · {id}
            </p>
          )}
          {showStarterChoice && (
            <div
              className="role-creation-method"
              role="group"
              aria-label="Role creation method"
            >
              <button
                type="button"
                disabled={locked}
                aria-pressed={newRoleMethod === "starter"}
                onClick={() => chooseRoleMethod("starter")}
              >
                Starter role
              </button>
              <button
                type="button"
                disabled={locked}
                aria-pressed={newRoleMethod === "custom"}
                onClick={() => chooseRoleMethod("custom")}
              >
                Custom role
              </button>
            </div>
          )}
          {rolePanel && config.roleTemplates?.length && (id || useStarter) ? (
            <StarterRoleTemplates
              config={config}
              selectedRoleId={id}
              locked={locked}
              editable={editable}
              onChoose={onReset}
              onPreview={(change) => {
                if (
                  id &&
                  dirty &&
                  !window.confirm("Discard the current role draft?")
                )
                  return;
                onReset();
                onPreview(change);
              }}
            />
          ) : null}
          {(editable || id) && !useStarter && (
            <fieldset disabled={locked || !editable}>
              <legend className="authorization-fieldset-label">
                {rolePanel ? "Role actions" : "Resource selection"}
              </legend>
              <label className="form-field">
                {rolePanel ? "Role name" : "Scope name"}
                <input
                  value={name}
                  maxLength={160}
                  onChange={(e) => {
                    edit();
                    setName(e.target.value);
                  }}
                />
              </label>
              {rolePanel ? (
                <>
                  <RoleActionPicker
                    choices={config.actions}
                    selected={actions}
                    onChange={(next) => {
                      edit();
                      setActions(next);
                    }}
                  />
                  {config.canManageWorkflowDuties !== undefined && (
                    <fieldset disabled={!editableDuties}>
                      <legend>Planning workflow duties</legend>
                      <p>
                        A duty applies only where this same group assignment
                        permits reading and writing the cell.
                      </p>
                      {editableDuties &&
                        config.authorizationMode === "group_assignments" &&
                        !hasWriteActions && (
                          <p>
                            Select both Read planning data and Write planning
                            data to add a duty.
                          </p>
                        )}
                      {[
                        ...new Set([
                          ...(config.availableWorkflowDuties ?? []),
                          ...duties,
                        ]),
                      ]
                        .sort()
                        .map((duty) => (
                          <label key={duty} className="review-checkbox">
                            <input
                              type="checkbox"
                              checked={duties.includes(duty)}
                              disabled={
                                (!allowsDuty || duties.length >= 100) &&
                                !duties.includes(duty)
                              }
                              onChange={(event) =>
                                toggleDuty(duty, event.target.checked)
                              }
                            />
                            {duty}
                          </label>
                        ))}
                      {!duties.length &&
                        !config.availableWorkflowDuties?.length && (
                          <p>No planning duties linked to this role.</p>
                        )}
                      {config.workflowDutiesComplete === false && (
                        <>
                          <label className="form-field">
                            Additional duty ID from the active policy
                            <input
                              value={exactDuty}
                              maxLength={200}
                              onChange={(event) =>
                                setExactDuty(event.target.value)
                              }
                            />
                          </label>
                          <button
                            type="button"
                            disabled={
                              !allowsDuty ||
                              duties.length >= 100 ||
                              !validWorkflowDuties([exactDuty]) ||
                              duties.includes(exactDuty)
                            }
                            onClick={() => toggleDuty(exactDuty, true)}
                          >
                            Add duty by ID
                          </button>
                        </>
                      )}
                    </fieldset>
                  )}
                </>
              ) : (
                <>
                  <label className="form-field">
                    Selection type
                    <select
                      aria-label="Selection type"
                      value={scopeKind}
                      onChange={(e) => {
                        edit();
                        setKind(e.target.value);
                        setSelector({});
                      }}
                    >
                      <option value="">Choose a selection type</option>
                      {Object.entries(kindLabels)
                        .filter(
                          ([kind]) =>
                            scopeKinds.has(kind) || kind === scopeKind,
                        )
                        .map(([kind, label]) => (
                          <option key={kind} value={kind}>
                            {label}
                          </option>
                        ))}
                    </select>
                  </label>
                  {scopeKind === "dimension_tags" && (
                    <DimensionTagScopePicker
                      key={JSON.stringify([
                        app.workspaceId,
                        app.applicationId,
                        config.snapshotToken,
                        id,
                      ])}
                      app={app}
                      available={
                        contextCurrent &&
                        Boolean(catalog.functions[TAG_CATALOG])
                      }
                      disabled={locked || !editable}
                      selector={selector}
                      onChange={(next) => {
                        edit();
                        setSelector(next);
                      }}
                    />
                  )}
                  {scopeKind === "exact_object" && (
                    <SavedViewScopePicker
                      key={JSON.stringify([
                        app.workspaceId,
                        app.applicationId,
                        config.snapshotToken,
                        id,
                      ])}
                      app={app}
                      available={
                        contextCurrent &&
                        Boolean(catalog.functions[OBJECT_CATALOG])
                      }
                      selector={selector}
                      onSelect={(next) => {
                        edit();
                        setSelector(next);
                      }}
                    />
                  )}
                </>
              )}
              {editable && (
                <button type="button" disabled={!maySave} onClick={forward}>
                  Preview {noun}
                </button>
              )}
              {editable && id && (
                <button
                  type="button"
                  onClick={() =>
                    onPreview(
                      rolePanel
                        ? { op: "removeRole", roleId: id }
                        : { op: "removeScope", scopeId: id },
                    )
                  }
                >
                  Preview {noun} removal
                </button>
              )}
            </fieldset>
          )}
        </article>
      )}
    </>
  );
}
