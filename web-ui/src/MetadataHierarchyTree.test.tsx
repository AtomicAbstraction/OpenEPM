import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ViewMemoryProvider } from "./view-memory";
import { MetadataHierarchyTree } from "./MetadataHierarchyTree";
import type { MetadataRelationship } from "./metadata-relationships-data";

afterEach(() => vi.restoreAllMocks());
const members = [
  { member_id: "Root", name: "Plan root" },
  { member_id: "A", name: "Alpha" },
  { member_id: "B", name: "Beta" },
  {
    member_id: "Shared",
    name: "Shared services",
    short_description: "Regional allocations",
  },
  { member_id: "Leaf", name: "Recurring services" },
];
const edge = (
  id: string,
  parent: string,
  child: string,
): MetadataRelationship => ({
  relationship_id: id,
  dimension_id: "Account",
  parent_member_id: parent,
  child_member_id: child,
  status: "Active",
});
const edges = [
  edge("root-a", "Root", "A"),
  edge("root-b", "Root", "B"),
  edge("a-shared", "A", "Shared"),
  edge("b-shared", "B", "Shared"),
  edge("shared-leaf", "Shared", "Leaf"),
];
function Harness({
  rows = edges,
  nodes = members,
  accept = true,
  selected = vi.fn(),
  context = "one",
  visible = true,
}: {
  rows?: MetadataRelationship[];
  nodes?: typeof members;
  accept?: boolean;
  selected?: (memberId: string, relationshipId?: string) => void;
  context?: string;
  visible?: boolean;
}) {
  const [selection, setSelection] = useState({
    member: "Root",
    relationship: "",
  });
  return (
    <>
      <button>Before tree</button>
      {visible && (
        <MetadataHierarchyTree
          key={context}
          viewOwner={context}
          members={nodes}
          relationships={rows}
          selectedMemberId={selection.member}
          selectedRelationshipId={selection.relationship}
          onSelect={(id, relationship, done) => {
            selected(id, relationship?.relationship_id);
            if (accept) {
              setSelection({
                member: id,
                relationship: relationship?.relationship_id || "",
              });
              done();
            }
          }}
          onDragStart={() => {}}
          onDragEnd={() => {}}
          onDrop={() => {}}
        />
      )}
      <button>After tree</button>
    </>
  );
}
const tree = () => screen.getByRole("tree", { name: "Hierarchy" });
const item = (name: string) =>
  within(tree()).getByRole("treeitem", {
    name: new RegExp(`^Select ${name} `),
  });
