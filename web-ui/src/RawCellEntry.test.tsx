import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RawCellEntry } from "./RawCellEntry";
import type { ApplicationCatalog } from "./types";

vi.mock("./member-selection/MemberSelectionDialog", () => ({
  MemberSelectionDialog: ({ members, onApply, onCancel }: any) => (
    <div role="dialog">
      {members.map((member: any) => (
        <button
          key={member.member_id}
          onClick={() =>
            onApply({
              include: { kind: "member", memberId: member.member_id },
            })
          }
        >
          Pick {member.name}
        </button>
      ))}
      <button onClick={onCancel}>Cancel picker</button>
    </div>
  ),
}));
const member = (id: string, status = "Active") => ({
  member_id: id,
  name: id,
  status,
});
const app = {
  workspaceId: "owned",
  applicationId: "plan",
  name: "Plan",
  status: "Active",
};
const catalog: ApplicationCatalog = {
  applicationAccess: { role: "Administrator", workspaceAdministrator: false },
  enabledCapabilities: [],
  functions: {},
  revisions: { metadata: 1, data: 1, policy: 1, security: 1, commit: 1 },
};
const options = () => ({
  app,
  catalog,
  metadataRevision: 1,
  disabled: false,
  dimensions: [
    { dimension_id: "Account", name: "Account" },
    { dimension_id: "Year", name: "Year" },
  ],
  fixedMembers: { Year: "FY27" },
  loadMembers: vi.fn(async (id: string) =>
    id === "Year" ? [member("FY26"), member("FY27")] : [member("Revenue")],
  ),
  onOpen: vi.fn(),
});

it("preserves fixed query members and opens the sole active coordinate through the existing editor", async () => {
  const props = options();
  props.loadMembers.mockImplementation(async (id) =>
    id === "Year"
      ? [member("FY27")]
      : [member("Old", "Inactive"), member("Revenue")],
  );
  render(<RawCellEntry {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Enter value" }));
  await act(async () => {});
  expect(props.onOpen).toHaveBeenCalledWith(
    { Account: "Revenue", Year: "FY27" },
    screen.getByRole("button", { name: "Enter value" }),
    expect.any(Function),
  );
  expect(
    screen.queryByRole("region", { name: "Choose input cell" }),
  ).not.toBeInTheDocument();
});

it("requires an explicit choice among multiple members and retains choices until the draft guard accepts", async () => {
  const props = options();
  props.loadMembers.mockImplementation(async (id) =>
    id === "Year" ? [member("FY27")] : [member("Costs"), member("Revenue")],
  );
  render(<RawCellEntry {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Enter value" }));
  expect(
    await screen.findByRole("heading", { name: "Choose a cell" }),
  ).toHaveFocus();
  expect(props.onOpen).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: /^Choose Year/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open input" })).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Choose Account: not selected" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Pick Revenue" }));
  fireEvent.click(screen.getByRole("button", { name: "Open input" }));
  expect(props.onOpen.mock.calls[0][0]).toEqual({
    Account: "Revenue",
    Year: "FY27",
  });
  expect(
    screen.getByRole("region", { name: "Choose input cell" }),
  ).toBeVisible();
  act(() => props.onOpen.mock.calls[0][2]());
  expect(
    screen.queryByRole("region", { name: "Choose input cell" }),
  ).not.toBeInTheDocument();
});

it("does not replace a fixed member that is no longer available", async () => {
  const props = options();
  props.loadMembers.mockResolvedValue([member("Different")]);
  render(<RawCellEntry {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Enter value" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Year has no available member",
  );
  expect(props.onOpen).not.toHaveBeenCalled();
});

it("uses the current draft guard when a member read finishes after a new value draft", async () => {
  const props = options();
  let finish!: (rows: ReturnType<typeof member>[]) => void;
  props.loadMembers.mockImplementation((id) =>
    id === "Year"
      ? Promise.resolve([member("FY27")])
      : new Promise((resolve) => {
          finish = resolve;
        }),
  );
  const view = render(<RawCellEntry {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Enter value" }));
  const currentGuard = vi.fn();
  view.rerender(<RawCellEntry {...props} onOpen={currentGuard} />);
  await act(async () => finish([member("Revenue")]));
  expect(props.onOpen).not.toHaveBeenCalled();
  expect(currentGuard).toHaveBeenCalledOnce();
});

it.each(["unmount", "blocked"])(
  "withholds a delayed coordinate after %s",
  async (change) => {
    const props = options();
    let finish!: (rows: ReturnType<typeof member>[]) => void;
    props.loadMembers.mockImplementation((id) =>
      id === "Year"
        ? Promise.resolve([member("FY27")])
        : new Promise((resolve) => {
            finish = resolve;
          }),
    );
    const view = render(<RawCellEntry {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Enter value" }));
    if (change === "unmount") view.unmount();
    else view.rerender(<RawCellEntry {...props} disabled />);
    await act(async () => finish([member("Revenue")]));
    expect(props.onOpen).not.toHaveBeenCalled();
  },
);
