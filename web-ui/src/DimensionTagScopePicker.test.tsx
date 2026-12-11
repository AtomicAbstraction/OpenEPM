import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readSecurityProgram } from "./api";
import { DimensionTagScopePicker } from "./DimensionTagScopePicker";

vi.mock("./api", () => ({ readSecurityProgram: vi.fn() }));
const read = vi.mocked(readSecurityProgram);
const app = {
  workspaceId: "test",
  applicationId: "capacity",
  name: "Capacity",
  status: "Active",
};
const first = {
  dimensionId: "Entity",
  dimensionName: "Business unit",
  tagId: "EMEA",
  tagName: "Regional operations",
};
const second = {
  dimensionId: "Shift",
  dimensionName: "Working shift",
  tagId: "Night",
  tagName: "Night operations",
};
const key = (row = first) => ({
  dimensionId: row.dimensionId,
  tagId: row.tagId,
});
function page(
  tags = [first],
  nextAfter: ReturnType<typeof key> | null = null,
  snapshotToken = "1".repeat(64),
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    tags,
    nextAfter,
    snapshotToken,
  };
}
function editor(initial: Record<string, unknown> = {}) {
  const changed = vi.fn();
  function Editor() {
    const [selector, setSelector] = useState(initial);
    return (
      <DimensionTagScopePicker
        app={app}
        available
        disabled={false}
        selector={selector}
        onChange={(next) => {
          changed(next);
          setSelector(next);
        }}
      />
    );
  }
  return { ...render(<Editor />), changed };
}
afterEach(() => vi.resetAllMocks());

it("keeps the whole named selection across pages and removes an earlier tag without rewriting another dimension", async () => {
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([second]))
    .mockResolvedValueOnce(page([first], key()));
  const { changed } = editor();
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Next eligible tags" }));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Night operations · Night" }),
  );
  const selected = screen.getByRole("region", { name: "Selected tags" });
  expect(selected).toHaveTextContent("Regional operations");
  expect(
    screen.queryByRole("checkbox", { name: "Regional operations · EMEA" }),
  ).toBeNull();
  fireEvent.click(
    within(selected).getByRole("button", {
      name: "Remove Regional operations · EMEA from Business unit · Entity",
    }),
  );
  expect(changed).toHaveBeenLastCalledWith({ Shift: ["Night"] });
  expect(
    within(selected).getByRole("button", {
      name: "Remove Night operations · Night from Working shift · Shift",
    }),
  ).toHaveFocus();
  fireEvent.click(
    screen.getByRole("button", { name: "Previous eligible tags" }),
  );
  expect(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  ).not.toBeChecked();
  expect(read.mock.calls[2][2]).toEqual({ limit: 50 });
  expect(changed).toHaveBeenCalledTimes(3);
});

it("preserves a literal __proto__ dimension as an own JSON property", async () => {
  const row = {
    ...first,
    dimensionId: "__proto__",
    dimensionName: "Prototype classification",
  };
  read.mockResolvedValueOnce(page([row])).mockResolvedValueOnce(page([]));
  const { changed } = editor({ Shift: ["Night"] });
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  );
  const next = changed.mock.calls[0][0];
  expect(Object.hasOwn(next, "__proto__")).toBe(true);
  expect(JSON.parse(JSON.stringify(next))).toEqual(
    JSON.parse('{"Shift":["Night"],"__proto__":["EMEA"]}'),
  );
  expect(Object.getPrototypeOf(next)).toBe(Object.prototype);
  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove Regional operations · EMEA from Prototype classification · __proto__",
    }),
  );
  expect(changed).toHaveBeenLastCalledWith({ Shift: ["Night"] });
});

