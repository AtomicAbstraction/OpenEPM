import { describe, expect, it } from "vitest";
import cases from "./hierarchy-identity.cases.json";
import { validHierarchyIdentifier } from "./hierarchy-identity";
import {
  canonicalCubeSelector,
  canonicalMemberListExpression,
} from "./member-selection/selection-types";

describe("persisted named hierarchy identities", () => {
  it("preserves the same identities as the fixed core through picker and view selectors", () => {
    for (const hierarchyId of [...cases.valid, "😀".repeat(200)]) {
      expect(validHierarchyIdentifier(hierarchyId)).toBe(true);
      const node = {
        kind: "children",
        hierarchyId,
        memberId: "Root",
        includeSelf: false,
      };
      expect(canonicalMemberListExpression(node)).toEqual(node);
      const navigation = {
        kind: "navigation",
        operation: "top",
        scope: "hierarchy",
        hierarchyId,
        anchor: null,
        includeSelf: false,
        allParents: false,
      };
      expect(canonicalMemberListExpression(navigation)).toEqual(navigation);
      const selector = {
        kind: "hierarchy",
        operator: "children",
        hierarchyId,
        memberId: "Root",
        includeSelf: false,
      };
      expect(canonicalCubeSelector(selector)).toEqual(selector);
    }
  });

  it("refuses invalid identity without trimming or choosing another hierarchy", () => {
    for (const hierarchyId of [...cases.invalid, "😀".repeat(201)]) {
      expect(validHierarchyIdentifier(hierarchyId)).toBe(false);
      expect(() =>
        canonicalMemberListExpression({
          kind: "children",
          hierarchyId,
          memberId: "Root",
          includeSelf: false,
        }),
      ).toThrow();
      expect(() =>
        canonicalCubeSelector({
          kind: "hierarchy",
          operator: "children",
          hierarchyId,
          memberId: "Root",
          includeSelf: false,
        }),
      ).toThrow();
    }
  });
});
