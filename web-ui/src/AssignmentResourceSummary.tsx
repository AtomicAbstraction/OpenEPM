import {
  scopeLabel,
  type Privilege,
  type ResourceScope,
} from "./authorization-config";
import { authorizationActionLabel } from "./authorization-display";

/** Display saved scope/action pairs; never infer a role's effective permissions. */
export function AssignmentResourceSummary({
  privileges,
  scopes,
  query,
}: {
  privileges: Privilege[];
  scopes: ResourceScope[];
  query: string;
}) {
  const term = query.trim().toLocaleLowerCase();
  const groups = [...new Set(privileges.map((item) => item.scopeId))].map(
    (scopeId) => {
      const scope = scopes.find((item) => item.scopeId === scopeId);
      const name = scope?.name || scopeId;
      const selection = scope
        ? scopeLabel(scope)
        : "Unavailable resource scope";
      const actions = privileges
        .filter((item) => item.scopeId === scopeId)
        .map((item) => ({
          id: item.action,
          label: authorizationActionLabel(item.action),
        }));
      const matchingActions = actions.filter(
        (action) =>
          term &&
          `${action.label} ${action.id}`.toLocaleLowerCase().includes(term),
      );
      return {
        scopeId,
        name,
        selection,
        actions,
        matchingActions,
        matches:
          matchingActions.length > 0 ||
          Boolean(
            term &&
              `${name} ${scopeId} ${selection}`
                .toLocaleLowerCase()
                .includes(term),
          ),
      };
    },
  );
  const matchingGroups = groups.filter((group) => group.matches);
  const visible = matchingGroups.length ? matchingGroups : groups.slice(0, 3);
  const visibleIds = new Set(visible.map((group) => group.scopeId));
  const remaining = groups.filter((group) => !visibleIds.has(group.scopeId));
  function resource(group: (typeof groups)[number]) {
    const matching = new Set(group.matchingActions.map((action) => action.id));
    const otherActions = group.actions.filter(
      (action) => !matching.has(action.id),
    );
    return (
      <li key={group.scopeId}>
        <strong>{group.name}</strong>
        <span>{group.selection}</span>
        {group.actions.length <= 2 ? (
          <span>{group.actions.map((action) => action.label).join("; ")}</span>
        ) : (
          <>
            {matching.size > 0 && (
              <ul
                className="assignment-matching-permissions"
                aria-label={`Matching permissions for ${group.name}`}
              >
                {group.matchingActions.map((action) => (
                  <li key={action.id}>{action.label}</li>
                ))}
              </ul>
            )}
            {otherActions.length > 0 && (
              <details key={term} className="assignment-permission-details">
                <summary>
                  {otherActions.length} {matching.size > 0 ? "other " : ""}
                  {otherActions.length === 1 ? "permission" : "permissions"}
                  <span className="sr-only"> for {group.name}</span>
                </summary>
                <ul
                  aria-label={`${matching.size > 0 ? "Other permissions" : "Permissions"} for ${group.name}`}
                >
                  {otherActions.map((action) => (
                    <li key={action.id}>{action.label}</li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </li>
    );
  }
  return (
    <>
      <ul className="authorization-permissions assignment-resource-summary">
        {visible.map(resource)}
      </ul>
      {remaining.length > 0 && (
        <details key={term}>
          <summary>
            {remaining.length} {matchingGroups.length ? "other" : "more"}{" "}
            resource {remaining.length === 1 ? "scope" : "scopes"}
          </summary>
          <ul className="authorization-permissions assignment-resource-summary">
            {remaining.map(resource)}
          </ul>
        </details>
      )}
    </>
  );
}
