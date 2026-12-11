import type { Configuration } from "./authorization-config";
import { authorizationActionLabel } from "./authorization-display";

function groupFor(action: string) {
  if (action.startsWith("facts.")) return "Planning data";
  if (action.startsWith("metadata.")) return "Model";
  if (action.startsWith("rules.") || action === "python.environment.manage")
    return "Calculations";
  if (action.startsWith("planning.")) return "Planning policies";
  if (action.startsWith("views.")) return "Saved views";
  if (/^(application|access|roles)\./.test(action)) return "Application access";
  return "Additional permissions";
}

/** Groups the server's exact action choices. It does not infer permissions. */
export function RoleActionPicker({
  choices,
  selected,
  onChange,
}: {
  choices: Configuration["actions"];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const bases = [
    ...new Set(
      choices.map((item) =>
        item.action.startsWith("delegate.")
          ? item.action.slice(9)
          : item.action,
      ),
    ),
  ];
  const groups = [...new Set(bases.map(groupFor))];
  const hasDelegation = choices.some((item) =>
    item.action.startsWith("delegate."),
  );
  function checkbox(action: string) {
    const choice = choices.find((item) => item.action === action);
    if (!choice) return <span aria-label="Not offered">—</span>;
    return (
      <label className="role-action-choice">
        <input
          type="checkbox"
          aria-label={authorizationActionLabel(action)}
          aria-description={
            !choice.canDelegate ? "Outside your delegation" : undefined
          }
          disabled={!choice.canDelegate}
          checked={selected.includes(action)}
          onChange={(event) =>
            onChange(
              event.target.checked
                ? [...selected, action]
                : selected.filter((value) => value !== action),
            )
          }
        />
      </label>
    );
  }
  return (
    <div className="role-action-picker">
      {hasDelegation && (
        <p className="role-action-explanation">
          Perform allows the role to do the work. Delegate allows it to grant
          that permission to others.
        </p>
      )}
      {choices.some((item) => !item.canDelegate) && (
        <p className="role-action-explanation">
          Disabled choices are outside your delegation.
        </p>
      )}
      <div className="role-action-groups">
        {groups.map((group) => (
          <section key={group}>
            <h4>{group}</h4>
            <table aria-label={`${group} permissions`}>
              <thead>
                <tr>
                  <th scope="col">Work</th>
                  <th scope="col">Perform</th>
                  {hasDelegation && <th scope="col">Delegate</th>}
                </tr>
              </thead>
              <tbody>
                {bases
                  .filter((action) => groupFor(action) === group)
                  .map((action) => (
                    <tr key={action}>
                      <th scope="row">{authorizationActionLabel(action)}</th>
                      <td>{checkbox(action)}</td>
                      {hasDelegation && (
                        <td>{checkbox(`delegate.${action}`)}</td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </div>
  );
}
