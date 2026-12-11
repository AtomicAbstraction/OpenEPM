/** Navigation addresses for the current cursor read only. Never retain rows,
 * decode cursors, or carry this chain across read-context invalidation. */
export type CursorPaging = {
  starts: readonly (string | null)[];
  nextCursor: string | null;
};

export type CursorPageRequest = { index: number; cursor: string | null };

export function cursorPageRequest(
  current: CursorPaging | null,
  direction: -1 | 1,
): CursorPageRequest | null {
  if (!current) return null;
  if (direction === 1)
    return current.nextCursor
      ? { index: current.starts.length, cursor: current.nextCursor }
      : null;
  const index = current.starts.length - 2;
  return index >= 0 ? { index, cursor: current.starts[index] } : null;
}

/** Commit only a successful adjacent read. Revisiting the first page uses the
 * normal public first-page request and begins a fresh continuation chain. */
export function acceptCursorPage(
  current: CursorPaging | null,
  request: CursorPageRequest | undefined,
  nextCursor: string | null,
): CursorPaging {
  if (request) {
    const expected = cursorPageRequest(
      current,
      request.index === current?.starts.length ? 1 : -1,
    );
    if (
      !expected ||
      expected.index !== request.index ||
      expected.cursor !== request.cursor
    )
      throw new Error("Page navigation no longer belongs to the current read.");
  }
  return {
    starts:
      request && request.index > 0
        ? [...current!.starts.slice(0, request.index), request.cursor]
        : [null],
    nextCursor,
  };
}
