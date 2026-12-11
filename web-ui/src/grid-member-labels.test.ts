import { afterEach, expect, it, vi } from "vitest";
import {
  readGridMemberNames,
  supportsMemberIdFilter,
} from "./grid-member-labels";
import { selectorMemberReferences } from "./member-selection/selection-summary";
import type { CubeSelection } from "./member-selection/selection-types";

afterEach(() => vi.unstubAllGlobals());
const app = {
  workspaceId: "w",
  applicationId: "a",
  name: "Planning",
  status: "Active",
};
const revision = 7;
const selection: CubeSelection = {
  format: "openepm-cube-selection-v1",
  metadataRevision: 7,
  dimensions: [
    {
      dimensionId: "Entity",
      include: { kind: "member", memberId: "HQ" },
      exclude: null,
    },
    {
      dimensionId: "Period",
      include: { kind: "members", memberIds: ["Q1", "Q2", "Q3", "Q4"] },
      exclude: { kind: "member", memberId: "Adjustment" },
    },
  ],
};
const token = "a".repeat(64);
function transport(
  alter?: (body: any, result: any, count: number) => Response | undefined,
) {
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      const args = body.program.arguments;
      expect(body.program.function).toBe("metadata.member.list");
      const result = {
        dimensionId: args.dimension,
        metadataRevision: 7,
        readContext: token,
        hasMore: false,
        nextAfterMemberId: null,
        rows: args.memberIds.map((memberId: string) => ({
          member_id: memberId,
          name: `Name ${memberId}`,
          status: "Active",
        })),
      };
      return (
        alter?.(body, result, calls.length) ??
        new Response(JSON.stringify({ result }))
      );
    }),
  );
  return calls;
}

it("loads only visible references and returned coordinates in one revision and authority context", async () => {
  const calls = transport();
  const before = JSON.stringify(selection);
  const names = await readGridMemberNames(
    app,
    revision,
    selection,
    [{ members: { Entity: "HQ", Account: "Revenue" } }],
    new AbortController().signal,
  );
  expect(names).toEqual({
    Entity: { HQ: "Name HQ" },
    Period: {
      Q1: "Name Q1",
      Q2: "Name Q2",
      Q3: "Name Q3",
      Adjustment: "Name Adjustment",
    },
    Account: { Revenue: "Name Revenue" },
  });
  expect(JSON.stringify(selection)).toBe(before);
  expect(calls).toHaveLength(3);
  calls.forEach((body, index) => {
    expect(body.workspaceId).toBe("w");
    expect(body.applicationId).toBe("a");
    expect(body.program.arguments).toMatchObject({
      expectedMetadataRevision: 7,
      limit: 100,
    });
    expect(body.program.arguments.memberIds).not.toContain("Q4");
  });
});

it("bounds encoded requests even for maximum-length IDs", async () => {
  const calls = transport();
  const ids = Array.from(
    { length: 215 },
    (_, i) => "Member" + "x".repeat(190) + i,
  );
  const names = await readGridMemberNames(
    app,
    revision,
    {
      format: "openepm-cube-selection-v1",
      metadataRevision: 7,
      dimensions: [],
    },
    ids.map((id) => ({ members: { Axis: id } })),
    new AbortController().signal,
  );
  expect(Object.keys(names.Axis)).toEqual(ids);
  expect(calls.length).toBeGreaterThan(1);
  for (const body of calls) {
    const args = body.program.arguments;
    expect(args.memberIds.length).toBeLessThanOrEqual(100);
    expect(
      JSON.stringify(args).replace(/[^\x00-\x7f]/g, "\\u0000").length,
    ).toBeLessThan(22000);
  }
});

it.each(["authority", "revision", "unexpected", "denied"])(
  "rejects %s changes without returning partial labels",
  async (fault) => {
    transport((_body, result, count) => {
      if (count !== 2) return;
      if (fault === "authority") result.readContext = "b".repeat(64);
      if (fault === "revision") result.metadataRevision++;
      if (fault === "unexpected") result.rows[0].member_id = "other";
      if (fault === "denied")
        return new Response(
          JSON.stringify({ code: "METADATA_SELECTION_SCOPE_UNAVAILABLE" }),
          { status: 403 },
        );
      return new Response(JSON.stringify({ result }));
    });
    await expect(
      readGridMemberNames(
        app,
        revision,
        selection,
        [],
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  },
);

it("stops reading when navigation cancels the grid request", async () => {
  const controller = new AbortController();
  const calls = transport(() => {
    controller.abort();
    return undefined;
  });
  await expect(
    readGridMemberNames(app, revision, selection, [], controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toHaveLength(1);
});

it("collects expression anchors and exclusions without expanding dynamic selections", () => {
  expect(
    selectorMemberReferences({
      kind: "inline_expression",
      expressionFormat: "openepm-member-list-expression-v1",
      expression: {
        kind: "difference",
        source: {
          kind: "union",
          items: [
            { kind: "explicit", memberIds: ["A", "B"] },
            {
              kind: "descendants",
              hierarchyId: "Reporting",
              memberId: "Root",
              includeSelf: false,
            },
          ],
        },
        subtract: { kind: "explicit", memberIds: ["B"] },
      },
    }),
  ).toEqual(["A", "B", "Root"]);
});

it("keeps an unavailable label absent instead of inventing a name", async () => {
  transport((_body, result) => {
    result.rows = [];
    return new Response(JSON.stringify({ result }));
  });
  expect(
    await readGridMemberNames(
      app,
      revision,
      selection,
      [],
      new AbortController().signal,
    ),
  ).toEqual({ Entity: {}, Period: {} });
});
it("rejects a first read from a different catalogue authority", async () => {
  transport();
  await expect(
    readGridMemberNames(
      app,
      revision,
      selection,
      [],
      new AbortController().signal,
      "b".repeat(64),
    ),
  ).rejects.toThrow("access changed");
});
it("uses only the advertised bounded directory contract", () => {
  const base = { functions: { "metadata.member.list": {} } } as any;
  expect(supportsMemberIdFilter(base)).toBe(false);
  base.functions["metadata.member.list"] = {
    programSchema: {
      properties: {
        arguments: { properties: { memberIds: { type: "array" } } },
      },
    },
  };
  expect(supportsMemberIdFilter(base)).toBe(true);
});
