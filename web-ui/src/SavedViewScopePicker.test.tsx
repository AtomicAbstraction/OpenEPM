import { useState } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readSecurityProgram } from "./api";
import { SavedViewScopePicker } from "./SavedViewScopePicker";

vi.mock("./api", () => ({ readSecurityProgram: vi.fn() }));
const read = vi.mocked(readSecurityProgram);
const app = {
  workspaceId: "test",
  applicationId: "capacity",
  name: "Capacity",
  status: "Active",
};
const first = {
  objectType: "saved_view" as const,
  objectId: "budget-001",
  objectName: "Regional operating budget — revenue and margin",
};
const second = { ...first, objectId: "budget-002" };
const key = (row = first) => ({
  objectType: row.objectType,
  objectId: row.objectId,
});
function page(
  objects = [first],
  nextAfter: ReturnType<typeof key> | null = null,
  snapshotToken = "snapshot-one",
) {
  return {
    workspaceId: app.workspaceId,
    applicationId: app.applicationId,
    objects,
    nextAfter,
    snapshotToken,
  };
}
function editor() {
  const changed = vi.fn();
  function Editor() {
    const [selector, setSelector] = useState<Record<string, unknown>>({});
    return (
      <SavedViewScopePicker
        app={app}
        available
        selector={selector}
        onSelect={(next) => {
          changed(next);
          setSelector(next);
        }}
      />
    );
  }
  return { ...render(<Editor />), changed };
}
afterEach(() => vi.resetAllMocks());

it("keeps the selected business name while paging and rereads the previous page within the same snapshot", async () => {
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([second]))
    .mockResolvedValueOnce(page([first], key()));
  const { changed } = editor();
  await screen.findByRole("option", {
    name: `${first.objectName} · ${first.objectId}`,
  });
  expect(changed).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("combobox", { name: "Saved view" }), {
    target: { value: first.objectId },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Next eligible saved views" }),
  );
  await screen.findByRole("option", {
    name: `${second.objectName} · ${second.objectId}`,
  });
  expect(
    screen.getByRole("option", {
      name: `${first.objectName} · ${first.objectId}`,
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    first.objectId,
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith(key());
  expect(read.mock.calls[1][2]).toEqual({
    limit: 50,
    after: key(),
    expectedSnapshot: "snapshot-one",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Previous eligible saved views" }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Previous eligible saved views" }),
    ).toBeDisabled(),
  );
  expect(read.mock.calls[2][2]).toEqual({ limit: 50 });
  expect(screen.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    first.objectId,
  );
  expect(changed).toHaveBeenCalledTimes(1);
});

it("uses the original cursor when returning from a third page and keeps only the current page plus the selection visible", async () => {
  const third = {
    ...first,
    objectId: "budget-003",
    objectName: "Third budget",
  };
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([second], key(second)))
    .mockResolvedValueOnce(page([third]))
    .mockResolvedValueOnce(page([second], key(second)));
  const { changed } = editor();
  await screen.findByRole("option", {
    name: `${first.objectName} · ${first.objectId}`,
  });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: first.objectId },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Next eligible saved views" }),
  );
  await screen.findByText("Page 2 · 1 saved view");
  fireEvent.click(
    screen.getByRole("button", { name: "Next eligible saved views" }),
  );
  await screen.findByText("Page 3 · 1 saved view");
  expect(
    screen.queryByRole("option", {
      name: `${second.objectName} · ${second.objectId}`,
    }),
  ).toBeNull();
  expect(screen.getAllByRole("option")).toHaveLength(3);
  fireEvent.click(
    screen.getByRole("button", { name: "Previous eligible saved views" }),
  );
  await screen.findByText("Page 2 · 1 saved view");
  expect(read.mock.calls[3][2]).toEqual({
    limit: 50,
    after: key(),
    expectedSnapshot: "snapshot-one",
  });
  expect(changed).toHaveBeenCalledTimes(1);
});