function key(name: string) {
  fireEvent.keyDown(document.activeElement!, { key: name });
}
async function ready() {
  await waitFor(() => expect(item("Alpha")).toBeInTheDocument());
}
it("uses one Tab entry and standard traversal without changing the selection on focus", async () => {
  const selected = vi.fn();
  render(<Harness selected={selected} />);
  await ready();
  expect(tree().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  expect(
    [...tree().querySelectorAll("button")].every(
      (button) => button.tabIndex === -1,
    ),
  ).toBe(true);
  const root = item("Plan root");
  root.focus();
  key("ArrowRight");
  expect(item("Alpha")).toHaveFocus();
  key("ArrowRight");
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "true");
  expect(item("Alpha")).toHaveFocus();
  key("ArrowRight");
  expect(item("Shared services")).toHaveFocus();
  key("ArrowLeft");
  expect(item("Alpha")).toHaveFocus();
  key("ArrowLeft");
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "false");
  key("ArrowDown");
  expect(item("Beta")).toHaveFocus();
  key("ArrowUp");
  expect(item("Alpha")).toHaveFocus();
  key("Home");
  expect(root).toHaveFocus();
  key("End");
  expect(item("Beta")).toHaveFocus();
  key("Home");
  key("B");
  expect(item("Beta")).toHaveFocus();
  expect(selected).not.toHaveBeenCalled();
  expect(root).toHaveAttribute("aria-selected", "true");
  key("Enter");
  expect(selected).toHaveBeenLastCalledWith("B", "root-b");
  expect(item("Beta")).toHaveAttribute("aria-selected", "true");
  key("Home");
  key(" ");
  expect(selected).toHaveBeenLastCalledWith("Root", undefined);
  expect(tree().querySelectorAll('[tabindex="0"]')).toHaveLength(1);
});
it("finds both parent placements and reveals the chosen edge without opening unrelated branches", async () => {
  const selected = vi.fn();
  render(<Harness selected={selected} />);
  await ready();
  const search = screen.getByRole("searchbox", { name: "Find in hierarchy" });
  fireEvent.change(search, { target: { value: "Shared" } });
  expect(screen.getByText("2 results")).toBeInTheDocument();
  const row = screen
    .getAllByRole("row")
    .find((row) => within(row).queryByText("Beta"))!;
  const hit = within(row).getByRole("button", {
    name: "Shared services Shared",
  });
  fireEvent.click(hit);
  await waitFor(() =>
    expect(
      within(tree()).getByRole("treeitem", {
        name: /^Select Shared services Shared in hierarchy under Beta/,
      }),
    ).toHaveFocus(),
  );
  expect(selected).toHaveBeenLastCalledWith("Shared", "b-shared");
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "false");
  expect(item("Beta")).toHaveAttribute("aria-expanded", "true");
  expect(search).toHaveValue("Shared");
  fireEvent.click(screen.getByRole("button", { name: "Back to results" }));
  expect(hit).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(search).toHaveValue("");
  expect(item("Beta")).toHaveAttribute("aria-expanded", "true");
});
it("does not leave search or alter the selected occurrence when a draft transition is declined", async () => {
  const selected = vi.fn();
  render(<Harness accept={false} selected={selected} />);
  await ready();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
    { target: { value: "Shared" } },
  );
  const hit = screen.getAllByRole("button", {
    name: "Shared services Shared",
  })[1];
  fireEvent.click(hit);
  expect(selected).toHaveBeenCalledWith("Shared", "b-shared");
  expect(screen.getByText("2 results")).toBeVisible();
  expect(screen.queryByRole("tree")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(item("Plan root")).toHaveAttribute("aria-selected", "true");
  expect(item("Beta")).toHaveAttribute("aria-expanded", "false");
});
it("retains branch choices on reread and independently selects an implicitly shared occurrence", async () => {
  const selected = vi.fn();
  const view = render(<Harness selected={selected} />);
  await ready();
  fireEvent.click(
    item("Alpha").querySelector(
      ":scope > .hierarchy-tree-row > .hierarchy-disclosure",
    )!,
  );
  const firstShared = within(item("Alpha")).getByRole("treeitem", {
    name: /^Select Shared services/,
  });
  fireEvent.click(
    firstShared.querySelector(
      ":scope > .hierarchy-tree-row > .hierarchy-disclosure",
    )!,
  );
  fireEvent.click(
    item("Beta").querySelector(
      ":scope > .hierarchy-tree-row > .hierarchy-disclosure",
    )!,
  );
  const secondShared = within(item("Beta")).getByRole("treeitem", {
    name: /^Select Shared services/,
  });
  expect(secondShared).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(
    secondShared.querySelector(
      ":scope > .hierarchy-tree-row > .hierarchy-disclosure",
    )!,
  );
  const secondLeaf = within(secondShared).getByRole("treeitem", {
    name: /^Select Recurring services/,
  });
  secondLeaf.focus();
  key("Enter");
  expect(selected).toHaveBeenLastCalledWith("Leaf", "shared-leaf");
  expect(tree().querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
  expect(secondLeaf).toHaveAttribute("aria-selected", "true");
  fireEvent.click(
    item("Alpha").querySelector(
      ":scope > .hierarchy-tree-row > .hierarchy-disclosure",
    )!,
  );
  view.rerender(<Harness selected={selected} rows={[...edges]} />);
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "false");
  expect(item("Beta")).toHaveAttribute("aria-expanded", "true");
  expect(secondLeaf).toHaveAttribute("aria-selected", "true");
});
it("pages a broad result without expanding every matching branch and resets search for a new scope", async () => {
  const many = Array.from({ length: 85 }, (_, i) => ({
    member_id: `M${i}`,
    name: `Operating member ${i}`,
  }));
  const props = {
    members: many,
    relationships: [],
    selectedMemberId: "M0",
    selectedRelationshipId: "",
    onSelect: vi.fn(),
    onDragStart: vi.fn(),
    onDragEnd: vi.fn(),
    onDrop: vi.fn(),
  };
  const view = render(<MetadataHierarchyTree key="one" {...props} />);
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
    { target: { value: "Operating" } },
  );
  expect(screen.getByText("85 results · 1–40 shown")).toBeInTheDocument();
  expect(screen.getAllByRole("row")).toHaveLength(41);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("85 results · 41–80 shown")).toBeInTheDocument();
  view.rerender(<MetadataHierarchyTree key="two" {...props} />);
  expect(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
  ).toHaveValue("");
  expect(screen.getByRole("tree")).toBeVisible();
});

