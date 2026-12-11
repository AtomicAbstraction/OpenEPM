// Display names only. The fixed core owns action meanings and enforcement.
const actionNames: Record<string, string> = {
  "application.enter": "Open the application",
  "access.review": "Review access",
  "access.manage": "Manage access assignments",
  "roles.manage": "Manage role definitions",
  "facts.read": "Read planning data",
  "facts.write": "Write planning data",
  "facts.export": "Export data",
  "facts.import": "Import data",
  "metadata.browse": "Browse the model",
  "metadata.structure.create": "Create dimensions and members",
  "metadata.structure.edit": "Edit model structure",
  "metadata.classify": "Manage security tags",
  "rules.inspect": "Inspect calculation logic",
  "rules.design": "Design calculation logic",
  "rules.test": "Test calculation logic",
  "rules.publish": "Publish calculation logic",
  "rules.run": "Run calculations",
  "python.environment.manage": "Manage Python environments",
  "planning.policy.draft": "Draft planning policies",
  "planning.policy.activate": "Activate and deactivate planning policies",
  "views.read": "Read saved view definitions",
  "views.save": "Save view definitions",
  "views.delete": "Delete view definitions",
  "views.run": "Open data in saved views",
};

export function authorizationActionLabel(action: string): string {
  if (action.startsWith("delegate."))
    return actionNames[action.slice(9)]
      ? `Delegate permission: ${actionNames[action.slice(9)]}`
      : action;
  return actionNames[action] || action;
}
