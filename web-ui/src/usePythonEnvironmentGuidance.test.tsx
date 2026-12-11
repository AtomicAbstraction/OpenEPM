import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { readProgram } from "./api";
import { usePythonEnvironmentGuidance } from "./usePythonEnvironmentGuidance";

vi.mock("./api", () => ({ readProgram: vi.fn() }));
afterEach(() => vi.resetAllMocks());
const scope = { workspaceId: "ws", applicationId: "app" };
const first = {
  environmentId: "runtime",
  environmentStateToken: "a".repeat(64),
};
const second = {
  environmentId: "other",
  environmentStateToken: "b".repeat(64),
};
const inventory = (binding = first, method = "children") => ({
  ...binding,
  available: true,
  inventory: {
    format: "openepm-sdk-authoring-inventory-v1",
    digest: "c".repeat(64),
    sourceDigest: "d".repeat(64),
    classes: {
      Dimension: {
        members: {
          [method]: {
            kind: "method",
            signature: "(parent)",
            documentation: "Child members.",
          },
        },
      },
    },
  },
});

it("discards old responses after environment switches, replacement and access changes", async () => {
  const pending: Array<(value: unknown) => void> = [];
  vi.mocked(readProgram).mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const initial = { binding: first, context: "actor/current", canRead: true };
  const view = renderHook(
    ({ binding, context, canRead }) =>
      usePythonEnvironmentGuidance(scope, context, binding, canRead, undefined),
    { initialProps: initial },
  );
  await act(async () => pending[0](inventory()));
  expect(view.result.current.map((item) => item.label)).toEqual(["children"]);
  view.rerender({ ...initial, binding: second });
  expect(view.result.current).toEqual([]);
  const replacement = { ...second, environmentStateToken: "e".repeat(64) };
  view.rerender({ ...initial, binding: replacement });
  await act(async () => pending[1](inventory(second, "obsolete")));
  expect(view.result.current).toEqual([]);
  await act(async () => pending[2](inventory(replacement, "descendants")));
  expect(view.result.current.map((item) => item.label)).toEqual([
    "descendants",
  ]);
  view.rerender({ ...initial, binding: replacement, context: "actor/revoked" });
  expect(view.result.current).toEqual([]);
  view.rerender({
    ...initial,
    binding: replacement,
    context: "actor/revoked",
    canRead: false,
  });
  await act(async () => pending[3](inventory(replacement, "late")));
  expect(view.result.current).toEqual([]);
  expect(vi.mocked(readProgram).mock.calls[2].slice(0, 3)).toEqual([
    scope,
    "python.environment.authoring.read",
    replacement,
  ]);
  expect(vi.mocked(readProgram).mock.calls[1][3]?.aborted).toBe(true);
});

it("uses an authorized source's exact SDK without requiring environment discovery", async () => {
  const source = inventory();
  const view = renderHook(
    ({ binding, guidance }) =>
      usePythonEnvironmentGuidance(
        scope,
        "source/current",
        binding,
        false,
        guidance,
      ),
    { initialProps: { binding: first, guidance: source } },
  );
  await waitFor(() =>
    expect(view.result.current.map((item) => item.label)).toEqual(["children"]),
  );
  expect(readProgram).not.toHaveBeenCalled();
  view.rerender({ binding: second, guidance: source });
  expect(view.result.current).toEqual([]);
  expect(readProgram).not.toHaveBeenCalled();
});

it("does not guess methods when inventory is unavailable or a response is for another binding", async () => {
  vi.mocked(readProgram)
    .mockResolvedValueOnce({ ...first, available: false, inventory: null })
    .mockResolvedValueOnce(inventory(first));
  const view = renderHook(
    ({ binding }) =>
      usePythonEnvironmentGuidance(scope, "current", binding, true, undefined),
    { initialProps: { binding: first } },
  );
  await act(async () => {});
  expect(view.result.current).toEqual([]);
  view.rerender({ binding: second });
  await act(async () => {});
  expect(view.result.current).toEqual([]);
});