it("reveals the current path when a reread removes the selected occurrence's ancestor edge", async () => {
  const props = {
    members,
    relationships: edges,
    selectedMemberId: "Leaf",
    selectedRelationshipId: "shared-leaf",
    onSelect: vi.fn(),
    onDragStart: vi.fn(),
    onDragEnd: vi.fn(),
    onDrop: vi.fn(),
  };
  const view = render(<MetadataHierarchyTree {...props} />);
  await ready();
  expect(item("Beta")).toHaveAttribute("aria-expanded", "false");
  expect(
    within(item("Alpha")).getByRole("treeitem", {
      name: /^Select Recurring services/,
    }),
  ).toHaveAttribute("aria-selected", "true");
  view.rerender(
    <MetadataHierarchyTree
      {...props}
      relationships={edges.filter((row) => row.relationship_id !== "a-shared")}
    />,
  );
  await waitFor(() =>
    expect(item("Beta")).toHaveAttribute("aria-expanded", "true"),
  );
  expect(
    within(item("Beta")).getByRole("treeitem", {
      name: /^Select Recurring services/,
    }),
  ).toHaveAttribute("aria-selected", "true");
  expect(tree().querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
});

it("restores search, collapsed branches and the exact shared occurrence across a view change", async () => {
  const selected = vi.fn();
  const fixture = (
    visible = true,
    rows = edges,
    identity = "alice",
    context = "one",
  ) => (
    <ViewMemoryProvider identity={identity}>
      <Harness
        visible={visible}
        rows={rows}
        selected={selected}
        context={context}
      />
    </ViewMemoryProvider>
  );
  const page = render(fixture());
  await ready();
  item("Beta").focus();
  key("ArrowRight");
  key("ArrowDown");
  key("ArrowRight");
  key("ArrowDown");
  key("Enter");
  expect(selected).toHaveBeenLastCalledWith("Leaf", "shared-leaf");
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "false");
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
    { target: { value: "Regional" } },
  );
  page.rerender(fixture(false));
  page.rerender(fixture());
  expect(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
  ).toHaveValue("Regional");
  expect(screen.getByText("2 results")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  const leaf = within(item("Beta")).getByRole("treeitem", {
    name: /^Select Recurring services/,
  });
  expect(leaf).toHaveAttribute("aria-selected", "true");
  expect(leaf).toHaveAttribute("tabindex", "0");
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "false");
  expect(selected).toHaveBeenCalledTimes(1);
  // Reconstruct from current edges; a removed preferred path cannot restore an old occurrence.
  page.rerender(fixture(false));
  page.rerender(
    fixture(
      true,
      edges.filter((e) => e.relationship_id !== "b-shared"),
    ),
  );
  await waitFor(() =>
    expect(item("Alpha")).toHaveAttribute("aria-expanded", "true"),
  );
  expect(
    within(item("Alpha")).getByRole("treeitem", {
      name: /^Select Recurring services/,
    }),
  ).toHaveAttribute("aria-selected", "true");
  expect(
    within(item("Beta")).queryByRole("treeitem", {
      name: /^Select Shared services/,
    }),
  ).not.toBeInTheDocument();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
    { target: { value: "Alpha" } },
  );
  page.rerender(fixture(true, edges, "alice", "other-hierarchy"));
  expect(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
  ).toHaveValue("");
  page.rerender(fixture(true, edges, "bob", "one"));
  expect(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
  ).toHaveValue("");
});

