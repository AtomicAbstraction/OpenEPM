import type { MetadataRelationship } from "./metadata-relationships-data";
import type {
  HierarchyPatchChange,
  HierarchyPatchPreview,
} from "./hierarchy-placement-recovery";

type Member = { member_id: string; name: string };

export function PlacementMemberIdentity({
  memberId,
  name,
}: {
  memberId: string;
  name?: string;
}) {
  return (
    <span className="placement-member-identity">
      <strong>{name || memberId}</strong>
      {name && name !== memberId && <small>{memberId}</small>}
    </span>
  );
}

// This is a presentation of the accepted draft, not a second hierarchy planner.
// Validation, closure impact and the apply token remain owned by the core.
export function MetadataPlacementPreview({
  members,
  relationships,
  changes,
  preview,
}: {
  members: Member[];
  relationships: MetadataRelationship[];
  changes: HierarchyPatchChange[];
  preview: HierarchyPatchPreview;
}) {
  const addition = changes.find((change) => change.action === "Create");
  if (!addition) return null;
  const childId = addition.childMemberId;
  const names = new Map(
    members.map((member) => [member.member_id, member.name]),
  );
  const removedIds = new Set(
    changes
      .filter((change) => change.action === "Deactivate")
      .map((change) => change.relationshipId),
  );
  const current = relationships.filter(
    (row) => row.child_member_id === childId && row.status === "Active",
  );
  const removed = current.filter((row) => removedIds.has(row.relationship_id));
  const kept = current.filter((row) => !removedIds.has(row.relationship_id));
  const rows = [
    ...removed.map((row) => ({
      key: row.relationship_id,
      parentId: row.parent_member_id,
      before: "Placed",
      after: "Removed",
    })),
    {
      key: addition.relationshipId,
      parentId: addition.parentMemberId,
      before: "Not placed",
      after: "Added",
    },
    ...kept.map((row) => ({
      key: row.relationship_id,
      parentId: row.parent_member_id,
      before: "Placed",
      after: "Kept",
    })),
  ];
  return (
    <div className="metadata-changeset-review">
      <h4>Change preview</h4>
      <p role="status" className="metadata-placement-impact">
        1 placement added · {removed.length} removed · {kept.length} kept
      </p>
      <div
        className="metadata-placement-comparison-scroll"
        data-bounded={rows.length > 4 ? "true" : undefined}
        role="region"
        aria-label="Parent placement comparison"
        tabIndex={0}
      >
        <table className="metadata-placement-comparison">
          <caption>
            Parent placements for{" "}
            <PlacementMemberIdentity
              memberId={childId}
              name={names.get(childId)}
            />
          </caption>
          <thead>
            <tr>
              <th scope="col">Parent</th>
              <th scope="col">Before</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} data-change={row.after.toLowerCase()}>
                <th scope="row">
                  <PlacementMemberIdentity
                    memberId={row.parentId}
                    name={names.get(row.parentId)}
                  />
                </th>
                <td data-column="Before">{row.before}</td>
                <td data-column="After">{row.after}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {current.length === 0 && (
        <p className="metadata-placement-impact">
          Currently a hierarchy root with no parent placement.
        </p>
      )}
      <p className="metadata-placement-impact">
        Hierarchy after change: {preview.edgeCount} active{" "}
        {preview.edgeCount === 1 ? "placement" : "placements"} ·{" "}
        {preview.affectedPathCount} affected hierarchy{" "}
        {preview.affectedPathCount === 1 ? "path" : "paths"}
      </p>
    </div>
  );
}