it("renders a bounded selected list with search and individual keyboard-focus recovery", async () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    ...first,
    tagId: `T${String(i).padStart(2, "0")}`,
    tagName: `Responsibility ${i}`,
  }));
  read.mockResolvedValueOnce(page(rows));
  const { changed } = editor();
  await screen.findByRole("checkbox", { name: "Responsibility 0 · T00" });
  for (const row of rows)
    fireEvent.click(
      screen.getByRole("checkbox", { name: `${row.tagName} · ${row.tagId}` }),
    );
  const selected = screen.getByRole("region", { name: "Selected tags" });
  expect(within(selected).getAllByRole("listitem")).toHaveLength(8);
  fireEvent.click(screen.getByRole("button", { name: "Next selected tags" }));
  expect(within(selected).getAllByRole("listitem")).toHaveLength(3);
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find selected tags" }),
    { target: { value: "Responsibility 10" } },
  );
  expect(within(selected).getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(
    within(selected).getByRole("button", {
      name: "Remove Responsibility 10 · T10 from Business unit · Entity",
    }),
  );
  expect(selected).toHaveFocus();
  expect(changed.mock.calls.at(-1)![0].Entity).toEqual(
    rows.slice(0, 10).map((row) => row.tagId),
  );
  expect(read).toHaveBeenCalledTimes(1);
});

it("does not reintroduce a selected tag removed while the next page is loading", async () => {
  let finish!: (value: unknown) => void;
  read.mockResolvedValueOnce(page([first], key())).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { changed } = editor();
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Next eligible tags" }));
  expect(screen.getByRole("checkbox")).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", {
      name: "Remove Regional operations · EMEA from Business unit · Entity",
    }),
  );
  await act(async () => finish(page([second])));
  await screen.findByRole("checkbox", { name: "Night operations · Night" });
  expect(
    screen.getByRole("region", { name: "Selected tags" }),
  ).toHaveTextContent("No tags selected.");
  expect(changed).toHaveBeenLastCalledWith({});
  expect(changed).toHaveBeenCalledTimes(2);
});

it.each([
  ["duplicate keys", page([second, second])],
  ["wrong application", { ...page([second]), applicationId: "other" }],
  ["backward key", page([first])],
  ["changed snapshot", page([second], null, "2".repeat(64))],
  ["incorrect continuation", page([second], key())],
])(
  "clears cached names after %s while retaining the selected draft for review",
  async (_name, response) => {
    read
      .mockResolvedValueOnce(page([first], key()))
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(page([second], null, "2".repeat(64)))
      .mockResolvedValueOnce(page([], null, "2".repeat(64)));
    const { changed } = editor();
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Regional operations · EMEA",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next eligible tags" }));
    await screen.findByRole("button", { name: "Retry dimension tags" });
    const selected = screen.getByRole("region", { name: "Selected tags" });
    expect(selected).not.toHaveTextContent("Regional operations");
    expect(selected).toHaveTextContent("EMEA");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry dimension tags" }),
    );
    await screen.findByRole("checkbox", { name: "Night operations · Night" });
    expect(changed).toHaveBeenCalledExactlyOnceWith({ Entity: ["EMEA"] });
    expect(read.mock.calls[2][2]).toEqual({ limit: 50 });
    expect(read.mock.calls[3][2]).toEqual({
      keys: [key()],
      expectedSnapshot: "2".repeat(64),
    });
  },
);

it("checks snapshot continuity when returning to the first page and recovers a failed read", async () => {
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([second]))
    .mockResolvedValueOnce(page([first], null, "2".repeat(64)))
    .mockRejectedValueOnce(new Error("Access changed"))
    .mockResolvedValueOnce(page([]));
  const { changed } = editor();
  await screen.findByRole("checkbox", { name: "Regional operations · EMEA" });
  fireEvent.click(screen.getByRole("button", { name: "Next eligible tags" }));
  await screen.findByRole("checkbox", { name: "Night operations · Night" });
  fireEvent.click(
    screen.getByRole("button", { name: "Previous eligible tags" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry dimension tags" }),
  );
  await waitFor(() => expect(read).toHaveBeenCalledTimes(4));
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry dimension tags" }),
  );
  await screen.findByText("No eligible tags in this application.");
  expect(changed).not.toHaveBeenCalled();
});

it("accepts the server's Unicode ordering rather than JavaScript UTF-16 order", async () => {
  const rows = [
    { ...first, tagId: "\ue000", tagName: "Private use" },
    { ...first, tagId: "😀", tagName: "Supplementary" },
  ];
  read.mockResolvedValueOnce(page(rows));
  editor();
  expect(
    await screen.findByRole("checkbox", { name: "Supplementary · 😀" }),
  ).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: "Retry dimension tags" }),
  ).toBeNull();
});

