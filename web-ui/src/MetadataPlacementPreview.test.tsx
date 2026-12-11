import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { MetadataPlacementPreview } from "./MetadataPlacementPreview";
import type { MetadataRelationship } from "./metadata-relationships-data";
const members = [
  { member_id: "Sales", name: "Sales" },
  { member_id: "A", name: "Operating total" },
  { member_id: "B", name: "Operating total" },
  { member_id: "C", name: "Operating total" },
];
const edge = (
  id: string,
  parent: string,
  child = "Sales",
  status: "Active" | "Inactive" = "Active",
): MetadataRelationship => ({
  relationship_id: id,
  parent_member_id: parent,
  child_member_id: child,
  status,
  dimension_id: "Account",
});
const preview = {
  previewToken: "accepted",
  hierarchyId: "H",
  graphDigest: "a".repeat(64),
  closureDigest: "b".repeat(64),
  memberCount: 6,
  edgeCount: 9,
  closureCount: 12,
  affectedPathCount: 2,
  affectedRelationshipIds: ["old", "new"],
};
it("distinguishes equal parent names and keeps other active placements when moving one exact relationship", () => {
  render(
    <MetadataPlacementPreview
      members={members}
      relationships={[
        edge("old", "A"),
        edge("shared", "B"),
        edge("inactive", "C", "Sales", "Inactive"),
        edge("other-child", "C", "Other"),
      ]}
      changes={[
        { action: "Deactivate", relationshipId: "old" },
        {
          action: "Create",
          relationshipId: "new",
          parentMemberId: "C",
          childMemberId: "Sales",
        },
      ]}
      preview={preview}
    />,
  );
  const table = screen.getByRole("table", {
    name: "Parent placements for Sales",
  });
  expect(
    within(table)
      .getAllByRole("row")
      .map((row) => row.textContent),
  ).toEqual([
    "ParentBeforeAfter",
    "Operating totalAPlacedRemoved",
    "Operating totalCNot placedAdded",
    "Operating totalBPlacedKept",
  ]);
  expect(screen.getByRole("status")).toHaveTextContent(
    "1 placement added · 1 removed · 1 kept",
  );
  expect(
    screen.getByText(
      "Hierarchy after change: 9 active placements · 2 affected hierarchy paths",
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/hierarchy root/)).toBeNull();
});
it("identifies an unplaced root and shows an unavailable label as its exact ID", () => {
  render(
    <MetadataPlacementPreview
      members={members}
      relationships={[]}
      changes={[
        {
          action: "Create",
          relationshipId: "new",
          parentMemberId: "Missing-label",
          childMemberId: "Sales",
        },
      ]}
      preview={{ ...preview, edgeCount: 1, affectedPathCount: 1 }}
    />,
  );
  expect(
    screen.getByRole("row", { name: "Missing-label Not placed Added" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Currently a hierarchy root with no parent placement."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Hierarchy after change: 1 active placement · 1 affected hierarchy path",
    ),
  ).toBeInTheDocument();
});
