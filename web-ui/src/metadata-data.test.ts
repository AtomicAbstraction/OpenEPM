import { expect, it } from "vitest";
import {
  collectCapabilityDimensions,
  collectCapabilityMembers,
  COMPLETE_METADATA_PAGE_SIZE,
} from "./metadata-data";
import { collectMetadataRelationships } from "./metadata-relationships-data";

it.each([100, COMPLETE_METADATA_PAGE_SIZE])(
  "collects the exact ordered member catalogue with %i-row requests and opaque continuation",
  async (limit) => {
    const rows = Array.from({ length: 503 }, (_, i) => ({
      member_id: `M${String(i).padStart(3, "0")}`,
      name: `Member ${i}`,
      status: "Active",
    }));
    const requests: unknown[] = [];
    const result = await collectCapabilityMembers(
      "Account",
      async (args) => {
        const start =
          "afterMemberId" in args
            ? rows.findIndex((row) => row.member_id === args.afterMemberId) + 1
            : 0;
        requests.push(args);
        expect(args.dimension).toBe("Account");
        expect(args.limit).toBe(limit);
        expect(args.expectedMetadataRevision).toBe(7);
        if ("afterMemberId" in args)
          expect(args.expectedPageToken).toBe(`opaque-${start}`);
        const page = rows.slice(start, start + args.limit);
        const next = start + page.length;
        return {
          rows: page,
          metadataRevision: 7,
          readContext: "a".repeat(64),
          nextAfterMemberId: next < rows.length ? page.at(-1)!.member_id : null,
          nextPageToken: next < rows.length ? `opaque-${next}` : null,
        };
      },
      7,
      limit,
    );
    expect(result.rows).toEqual(rows);
    expect(requests).toHaveLength(Math.ceil(rows.length / limit));
  },
);

it.each([100, COMPLETE_METADATA_PAGE_SIZE])(
  "keeps the %i-row relationship request inside the server-owned cursor",
  async (limit) => {
    const rows = Array.from({ length: 503 }, (_, i) => ({
      relationship_id: `R${i}`,
      hierarchy_id: "Operating",
      dimension_id: "Account",
      parent_member_id: "Total",
      child_member_id: `M${i}`,
      status: "Active" as const,
    }));
    const requests: unknown[] = [];
    let start = 0;
    const result = await collectMetadataRelationships(
      "Account",
      7,
      async (args) => {
        expect(args).toEqual(
          start
            ? { cursor: `opaque-${start}` }
            : { dimension: "Account", hierarchyId: "Operating", limit },
        );
        requests.push(args);
        const page = rows.slice(start, start + limit);
        start += page.length;
        return {
          rows: page,
          metadataRevision: 7,
          hierarchyId: "Operating",
          nextCursor: start < rows.length ? `opaque-${start}` : null,
        };
      },
      "Operating",
      limit,
    );
    expect(result.rows).toEqual(rows);
    expect(requests).toHaveLength(Math.ceil(rows.length / limit));
  },
);

it.each(["authority", "revision", "duplicate", "cancelled"])(
  "refuses incomplete 500-row member collections after %s changes",
  async (failure) => {
    let page = 0;
    const read = async () => {
      const second = page++ > 0;
      if (second && failure === "cancelled")
        throw new DOMException("Cancelled", "AbortError");
      return {
        rows: [
          {
            member_id: second && failure !== "duplicate" ? "M2" : "M1",
            name: "Member",
            status: "Active",
          },
        ],
        metadataRevision: second && failure === "revision" ? 8 : 7,
        readContext: (second && failure === "authority" ? "b" : "a").repeat(64),
        nextAfterMemberId: second ? null : "M1",
        nextPageToken: second ? null : "opaque",
      };
    };
    await expect(
      collectCapabilityMembers("Account", read, 7, COMPLETE_METADATA_PAGE_SIZE),
    ).rejects.toThrow();
    expect(page).toBe(2);
  },
);

it.each(["dimensions", "members"])(
  "refuses to combine %s pages across changed read authority",
  async (kind) => {
    let page = 0;
    const read = async () => ({
      rows: [
        {
          dimension_id: `D${page}`,
          member_id: `M${page}`,
          name: "Name",
          status: "Active",
          model_role: "Custom",
        },
      ],
      metadataRevision: 7,
      readContext: String(page + 1).repeat(64),
      nextAfterDimensionId: page === 0 ? "D0" : null,
      nextAfterMemberId: page++ === 0 ? "M0" : null,
    });
    await expect(
      kind === "dimensions"
        ? collectCapabilityDimensions(read)
        : collectCapabilityMembers("D", read, 7),
    ).rejects.toThrow("changed while reading");
  },
);

it("refuses malformed read context instead of treating it as matching authority", async () => {
  await expect(
    collectCapabilityDimensions(async () => ({
      rows: [],
      metadataRevision: 7,
      nextAfterDimensionId: null,
      readContext: "invalid",
    })),
  ).rejects.toThrow("Invalid metadata read context");
});