it("abandons late reads and cached labels when the application or availability changes", async () => {
  let finish!: (value: unknown) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const changed = vi.fn();
  const { rerender } = render(
    <DimensionTagScopePicker
      app={app}
      available
      disabled={false}
      selector={{ Entity: ["EMEA"] }}
      onChange={changed}
    />,
  );
  const oldSignal = read.mock.calls[0][3];
  read.mockResolvedValueOnce({ ...page([second]), applicationId: "other" });
  rerender(
    <DimensionTagScopePicker
      app={{ ...app, applicationId: "other" }}
      available
      disabled={false}
      selector={{}}
      onChange={changed}
    />,
  );
  await screen.findByRole("checkbox", { name: "Night operations · Night" });
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => finish(page([first])));
  expect(
    screen.queryByRole("checkbox", { name: "Regional operations · EMEA" }),
  ).toBeNull();
  rerender(
    <DimensionTagScopePicker
      app={{ ...app, applicationId: "other" }}
      available={false}
      disabled={false}
      selector={{ Shift: ["Night"] }}
      onChange={changed}
    />,
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Remove Night from Shift" }),
  ).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it("keeps a read-only scope inspectable without allowing selection or removal", async () => {
  read.mockResolvedValueOnce(page([first]));
  const changed = vi.fn();
  render(
    <DimensionTagScopePicker
      app={app}
      available
      disabled
      selector={{ Entity: ["EMEA"] }}
      onChange={changed}
    />,
  );
  expect(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", {
      name: "Remove Regional operations · EMEA from Business unit · Entity",
    }),
  ).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});

it("searches available tags across pages and preserves exact choices and labels outside the results", async () => {
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([second]))
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([first], key()));
  const { changed } = editor();
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  );
  const search = screen.getByRole("searchbox", { name: "Find available tags" });
  fireEvent.change(search, { target: { value: "Night" } });
  fireEvent.keyDown(search, { key: "Enter", isComposing: true });
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Night operations · Night" }),
  );
  expect(read.mock.calls[1][2]).toEqual({ limit: 50, query: "Night" });
  expect(changed).toHaveBeenLastCalledWith({
    Entity: ["EMEA"],
    Shift: ["Night"],
  });
  const selected = screen.getByRole("region", { name: "Selected tags" });
  expect(selected).toHaveTextContent("Regional operations");
  fireEvent.change(search, { target: { value: "missing" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await screen.findByText("No available tags match “missing”.");
  expect(selected).toHaveTextContent("Regional operations");
  expect(selected).toHaveTextContent("Night operations");
  fireEvent.click(
    within(selected).getByRole("button", {
      name: "Remove Regional operations · EMEA from Business unit · Entity",
    }),
  );
  expect(changed).toHaveBeenLastCalledWith({ Shift: ["Night"] });
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  ).not.toBeChecked();
  expect(read.mock.calls[3][2]).toEqual({ limit: 50 });
  expect(changed).toHaveBeenCalledTimes(3);
});

it("rereads selected names when a search reads a changed catalogue, retaining exact selected IDs", async () => {
  read
    .mockResolvedValueOnce(page([first]))
    .mockResolvedValueOnce(page([second], null, "2".repeat(64)))
    .mockResolvedValueOnce(
      page(
        [{ ...first, tagName: "Current regional access" }],
        null,
        "2".repeat(64),
      ),
    );
  const { changed } = editor();
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Regional operations · EMEA" }),
  );
  const search = screen.getByRole("searchbox", { name: "Find available tags" });
  fireEvent.change(search, { target: { value: "Night" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await screen.findByRole("checkbox", { name: "Night operations · Night" });
  const selected = screen.getByRole("region", { name: "Selected tags" });
  expect(selected).not.toHaveTextContent("Regional operations");
  expect(selected).toHaveTextContent("Current regional access");
  expect(selected).toHaveTextContent("EMEA");
  expect(read.mock.calls[2][2]).toEqual({
    keys: [key()],
    expectedSnapshot: "2".repeat(64),
  });
  expect(changed).toHaveBeenCalledExactlyOnceWith({ Entity: ["EMEA"] });
});
