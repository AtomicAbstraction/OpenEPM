import {
  metadataSectionLabels,
  type MetadataSection,
} from "./metadata-navigation";
import {
  workspaceSections,
  securitySectionReads,
  type WorkspaceArea,
} from "./workspace-navigation";
import type { ApplicationCatalog } from "./types";

export function canReadApplicationDecisions(
  functions: Record<string, unknown>,
) {
  return (
    Object.hasOwn(functions, "application.decision.list") &&
    Object.hasOwn(functions, "application.decision.read")
  );
}

export type NavigationFocus = {
  section?: string;
  workspaceId?: string;
  applicationId?: string;
  metadataSection?: MetadataSection;
  dimensionId?: string;
  hierarchyId?: string;
};
export type ApplicationSearchTarget = {
  id: Page;
  label: string;
  focus: NavigationFocus;
};

// Presentation names and grouping only. Existing route IDs and capability
// predicates remain authoritative; links never confer access.
export type Page =
  | "home"
  | "applications"
  | "server"
  | "overview"
  | "grid"
  | "work"
  | "data"
  | "metadata"
  | "lists"
  | "rules"
  | "flows"
  | "tasks"
  | "monitor"
  | "security"
  | "administration";

export const primary: { id: Page; label: string; keywords?: string[] }[] = [
  { id: "home", label: "Home" },
  { id: "applications", label: "Applications" },
  { id: "server", label: "Server Administration" },
];

export const applicationPages: {
  id: Page;
  label: string;
  keywords?: string[];
}[] = [
  { id: "overview", label: "Overview" },
  {
    id: "grid",
    label: "Data views",
    keywords: ["grid", "numbers", "saved views"],
  },
  { id: "work", label: "My Work", keywords: ["tasks", "assignments"] },
  { id: "data", label: "Transfers", keywords: ["data", "import", "export"] },
  {
    id: "metadata",
    label: "Model",
    keywords: [
      "metadata",
      "dimensions",
      "members",
      "relationships",
      "attributes",
      "tree",
    ],
  },
  { id: "lists", label: "Member lists", keywords: ["selections"] },
  {
    id: "rules",
    label: "Calculations",
    keywords: ["rules", "python", "schedules", "authorities"],
  },
  { id: "flows", label: "Workflows", keywords: ["flows", "process"] },
  {
    id: "monitor",
    label: "Activity",
    keywords: ["monitor", "jobs", "operations", "queue"],
  },
  {
    id: "security",
    label: "Access & policies",
    keywords: ["security", "users", "roles", "audit"],
  },
  {
    id: "administration",
    label: "Application state",
    keywords: ["administration", "lifecycle"],
  },
];

export const applicationDestinations = [
  { id: "overview", label: "Overview", pages: ["overview"] },
  { id: "grid", label: "Data views", pages: ["grid"] },
  { id: "work", label: "Work", pages: ["work", "flows"] },
  { id: "data", label: "Transfers", pages: ["data"] },
  { id: "metadata", label: "Model", pages: ["metadata", "lists"] },
  { id: "rules", label: "Calculations", pages: ["rules"] },
  { id: "monitor", label: "Activity", pages: ["monitor"] },
  {
    id: "administration",
    label: "Administration",
    pages: ["security", "administration"],
  },
] satisfies { id: Page; label: string; pages: Page[] }[];

export const applicationNavigationGroups: {
  label: string;
  ids: Page[];
}[] = [
  {
    label: "Application work",
    ids: ["overview", "grid", "work", "data", "monitor"],
  },
  { label: "Model & setup", ids: ["metadata", "rules", "administration"] },
];

export function destinationFor(page: Page, section?: string): Page {
  if (page === "tasks") return "work";
  if (page === "data" && section === "detail") return "grid";
  if (page === "data" && section === "activity") return "monitor";
  return (
    applicationDestinations.find((item) =>
      (item.pages as Page[]).includes(page),
    )?.id ?? page
  );
}

export function pageTitle(page: Page) {
  if (page === "tasks") return "My Work";
  return [...primary, ...applicationPages].find((item) => item.id === page)!
    .label;
}

// Search points to the same scoped routes as the local navigation. Catalogue
// functions filter discoverability; the destination still rechecks all access.
export function nestedApplicationTargets(
  catalog: ApplicationCatalog | null,
  visiblePages: Page[],
  modelContext: Pick<NavigationFocus, "dimensionId" | "hierarchyId"> = {},
): ApplicationSearchTarget[] {
  if (!catalog) return [];
  const names = Object.keys(catalog.functions);
  const targets: ApplicationSearchTarget[] = [];
  for (const [area, sections] of Object.entries(workspaceSections) as [
    WorkspaceArea,
    (typeof workspaceSections)[WorkspaceArea],
  ][]) {
    if (!visiblePages.includes(area)) continue;
    for (const section of sections) {
      if (section.label === pageTitle(area)) continue;
      const securityRead =
        area === "security"
          ? securitySectionReads[
              section.id as keyof typeof securitySectionReads
            ]
          : undefined;
      const discoverable = securityRead
        ? Object.hasOwn(catalog.functions, securityRead)
        : section.prefixes.some((prefix) =>
            names.some((name) => name.startsWith(prefix)),
          );
      if (!discoverable) continue;
      const destination = destinationFor(area, section.id);
      const parent =
        applicationDestinations.find((item) => item.id === destination)
          ?.label || pageTitle(area);
      targets.push({
        id: area,
        label: `${parent} · ${section.label}`,
        focus: { section: section.id },
      });
    }
  }
  if (visiblePages.includes("metadata")) {
    const reads: Partial<Record<MetadataSection, string>> = {
      dimensions: "metadata.dimension.list",
      access: "metadata.classification.list",
      members: "metadata.member.list",
      relationships: "metadata.relationship.list",
      tree: "metadata.relationship.list",
      attributes: "metadata.attribute-definition.list",
      "security-tags": "metadata.security-tag.list",
      settings: "metadata.dimension.list",
    };
    for (const [section, read] of Object.entries(reads) as [
      MetadataSection,
      string,
    ][]) {
      if (Object.hasOwn(catalog.functions, read))
        targets.push({
          id: "metadata",
          label: `Model · ${metadataSectionLabels[section]}`,
          focus: { metadataSection: section, ...modelContext },
        });
    }
  }
  if (canReadApplicationDecisions(catalog.functions))
    targets.push({
      id: "work",
      label: "Work · Application decisions",
      focus: { section: "decisions" },
    });
  return targets;
}