it("rejects a changed snapshot when returning to the first page, clears stale labels and retries without rewriting the selected identity", async () => {
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([second]))
    .mockResolvedValueOnce(page([first], null, "snapshot-two"))
    .mockResolvedValueOnce(page([second], null, "snapshot-two"))
    .mockResolvedValueOnce(page([], null, "snapshot-two"));
  const { changed } = editor();
  await screen.findByRole("option", {
    name: `${first.objectName} · ${first.objectId}`,
  });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: first.objectId },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Next eligible saved views" }),
  );
  await screen.findByText("Page 2 · 1 saved view");
  fireEvent.click(
    screen.getByRole("button", { name: "Previous eligible saved views" }),
  );
  await screen.findByRole("button", { name: "Retry saved views" });
  expect(screen.getByRole("combobox")).toBeDisabled();
  expect(screen.queryByText(first.objectName)).toBeNull();
  expect(
    screen.getByRole("option", { name: `Selected view · ${first.objectId}` }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry saved views" }));
  await screen.findByText("Page 1 · 1 saved view");
  expect(screen.getByRole("combobox")).toHaveValue(first.objectId);
  expect(
    screen.queryByRole("option", {
      name: `${first.objectName} · ${first.objectId}`,
    }),
  ).toBeNull();
  expect(changed).toHaveBeenCalledExactlyOnceWith(key());
  expect(read.mock.calls[3][2]).toEqual({ limit: 50 });
  expect(read.mock.calls[4][2]).toEqual({
    keys: [key()],
    expectedSnapshot: "snapshot-two",
  });
});

it.each([
  ["another application", { ...page([second]), applicationId: "other" }],
  ["duplicate identities", page([second, second])],
  ["backward identity", page([first])],
  ["changed snapshot", page([second], null, "snapshot-two")],
  ["incorrect continuation", page([second], key())],
])(
  "rejects %s in a continuation without changing the selected scope",
  async (_name, response) => {
    read
      .mockResolvedValueOnce(page([first], key()))
      .mockResolvedValueOnce(response);
    const { changed } = editor();
    await screen.findByRole("option", {
      name: `${first.objectName} · ${first.objectId}`,
    });
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: first.objectId },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Next eligible saved views" }),
    );
    await screen.findByRole("button", { name: "Retry saved views" });
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByRole("combobox")).toHaveValue(first.objectId);
    expect(
      screen.queryByRole("option", {
        name: `${first.objectName} · ${first.objectId}`,
      }),
    ).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  },
);

