import { WorkspaceMenu } from "./WorkspaceMenu";
import { metadataSectionLabels } from "./metadata-navigation";
import type { MetadataSection } from "./metadata-navigation";

const setupViews: MetadataSection[] = [
  "attributes",
  "security-tags",
  "settings",
];

/** Tasks choose a destination; hierarchy representations remain explicit. */
export function MetadataTaskNavigation({
  dimensionName,
  scopeKey,
  section,
  onNavigate,
}: {
  dimensionName: string;
  scopeKey: string;
  section: MetadataSection;
  onNavigate: (section: MetadataSection) => void;
}) {
  const hierarchy = section === "tree" || section === "relationships";
  const setup = setupViews.includes(section);
  return (
    <nav
      className="metadata-task-navigation"
      aria-label={`${dimensionName} metadata views`}
    >
      <button
        type="button"
        aria-current={section === "members" ? "page" : undefined}
        onClick={() => {
          if (section !== "members") onNavigate("members");
        }}
      >
        Members
      </button>
      <div
        className="metadata-hierarchy-navigation"
        role="group"
        aria-label={`${dimensionName} hierarchy views`}
        data-current={hierarchy || undefined}
      >
        <span>Hierarchy</span>
        <div className="metadata-representation-navigation">
          {(["tree", "relationships"] as const).map((view) => (
            <button
              key={view}
              type="button"
              aria-current={section === view ? "page" : undefined}
              onClick={() => {
                if (section !== view) onNavigate(view);
              }}
            >
              {view === "tree" ? "Tree" : "Table"}
            </button>
          ))}
        </div>
      </div>
      <WorkspaceMenu
        area="metadata"
        label="Setup"
        selectedLabel=""
        selectionKey={JSON.stringify([scopeKey, section])}
        navigationLabel={`${dimensionName} setup views`}
        alwaysCollapsed
        current={setup}
      >
        {setupViews.map((view) => (
          <button
            key={view}
            type="button"
            aria-current={section === view ? "page" : undefined}
            onClick={() => {
              if (section !== view) onNavigate(view);
            }}
          >
            {metadataSectionLabels[view]}
          </button>
        ))}
      </WorkspaceMenu>
    </nav>
  );
}
