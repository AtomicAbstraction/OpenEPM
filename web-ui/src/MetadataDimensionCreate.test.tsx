import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useLayoutReplacementRequest } from "./LayoutReplacementRequest";
import { MetadataDimensionCreate } from "./MetadataDimensionCreate";
import {
  metadataMutationResponse,
  operationAdmissionResponse,
} from "./test-setup";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function DimensionCreateFixture(
  props: Omit<ComponentProps<typeof MetadataDimensionCreate>, "replacement">,
) {
  const replacement = useLayoutReplacementRequest(props.app, props.catalog);
  return <MetadataDimensionCreate {...props} replacement={replacement} />;
}

it("creates one dimension from the dimension workspace", async () => {
  const writes: Array<Record<string, any>> = [];
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === "/api/operation-admission")
        return operationAdmissionResponse("dimension-create");
      writes.push(JSON.parse(String(init?.body)) as Record<string, any>);
      return metadataMutationResponse(JSON.parse(String(init?.body)));
    }),
  );
  const closed = vi.fn();
  const changed = vi.fn(async () => undefined);
  render(
    <div>
      <DimensionCreateFixture
        app={{
          workspaceId: "ws",
          applicationId: "app",
          name: "Plan",
          status: "Active",
        }}
        catalog={{
          applicationAccess: {
            role: "Administrator",
            issuer: "https://issuer",
            subjectId: "administrator",
            workspaceAdministrator: false,
          },
          enabledCapabilities: [],
          functions: { "metadata.dimension.create": {} },
          revisions: {
            metadata: 7,
            data: 1,
            policy: 1,
            security: 1,
            commit: 1,
          },
        }}
        dimensions={[{ dimension_id: "Account", name: "Accounts" }]}
        metadataRevision={7}
        open
        onClose={closed}
        onCreated={changed}
      />
    </div>,
  );

  fireEvent.change(screen.getByLabelText("New dimension stable ID"), {
    target: { value: "Product" },
  });
  fireEvent.change(screen.getByLabelText("New dimension name"), {
    target: { value: "Products" },
  });
  fireEvent.change(screen.getByLabelText("New dimension model role"), {
    target: { value: "Custom" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Create dimension" }));

  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(closed).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(1);
  expect(writes[0].program).toEqual({
    languageVersion: 2,
    function: "metadata.dimension.create",
    arguments: {
      dimensionId: "Product",
      name: "Products",
      modelRole: "Custom",
      shortDescription: "",
      detailedDescription: "",
      expectedMetadataRevision: 7,
    },
  });
  expect(writes[0].confirmed).toBe(true);
});
