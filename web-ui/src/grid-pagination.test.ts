import { describe, expect, it } from "vitest";
import { acceptCursorPage, cursorPageRequest } from "./grid-pagination";

describe("current grid cursor navigation", () => {
  it("keeps opaque addresses while returning, and retires the forward branch", () => {
    const first = acceptCursorPage(null, undefined, "opaque/second+=");
    const second = acceptCursorPage(
      first,
      cursorPageRequest(first, 1)!,
      "old-third",
    );
    const third = acceptCursorPage(second, cursorPageRequest(second, 1)!, null);
    expect(cursorPageRequest(third, -1)).toEqual({
      index: 1,
      cursor: "opaque/second+=",
    });
    const returned = acceptCursorPage(
      third,
      cursorPageRequest(third, -1)!,
      "fresh-third",
    );
    expect(returned.starts).toEqual([null, "opaque/second+="]);
    expect(cursorPageRequest(returned, 1)).toEqual({
      index: 2,
      cursor: "fresh-third",
    });
    expect(third.starts).toEqual([null, "opaque/second+=", "old-third"]);
  });

  it("starts a new chain when rereading the first page or refreshing", () => {
    const first = acceptCursorPage(null, undefined, "old-second");
    const second = acceptCursorPage(
      first,
      cursorPageRequest(first, 1)!,
      "old-third",
    );
    expect(cursorPageRequest(second, -1)).toEqual({ index: 0, cursor: null });
    const restarted = acceptCursorPage(
      second,
      cursorPageRequest(second, -1)!,
      "new-second",
    );
    expect(restarted).toEqual({ starts: [null], nextCursor: "new-second" });
    expect(cursorPageRequest(restarted, -1)).toBeNull();
    expect(acceptCursorPage(second, undefined, null)).toEqual({
      starts: [null],
      nextCursor: null,
    });
  });

  it("does not invent a next page or a previous page after invalidation", () => {
    expect(cursorPageRequest(null, -1)).toBeNull();
    expect(cursorPageRequest(null, 1)).toBeNull();
    const single = acceptCursorPage(null, undefined, null);
    expect(cursorPageRequest(single, -1)).toBeNull();
    expect(cursorPageRequest(single, 1)).toBeNull();
    expect(() =>
      acceptCursorPage(null, { index: 1, cursor: "departed" }, null),
    ).toThrow(/current read/);
  });

  it("rejects skipped pages and a replaced continuation address", () => {
    const current = acceptCursorPage(null, undefined, "current-second");
    for (const request of [
      { index: 2, cursor: "current-second" },
      { index: 1, cursor: "retired-second" },
    ])
      expect(() => acceptCursorPage(current, request, null)).toThrow(
        /current read/,
      );
    expect(current).toEqual({ starts: [null], nextCursor: "current-second" });
  });
});
