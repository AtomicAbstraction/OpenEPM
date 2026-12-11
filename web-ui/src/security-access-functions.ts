export type PrincipalKind = "user" | "group";

export const ACCESS_FUNCTIONS = {
  user: {
    list: "security.application.access.list",
    write: "security.application.access.set",
    ruleWrite: "security.rule.access.set",
    dimensionRead: "security.application.dimension-access.read",
    dimensionWrite: "security.application.dimension-access.set",
  },
  group: {
    list: "security.application.group-access.list",
    write: "security.application.group-access.set",
    ruleWrite: "security.rule.group-access.set",
    dimensionRead: "security.application.group-dimension-access.read",
    dimensionWrite: "security.application.group-dimension-access.set",
  },
} as const;

export function canOpenLegacyGrant(
  functions: Record<string, unknown>,
  kind: PrincipalKind,
) {
  const names = ACCESS_FUNCTIONS[kind];
  return Boolean(
    functions[names.list] &&
      ((functions[names.dimensionRead] &&
        functions["security.application.dimension-tags.read"]) ||
        functions[names.ruleWrite] ||
        (functions[names.write] &&
          (kind === "group" ||
            functions["security.application.subject.list"]))),
  );
}
