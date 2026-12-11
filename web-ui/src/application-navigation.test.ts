import { expect, it } from "vitest";
import {
  canReadApplicationDecisions,
  destinationFor,
  nestedApplicationTargets,
} from "./application-navigation";
import type { ApplicationCatalog } from "./types";
const catalog = (functions: string[]): ApplicationCatalog => ({
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  functions: Object.fromEntries(functions.map((name) => [name, {}])),
  enabledCapabilities: [],
  revisions: { metadata: 1, data: 1, security: 1, policy: 1, commit: 1 },
});
it("finds the exact model section while retaining its dimension and hierarchy", () => {
  const targets = nestedApplicationTargets(
    catalog(["metadata.attribute-definition.list", "metadata.dimension.list"]),
    ["metadata"],
    { dimensionId: "Entity", hierarchyId: "Legal" },
  );
  expect(targets.find((item) => item.label === "Model · Attributes")).toEqual({
    id: "metadata",
    label: "Model · Attributes",
    focus: {
      metadataSection: "attributes",
      dimensionId: "Entity",
      hierarchyId: "Legal",
    },
  });
  expect(targets.some((item) => item.label.includes("Security tags"))).toBe(
    false,
  );
});
it("does not disclose hidden workspaces or administration sections without their read", () => {
  const c = catalog([
    "security.application.audit.list",
    "security.application.authorization.save",
    "metadata.attribute-definition.list",
  ]);
  const targets = nestedApplicationTargets(c, ["security"]);
  expect(
    targets.some((item) => item.label === "Administration · Security audit"),
  ).toBe(true);
  expect(
    targets.some(
      (item) =>
        item.label.includes("Role assignments") ||
        item.label.includes("Attributes"),
    ),
  ).toBe(false);
  expect(nestedApplicationTargets(null, ["security"])).toEqual([]);
});
it("retains legacy routes while grouping detail and decisions under their work destination", () => {
  expect(destinationFor("tasks")).toBe("work");
  expect(destinationFor("data", "detail")).toBe("grid");
  expect(destinationFor("data", "activity")).toBe("monitor");
  expect(
    nestedApplicationTargets(
      catalog(["application.decision.list", "application.decision.read"]),
      ["work"],
    ),
  ).toContainEqual({
    id: "work",
    label: "Work · Application decisions",
    focus: { section: "decisions" },
  });
});

it("keeps decisions searchable when assigned work is unavailable", () => {
  expect(
    nestedApplicationTargets(
      catalog(["application.decision.list", "application.decision.read"]),
      ["overview"],
    ),
  ).toContainEqual({
    id: "work",
    label: "Work · Application decisions",
    focus: { section: "decisions" },
  });
  expect(nestedApplicationTargets(catalog([]), ["overview"])).toEqual([]);
});

it("does not offer the decisions workspace with an incomplete reader capability", () => {
  for (const name of [
    "application.decision.list",
    "application.decision.read",
  ]) {
    expect(canReadApplicationDecisions({ [name]: {} })).toBe(false);
    expect(nestedApplicationTargets(catalog([name]), ["work"])).toEqual([]);
  }
});
