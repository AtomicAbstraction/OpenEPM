import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { ViewMemoryProvider, useViewMemory } from "./view-memory";

it("restores tab-local search across navigation and isolates scope and identity", () => {
  let previousUpdate: (() => void) | undefined;
  function Search({ owner }: { owner: string }) {
    const [view, setView] = useViewMemory(owner, "library", { query: "" });
    previousUpdate = () => setView({ query: "late old query" });
    return (
      <input
        aria-label="Find record"
        value={view.query}
        onChange={(event) => setView({ query: event.target.value })}
      />
    );
  }
  const tree = (identity: string, owner?: string) => (
    <ViewMemoryProvider identity={identity}>
      {owner && <Search owner={owner} />}
    </ViewMemoryProvider>
  );
  const rendered = render(
    tree("alice", "workspace-a/application-a/authority-1"),
  );
  fireEvent.change(screen.getByLabelText("Find record"), {
    target: { value: "regional forecast" },
  });
  const unmountedUpdate = previousUpdate!;
  rendered.rerender(tree("alice"));
  rendered.rerender(tree("alice", "workspace-a/application-a/authority-1"));
  act(unmountedUpdate);
  expect(screen.getByLabelText("Find record")).toHaveValue("regional forecast");
  const oldScopeUpdate = previousUpdate!;
  rendered.rerender(tree("alice", "workspace-b/application-a/authority-1"));
  act(oldScopeUpdate);
  expect(screen.getByLabelText("Find record")).toHaveValue("");
  rendered.rerender(tree("alice", "workspace-a/application-a/authority-2"));
  expect(screen.getByLabelText("Find record")).toHaveValue("");
  rendered.rerender(tree("alice", "workspace-a/application-a/authority-1"));
  expect(screen.getByLabelText("Find record")).toHaveValue("regional forecast");
  const oldIdentityUpdate = previousUpdate!;
  rendered.rerender(tree("bob", "workspace-a/application-a/authority-1"));
  act(oldIdentityUpdate);
  expect(screen.getByLabelText("Find record")).toHaveValue("");
  rendered.rerender(tree("alice", "workspace-a/application-a/authority-1"));
  expect(screen.getByLabelText("Find record")).toHaveValue("");
});

it("keeps an oversized search usable without retaining it or an older misleading search", () => {
  function Search() {
    const [view, setView] = useViewMemory("application", "library", {
      query: "",
    });
    return (
      <input
        aria-label="Find record"
        value={view.query}
        onChange={(event) => setView({ query: event.target.value })}
      />
    );
  }
  const tree = (open: boolean) => (
    <ViewMemoryProvider identity="alice">
      {open && <Search />}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  fireEvent.change(screen.getByLabelText("Find record"), {
    target: { value: "old search" },
  });
  const large = "a".repeat(20_000);
  fireEvent.change(screen.getByLabelText("Find record"), {
    target: { value: large },
  });
  expect(screen.getByLabelText("Find record")).toHaveValue(large);
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  expect(screen.getByLabelText("Find record")).toHaveValue("");
});

it("bounds numeric navigation trails without limiting current paging", () => {
  function Pages() {
    const [view, setView] = useViewMemory<{ cursors: readonly number[] }>(
      "application",
      "pages",
      { cursors: [0] },
    );
    return (
      <>
        <output aria-label="Current cursor">{view.cursors.at(-1)}</output>
        <button onClick={() => setView({ cursors: [0, 200, 100] })}>
          Older
        </button>
        <button
          onClick={() =>
            setView({
              cursors: [
                0,
                ...Array.from({ length: 10_000 }, (_, i) => 10_000 - i),
              ],
            })
          }
        >
          Long trail
        </button>
      </>
    );
  }
  const tree = (visible: boolean) => (
    <ViewMemoryProvider identity="alice">
      {visible && <Pages />}
    </ViewMemoryProvider>
  );
  const rendered = render(tree(true));
  fireEvent.click(screen.getByRole("button", { name: "Older" }));
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  expect(screen.getByLabelText("Current cursor")).toHaveTextContent("100");
  fireEvent.click(screen.getByRole("button", { name: "Long trail" }));
  expect(screen.getByLabelText("Current cursor")).toHaveTextContent("1");
  rendered.rerender(tree(false));
  rendered.rerender(tree(true));
  expect(screen.getByLabelText("Current cursor")).toHaveTextContent("0");
});
