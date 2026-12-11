import { expect, it } from "vitest";
import {
  metadataCreateBody,
  validMetadataText,
  validMetadataDescription,
} from "./metadata-create";

const app = {
  workspaceId: "ws",
  applicationId: "app",
  name: "Plan",
  status: "Active",
};

it("validates bounded trimmed metadata identities", () => {
  expect(validMetadataText("Department")).toBe(true);
  expect(validMetadataText(" Department")).toBe(false);
  expect(validMetadataText("A\u0000B")).toBe(false);
  expect(validMetadataText("x".repeat(201))).toBe(false);
});

it("preserves the governed metadata-create envelope", () => {
  expect(
    metadataCreateBody(
      app,
      "member",
      {
        dimensionId: "Account",
        memberId: "GrossProfit",
        name: "Gross Profit",
        expectedMetadataRevision: 46,
      },
      "metadata-1",
    ),
  ).toEqual({
    workspaceId: "ws",
    applicationId: "app",
    confirmed: true,
    idempotencyKey: "metadata-1",
    program: {
      languageVersion: 2,
      function: "metadata.member.create",
      arguments: {
        dimensionId: "Account",
        memberId: "GrossProfit",
        name: "Gross Profit",
        expectedMetadataRevision: 46,
      },
    },
  });
});

it("accepts the fixed code-point bounds without relaxing identity or raw description rules", () => {
  expect(validMetadataText("𠀀".repeat(200))).toBe(true);
  expect(validMetadataText("𠀀".repeat(201))).toBe(false);
  expect(validMetadataText(" Cafe\u0301 ")).toBe(false);
  expect(validMetadataText("A\u0000B")).toBe(false);
  expect(validMetadataText("A\ud800B")).toBe(false);
  expect(validMetadataDescription("𠀀".repeat(500), 500)).toBe(true);
  expect(validMetadataDescription(" " + "x".repeat(499) + " ", 500)).toBe(
    false,
  );
  expect(validMetadataDescription("𠀀".repeat(10000), 10000)).toBe(true);
  expect(validMetadataDescription("𠀀".repeat(10001), 10000)).toBe(false);
  expect(validMetadataDescription("A\u0000B", 500)).toBe(false);
  expect(validMetadataDescription("A\ud800B", 500)).toBe(false);
  expect(validMetadataDescription("Cafe\u0301\r\nmeaning", 500)).toBe(true);
});