it("keeps search and the exact occurrence when deep expansion exceeds remembered view capacity", async () => {
  const nodes = [...members];
  const relationships = edges.filter(
    (row) => row.relationship_id !== "shared-leaf",
  );
  let parent = "Shared";
  for (let level = 0; level < 35; level++) {
    const id = `Level${level}`;
    nodes.push({ member_id: id, name: `Level ${level}` });
    relationships.push(
      edge(`placement-${String(level).padStart(36, "0")}`, parent, id),
    );
    parent = id;
  }
  relationships.push(edge("shared-leaf", parent, "Leaf"));
  const selected = vi.fn();
  const fixture = (visible = true, rows = relationships) => (
    <ViewMemoryProvider identity="alice">
      <Harness
        visible={visible}
        nodes={nodes}
        rows={rows}
        selected={selected}
      />
    </ViewMemoryProvider>
  );
  const page = render(fixture());
  await ready();
  item("Beta").focus();
  key("ArrowRight");
  key("ArrowDown");
  for (let level = 0; level <= 35; level++) {
    key("ArrowRight");
    key("ArrowDown");
  }
  key("Enter");
  expect(selected).toHaveBeenLastCalledWith("Leaf", "shared-leaf");
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
    {
      target: { value: "Regional" },
    },
  );
  page.rerender(fixture(false));
  page.rerender(fixture());
  expect(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
  ).toHaveValue("Regional");
  expect(screen.getByText("2 results")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  const leaf = within(item("Beta")).getByRole("treeitem", {
    name: /^Select Recurring services/,
  });
  expect(leaf).toHaveAttribute("aria-selected", "true");
  expect(leaf).toHaveAttribute("tabindex", "0");
  expect(item("Alpha")).toHaveAttribute("aria-expanded", "false");
  expect(selected).toHaveBeenCalledTimes(1);
  // Recovered location hints cannot resurrect a removed parent occurrence.
  page.rerender(fixture(false));
  page.rerender(
    fixture(
      true,
      relationships.filter((row) => row.relationship_id !== "b-shared"),
    ),
  );
  await waitFor(() =>
    expect(item("Alpha")).toHaveAttribute("aria-expanded", "true"),
  );
  expect(
    within(item("Alpha")).getByRole("treeitem", {
      name: /^Select Recurring services/,
    }),
  ).toHaveAttribute("aria-selected", "true");
  expect(
    within(item("Beta")).queryByRole("treeitem", {
      name: /^Select Shared services/,
    }),
  ).not.toBeInTheDocument();
});

it("identifies a parentless end node as a root and locates it without a repeated identifier", async () => {
  const selected = vi.fn();
  render(
    <MetadataHierarchyTree
      viewOwner="standalone"
      members={[{ member_id: "Standalone", name: "Standalone" }]}
      relationships={[]}
      selectedMemberId=""
      selectedRelationshipId=""
      onSelect={(id, relationship, done) => {
        selected(id, relationship);
        done();
      }}
      onDragStart={vi.fn()}
      onDragEnd={vi.fn()}
      onDrop={vi.fn()}
    />,
  );
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find in hierarchy" }),
    { target: { value: "Standalone" } },
  );
  expect(screen.getByRole("cell", { name: "Hierarchy root" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Standalone" }));
  await waitFor(() =>
    expect(
      screen.getByRole("treeitem", { name: "Select Standalone in hierarchy" }),
    ).toHaveFocus(),
  );
  expect(selected).toHaveBeenCalledWith("Standalone", undefined);
});

it("reveals an externally selected placement inside the panel without taking focus or repeating after manual scroll", () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  outside.focus();
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("metadata-tree-scroll"))
        return {
          top: 0,
          bottom: 100,
          left: 0,
          right: 500,
          width: 500,
          height: 100,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      if (
        this.classList.contains("hierarchy-tree-row") &&
        this.parentElement?.getAttribute("aria-selected") === "true"
      ) {
        const top =
          400 - (this.closest(".metadata-tree-scroll")?.scrollTop || 0);
        return {
          top,
          bottom: top + 50,
          left: 0,
          right: 500,
          width: 500,
          height: 50,
          x: 0,
          y: top,
          toJSON: () => ({}),
        };
      }
      return original.call(this);
    },
  );
  const props = {
    viewOwner: "reveal-owner",
    members,
    relationships: edges,
    selectedMemberId: "Shared",
    selectedRelationshipId: "b-shared",
    onSelect: vi.fn(),
    onDragStart: vi.fn(),
    onDragEnd: vi.fn(),
    onDrop: vi.fn(),
  };
  const view = render(<MetadataHierarchyTree {...props} />);
  const panel = screen.getByRole("region", { name: "Hierarchy members" });
  expect(panel.scrollTop).toBe(350);
  expect(outside).toHaveFocus();
  panel.scrollTop = 0;
  view.rerender(<MetadataHierarchyTree {...props} members={[...members]} />);
  expect(panel.scrollTop).toBe(0);
  expect(outside).toHaveFocus();
  outside.remove();
});
