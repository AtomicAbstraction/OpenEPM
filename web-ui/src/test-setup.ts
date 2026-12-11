import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { resetOperationAdmissionsForTests } from "./api";
import { resetUnsavedWorkForTests } from "./unsaved-work";

const browserIdentityBindings = new Map<string, string>();

/** A discovered column may precede its value page; wait for the real table read. */
export async function findLoadedGridCell(label: string | RegExp) {
  const cell = await screen.findByLabelText(label);
  const table = cell.closest("table");
  if (!table) throw new Error("The attribute cell is not in a grid.");
  await waitFor(() => {
    if (table.getAttribute("aria-busy") === "true")
      throw new Error("The grid value page is still loading.");
  });
  return cell;
}

/** Explicit full-value read fixture; records represent complete server state. */
export function memberValueReadResponse(
  body: { program: { function: string; arguments: Record<string, any> } },
  members: readonly {
    member_id: string;
    name: string;
    status: string;
    custom_values?: Record<string, unknown>;
  }[],
  metadataRevision: number,
  dimensionId = "Account",
  readContext?: string,
) {
  const args = body.program.arguments;
  if (
    body.program.function !== "metadata.member.list" ||
    args.dimension !== dimensionId ||
    !Array.isArray(args.memberIds) ||
    !args.memberIds.length ||
    args.memberIds.length > 500 ||
    new Set(args.memberIds).size !== args.memberIds.length ||
    (args.view !== undefined && args.view !== "full")
  )
    throw new Error("The value fixture requires an exact-ID full member read.");
  if (args.expectedMetadataRevision !== metadataRevision)
    return Response.json({ code: "STALE_METADATA_REVISION" }, { status: 400 });
  const requested = new Set<string>(args.memberIds);
  return Response.json({
    result: {
      dimensionId,
      metadataRevision,
      ...(readContext === undefined ? {} : { readContext }),
      rows: members
        .filter((member) => requested.has(member.member_id))
        .map((member) => ({
          ...member,
          custom_values: member.custom_values ?? {},
        })),
      nextAfterMemberId: null,
      hasMore: false,
    },
  });
}

// jsdom has no layout/media-query engine. Responsive focus is exercised in
// Chromium; component tests use a stable wide-screen media-query interface.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
    }) as MediaQueryList;
}

// jsdom implements the open attribute. Modal focus and isolation run in Chromium.
if (
  typeof HTMLDialogElement !== "undefined" &&
  typeof HTMLDialogElement.prototype.showModal !== "function"
) {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}

afterEach(() => {
  resetUnsavedWorkForTests();
  resetOperationAdmissionsForTests();
  browserIdentityBindings.clear();
});

export function browserIdentityFixture(
  subject: string,
  issuer = "https://identity.example",
) {
  const key = JSON.stringify([issuer, subject]);
  const binding =
    browserIdentityBindings.get(key) ??
    (browserIdentityBindings.size + 1).toString(16).padStart(64, "0");
  browserIdentityBindings.set(key, binding);
  return { subject, issuer, identityBinding: binding };
}

export function operationAdmissionResponse(seed = "a"): Response {
  const character = /^[0-9a-f]$/.test(seed) ? seed : "a";
  return new Response(
    JSON.stringify({
      operationId: `oa1_zz_${character.repeat(32)}_${"A".repeat(43)}`,
      expiresAt: Math.floor(Date.now() / 1000) + 900,
      intentDigest: character.repeat(64),
    }),
  );
}

export function installOperationAdmissionFixture(seed = "a") {
  const delegate = globalThis.fetch;
  let next = Number.parseInt(seed, 16);
  if (!Number.isInteger(next)) next = 10;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/operation-admission"
      ? operationAdmissionResponse((((next++ % 16) + 16) % 16).toString(16))
      : delegate(input, init);
}

// Native metadata create/update receipt envelope. Use the submitted signed ID,
// not a placeholder success response that would bypass exact recovery checks.
export function metadataMutationResponse(
  body: {
    program: { function: string; arguments: Record<string, any> };
    idempotencyKey?: string;
  },
  committedRevision = body.program.arguments.expectedMetadataRevision + 1,
) {
  return Response.json({
    languageVersion: 2,
    function: body.program.function,
    result: {
      operationId: body.idempotencyKey,
      changedCount: 1,
      committedRevision,
    },
  });
}
