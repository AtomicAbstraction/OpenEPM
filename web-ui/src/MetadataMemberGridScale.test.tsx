import { render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, expect, it, vi } from "vitest";
import { MetadataMemberGrid } from "./MetadataMemberGrid";
import { findLoadedGridCell, memberValueReadResponse } from "./test-setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const application = {
  workspaceId: "scale-workspace",
  applicationId: "scale-application",
  name: "Scale cube",
  status: "Active",
};

const catalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {
    "metadata.attribute-definition.list": {},
    "metadata.attribute-value.set": {},
    "metadata.member.list": {},
  },
  revisions: { metadata: 88, data: 1, policy: 1, security: 1, commit: 1 },
};

function definitions(prefix: string) {
  return Array.from({ length: 200 }, (_, index) => ({
    attribute_id: `${prefix}${String(index + 1).padStart(3, "0")}`,
    display_name: `${prefix} attribute ${index + 1}`,
    value_type: "Text",
    validation_constraints: {},
    status: "Active",
    state_token: "a".repeat(64),
  }));
}

it.each(["members", "relationships"] as const)(
  "bounds a 10,000-row and 200-attribute %s catalogue without accessibility violations",
  async (mode) => {
    const memberDefinitions = definitions("Member");
    const relationshipDefinitions = definitions("Placement");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          program: { function: string; arguments: Record<string, any> };
        };
        if (body.program.function === "metadata.member.list") {
          const ids = new Set(body.program.arguments.memberIds);
          const records = members
            .filter((member) => ids.has(member.member_id))
            .map((member) => ({
              ...member,
              custom_values: Object.fromEntries(
                memberDefinitions
                  .slice(0, 20)
                  .map((definition) => [
                    definition.attribute_id,
                    `M-${Number(member.member_id.slice(1))}`,
                  ]),
              ),
            }));
          return memberValueReadResponse(body, records, 88);
        }
        const rows =
          body.program.arguments.scope === "Relationship"
            ? relationshipDefinitions
            : memberDefinitions;
        return new Response(
          JSON.stringify({
            result: {
              rows,
              hasMore: false,
              nextAfterAttributeId: null,
              metadataRevision: 88,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    const members = Array.from({ length: 10_000 }, (_, index) => ({
      member_id: `M${String(index).padStart(5, "0")}`,
      name: `Member ${index}`,
      status: "Active",
    }));
    const relationships = Array.from({ length: 10_000 }, (_, index) => ({
      relationship_id: `R${String(index).padStart(5, "0")}`,
      dimension_id: "Account",
      name: `Placement ${index}`,
      parent_member_id: `P${Math.floor(index / 10)}`,
      child_member_id: members[index].member_id,
      status: "Active" as const,
      custom_values: Object.fromEntries(
        relationshipDefinitions
          .slice(0, 20)
          .map((definition) => [definition.attribute_id, `R-${index}`]),
      ),
    }));

    let rendered: ReturnType<typeof render> | null = null;
    const decisionMilliseconds: number[] = [];
    for (let run = 0; run < 10; run += 1) {
      const started = performance.now();
      rendered = render(
        <MetadataMemberGrid
          mode={mode}
          placementContext={{ label: "Main", state: "ready" }}
          app={application}
          catalog={catalog}
          dimensionId="Account"
          members={members}
          relationships={relationships}
          metadataRevision={88}
          selectedMemberId="M00000"
          onSelectedMember={() => undefined}
          onChanged={async () => undefined}
        />,
      );
      expect(
        await rendered.findAllByText(
          `${mode === "members" ? "Member" : "Placement"} attribute 20`,
        ),
      ).toHaveLength(2);
      const first = await findLoadedGridCell(
        `${mode === "members" ? "Member" : "Placement"} attribute 1 for ${mode === "members" ? "Member" : "Placement"} 0`,
      );
      expect(first).toHaveTextContent(mode === "members" ? "M-0" : "R-0");
      decisionMilliseconds.push(performance.now() - started);
      if (run < 9) rendered.unmount();
    }
    if (!rendered) throw new Error("Scale grid was not rendered.");
    const sorted = decisionMilliseconds.toSorted((left, right) => left - right);
    const percentile = (fraction: number) =>
      sorted[Math.ceil(sorted.length * fraction) - 1];
    const metrics = {
      samples: sorted.length,
      p50: Number(percentile(0.5).toFixed(3)),
      p95: Number(percentile(0.95).toFixed(3)),
      p99: Number(percentile(0.99).toFixed(3)),
    };
    console.info(`metadataGridScale=${JSON.stringify(metrics)}`);

    const table = screen.getByRole("table", {
      name:
        mode === "members"
          ? "Member attribute grid"
          : "Relationship placement attribute grid",
    });
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(within(table).getAllByRole("row")).toHaveLength(51);
    expect(within(table).getAllByRole("columnheader")).toHaveLength(
      mode === "members" ? 23 : 25,
    );
    expect(screen.getAllByRole("checkbox")).toHaveLength(
      mode === "members" ? 201 : 200,
    );
    expect(
      screen
        .getAllByRole("checkbox")
        .filter((item) => (item as HTMLInputElement).checked),
    ).toHaveLength(20);
    expect(screen.queryByText("Member 50")).toBeNull();
    expect(screen.queryByText("Placement 50")).toBeNull();
    expect(metrics.p99).toBeLessThan(5_000);

    const accessibility = await axe.run(rendered.container, {
      resultTypes: ["violations"],
      rules: { "color-contrast": { enabled: false } },
    });
    expect(
      accessibility.violations.map((violation) => ({
        id: violation.id,
        nodes: violation.nodes.map((node) => node.target.join(" ")),
      })),
    ).toEqual([]);
  },
  20_000,
);
