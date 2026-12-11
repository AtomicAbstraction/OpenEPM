import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  readPythonTestImpact,
  usePythonTestImpact,
} from "./usePythonTestImpact";

const scope = { workspaceId: "workspace", applicationId: "first" };
const buildId = "1".repeat(32);
const sourceDigest = "a".repeat(64);
const pageBytes = 65536;
function page(text: string, offset = 0, overrides = {}) {
  const bytes = new TextEncoder().encode(text);
  const chunk = bytes.slice(offset, offset + pageBytes);
  return {
    buildId,
    section: "Impact",
    encoding: "base64",
    sourceDigest,
    sectionDigest: "b".repeat(64),
    planDigest: "c".repeat(64),
    offset,
    totalBytes: bytes.length,
    chunkBase64: btoa(String.fromCharCode(...chunk)),
    nextCursor:
      offset + chunk.length < bytes.length
        ? `page-${offset + chunk.length}`
        : null,
    ...overrides,
  };
}
const response = (result: unknown) => new Response(JSON.stringify({ result }));
afterEach(() => vi.unstubAllGlobals());

it("collects the exact bounded document across a split UTF-8 character without exposing partial content", async () => {
  const text = " ".repeat(pageBytes - 1) + "€ result";
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      return response(page(text, body.cursor === null ? 0 : pageBytes));
    }),
  );
  await expect(
    readPythonTestImpact(
      scope,
      buildId,
      sourceDigest,
      new AbortController().signal,
    ),
  ).resolves.toBe(text);
  expect(requests).toEqual(
    [null, `page-${pageBytes}`].map((cursor) => ({
      ...scope,
      action: "artifact",
      buildId,
      section: "Impact",
      cursor,
    })),
  );
});

it.each([
  { buildId: "2".repeat(32) },
  { sourceDigest: "d".repeat(64) },
  { offset: 1 },
  { totalBytes: 0 },
  { encoding: "text" },
  { nextCursor: "" },
  { chunkBase64: btoa("truncated") },
])(
  "rejects mismatched or malformed artifact metadata %j",
  async (overrides) => {
    const fetch = vi.fn(async () => response(page("result", 0, overrides)));
    vi.stubGlobal("fetch", fetch);
    await expect(
      readPythonTestImpact(
        scope,
        buildId,
        sourceDigest,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);

it.each(["digest", "cursor", "truncated", "denied"])(
  "stops a %s continuation without returning the collected prefix",
  async (failure) => {
    const text = "x".repeat(pageBytes * 2 + 1);
    let reads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        reads++;
        if (reads === 2 && failure === "denied")
          return new Response(JSON.stringify({ code: "RULE_GRANT_REQUIRED" }), {
            status: 403,
          });
        return response(
          page(
            text,
            reads === 1 ? 0 : pageBytes,
            reads === 1
              ? {}
              : failure === "digest"
                ? { sectionDigest: "e".repeat(64) }
                : failure === "cursor"
                  ? { nextCursor: `page-${pageBytes}` }
                  : { chunkBase64: btoa("short") },
          ),
        );
      }),
    );
    await expect(
      readPythonTestImpact(
        scope,
        buildId,
        sourceDigest,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(reads).toBe(2);
  },
);

it("rejects an oversized artifact after its first bounded page", async () => {
  const fetch = vi.fn(async () =>
    response(
      page("x".repeat(pageBytes), 0, {
        totalBytes: 16 * 1024 * 1024 + 1,
        nextCursor: "more",
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  await expect(
    readPythonTestImpact(
      scope,
      buildId,
      sourceDigest,
      new AbortController().signal,
    ),
  ).rejects.toThrow("16 MiB");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("cancels old application and authority reads and ignores late responses while another application loads independently", async () => {
  const pending: {
    body: { applicationId: string };
    signal: AbortSignal;
    finish: (value: Response) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, init) =>
        new Promise<Response>((finish) =>
          pending.push({
            body: JSON.parse(init.body),
            signal: init.signal,
            finish,
          }),
        ),
    ),
  );
  const first = renderHook(
    ({ applicationId, context, id }) =>
      usePythonTestImpact(
        { ...scope, applicationId },
        context,
        id,
        sourceDigest,
      ),
    {
      initialProps: {
        applicationId: "first",
        context: "owner-one",
        id: buildId as string | null,
      },
    },
  );
  const other = renderHook(() =>
    usePythonTestImpact(
      { ...scope, applicationId: "independent" },
      "owner-two",
      buildId,
      sourceDigest,
    ),
  );
  expect(pending).toHaveLength(2);
  first.rerender({
    applicationId: "second",
    context: "owner-one",
    id: buildId,
  });
  expect(pending[0].signal.aborted).toBe(true);
  expect(pending[1].signal.aborted).toBe(false);
  await act(async () => {
    pending[0].finish(response(page("old")));
    pending[1].finish(response(page("independent")));
  });
  expect(first.result.current.text).toBeUndefined();
  expect(other.result.current.text).toBe("independent");
  first.rerender({
    applicationId: "second",
    context: "changed-authority",
    id: null,
  });
  expect(pending[2].signal.aborted).toBe(true);
  await act(async () => pending[2].finish(response(page("late"))));
  expect(first.result.current).toMatchObject({
    loading: false,
    text: undefined,
    error: undefined,
  });
});

it("shows a read error once and retries only on the user's retry action", async () => {
  let reads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      ++reads === 1
        ? new Response(JSON.stringify({ code: "RESULT_UNAVAILABLE" }), {
            status: 409,
          })
        : response(page("complete")),
    ),
  );
  const hook = renderHook(() =>
    usePythonTestImpact(scope, "current", buildId, sourceDigest),
  );
  await waitFor(() =>
    expect(hook.result.current.error).toContain("RESULT_UNAVAILABLE"),
  );
  hook.rerender();
  expect(reads).toBe(1);
  act(() => hook.result.current.retry());
  await waitFor(() => expect(hook.result.current.text).toBe("complete"));
  expect(reads).toBe(2);
});