it("disables selection during a read and discards a late reply after changing application", async () => {
  let finish!: (value: unknown) => void;
  read.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const changed = vi.fn();
  const { rerender } = render(
    <SavedViewScopePicker
      app={app}
      available
      selector={{}}
      onSelect={changed}
    />,
  );
  expect(screen.getByRole("combobox")).toBeDisabled();
  const originalSignal = read.mock.calls[0][3];
  read.mockResolvedValueOnce({ ...page([second]), applicationId: "other" });
  rerender(
    <SavedViewScopePicker
      app={{ ...app, applicationId: "other" }}
      available
      selector={{}}
      onSelect={changed}
    />,
  );
  await screen.findByRole("option", {
    name: `${second.objectName} · ${second.objectId}`,
  });
  expect(originalSignal?.aborted).toBe(true);
  await act(async () => finish(page([first], key())));
  expect(
    screen.queryByRole("option", {
      name: `${first.objectName} · ${first.objectId}`,
    }),
  ).toBeNull();
  expect(changed).not.toHaveBeenCalled();
  rerender(
    <SavedViewScopePicker
      app={{ ...app, applicationId: "other" }}
      available={false}
      selector={{}}
      onSelect={changed}
    />,
  );
  expect(screen.getByRole("combobox")).toBeDisabled();
  expect(
    screen.queryByRole("option", {
      name: `${second.objectName} · ${second.objectId}`,
    }),
  ).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it("clears old choice labels before refreshing and recovers an unsuccessful read", async () => {
  let finish!: (value: unknown) => void;
  read
    .mockResolvedValueOnce(page([first]))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(page([], null, "snapshot-two"))
    .mockRejectedValueOnce(new Error("Access unavailable"))
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([]));
  const { changed } = editor();
  await screen.findByRole("option", {
    name: `${first.objectName} · ${first.objectId}`,
  });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: first.objectId },
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh saved views" }));
  expect(screen.getByRole("combobox")).toBeDisabled();
  expect(
    screen.queryByRole("option", {
      name: `${first.objectName} · ${first.objectId}`,
    }),
  ).toBeNull();
  await act(async () => finish(page([second], null, "snapshot-two")));
  await screen.findByRole("option", {
    name: `${second.objectName} · ${second.objectId}`,
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh saved views" }));
  await screen.findByRole("button", { name: "Retry saved views" });
  fireEvent.click(screen.getByRole("button", { name: "Retry saved views" }));
  await screen.findByText(
    "The selected view is not available in the current choices.",
  );
  expect(screen.getByRole("combobox")).toHaveValue(first.objectId);
  expect(changed).toHaveBeenCalledTimes(1);
});

it("searches all eligible views without replacing selection, keeps the applied query while paging, and clears only the search", async () => {
  const remote = {
    ...first,
    objectId: "view-901",
    objectName: "Regional forecast",
  };
  const later = { ...remote, objectId: "view-902" };
  read
    .mockResolvedValueOnce(page([first], key()))
    .mockResolvedValueOnce(page([remote], key(remote)))
    .mockResolvedValueOnce(page([later]))
    .mockResolvedValueOnce(page([first], key()));
  const { changed } = editor();
  await screen.findByRole("option", {
    name: `${first.objectName} · ${first.objectId}`,
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Saved view" }), {
    target: { value: first.objectId },
  });
  const search = screen.getByRole("searchbox", { name: "Find saved views" });
  fireEvent.change(search, { target: { value: "  forecast  " } });
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(search, { key: "Enter" });
  await screen.findByText("Page 1 · 1 saved view matching “forecast”");
  expect(read.mock.calls[1][2]).toEqual({ limit: 50, query: "forecast" });
  expect(screen.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    first.objectId,
  );
  expect(
    screen.getByRole("option", {
      name: `${first.objectName} · ${first.objectId}`,
    }),
  ).toBeInTheDocument();
  fireEvent.change(search, { target: { value: "unsubmitted draft" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Next eligible saved views" }),
  );
  await screen.findByText("Page 2 · 1 saved view matching “forecast”");
  expect(read.mock.calls[2][2]).toEqual({
    limit: 50,
    query: "forecast",
    after: key(remote),
    expectedSnapshot: "snapshot-one",
  });
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await screen.findByText("Page 1 · 1 saved view");
  expect(read.mock.calls[3][2]).toEqual({ limit: 50 });
  expect(search).toHaveValue("");
  expect(changed).toHaveBeenCalledExactlyOnceWith(key());
});

it("retries the failed query and never treats no matches as an empty selected scope", async () => {
  read
    .mockResolvedValueOnce(page([first]))
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([first]));
  const { changed } = editor();
  await screen.findByRole("option", {
    name: `${first.objectName} · ${first.objectId}`,
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Saved view" }), {
    target: { value: first.objectId },
  });
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Find saved views" }),
    { target: { value: "missing" } },
  );
  fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry saved views" }),
  );
  await screen.findByText("No saved views match “missing”.");
  expect(read.mock.calls[2][2]).toEqual({ limit: 50, query: "missing" });
  expect(screen.getByRole("combobox", { name: "Saved view" })).toHaveValue(
    first.objectId,
  );
  expect(changed).toHaveBeenCalledExactlyOnceWith(key());
});
