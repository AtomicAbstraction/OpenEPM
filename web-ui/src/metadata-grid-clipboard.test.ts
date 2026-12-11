import { describe, expect, it } from "vitest";
import {
  coordinateInMetadataGridRange,
  metadataClipboardDraft,
  metadataGridRange,
  parseMetadataClipboard,
  serializeMetadataClipboard,
} from "./metadata-grid-clipboard";

describe("metadata grid clipboard", () => {
  it("keeps quoted spreadsheet separators inside their original cells", () => {
    expect(
      parseMetadataClipboard(
        '"First\r\nsecond\tcolumn"\t"He said ""Budget"""\r\nnext\tvalue\r\n',
      ),
    ).toEqual([
      ["First\r\nsecond\tcolumn", 'He said "Budget"'],
      ["next", "value"],
    ]);
  });

  it("preserves a rectangular TSV payload and ignores one final line ending", () => {
    expect(parseMetadataClipboard("A\t1\r\nB\t\r\n")).toEqual([
      ["A", "1"],
      ["B", ""],
    ]);
  });

  it("rejects a paste beyond the visible grid bounds", () => {
    expect(() =>
      parseMetadataClipboard(
        Array.from({ length: 51 }, (_, row) => String(row)).join("\n"),
      ),
    ).toThrow("Paste at most 50 rows");
    expect(() =>
      parseMetadataClipboard(Array.from({ length: 21 }, () => "x").join("\t")),
    ).toThrow("20 columns");
  });

  it("roundtrips exact text and trailing blank rows without shifting cells", () => {
    const rows = [
      ['"Budget"', "North\tSouth", "line 1\r\nline 2", ""],
      ['He said "yes"', "財務 🧮", "\r\n\r\n", "  exact  "],
      [""],
    ];
    expect(parseMetadataClipboard(serializeMetadataClipboard(rows))).toEqual(
      rows,
    );
    expect(serializeMetadataClipboard([["A\tB", '"quoted"']])).toBe(
      '"A\tB"\t"""quoted"""\n',
    );
    for (const rows of [[[""]], [[""], [""]], [["A"], [""]], [["\n"]]])
      expect(parseMetadataClipboard(serializeMetadataClipboard(rows))).toEqual(
        rows,
      );
  });

  it.each(["", "\n", "\r", "\r\n", '""'])(
    "retains a single blank cell for %j",
    (text) => {
      expect(parseMetadataClipboard(text)).toEqual([[""]]);
    },
  );

  it("retains interior blank rows, ragged cells and ordinary literal quotes", () => {
    expect(parseMetadataClipboard('A\t\r\n\r\nHe said "yes"\t2"\r\n')).toEqual([
      ["A", ""],
      [""],
      ['He said "yes"', '2"'],
    ]);
  });

  it.each(['"unclosed', '"closed"extra', '"closed" "more"', '"odd""'])(
    "rejects malformed quoted clipboard text %j",
    (text) => {
      expect(() => parseMetadataClipboard(text)).toThrow(/quote/);
    },
  );

  it("counts decoded cells rather than quoted separators and enforces the boundary", () => {
    const cells = Array.from({ length: 50 }, () =>
      Array(20).fill("tabs\tand\nlines"),
    );
    expect(parseMetadataClipboard(serializeMetadataClipboard(cells))).toEqual(
      cells,
    );
    expect(() =>
      parseMetadataClipboard(serializeMetadataClipboard([...cells, ["x"]])),
    ).toThrow("50 rows");
    expect(() =>
      parseMetadataClipboard(
        serializeMetadataClipboard([Array(21).fill("\n")]),
      ),
    ).toThrow("20 columns");
    expect(() => parseMetadataClipboard('"has\u0000null"')).toThrow(
      "unsupported text",
    );
  });

  it("normalizes typed spreadsheet values without accepting member IDs", () => {
    expect(metadataClipboardDraft("Boolean", " TRUE ")).toBe("true");
    expect(metadataClipboardDraft("Boolean", "")).toBe("");
    expect(metadataClipboardDraft("Decimal", " 12.5000 ")).toBe("12.5000");
    expect(metadataClipboardDraft("Text", "  exact text  ")).toBe(
      "  exact text  ",
    );
    expect(() => metadataClipboardDraft("Boolean", "yes")).toThrow("True");
    expect(() => metadataClipboardDraft("MemberReference", "Revenue")).toThrow(
      "member chooser",
    );
  });

  it("normalizes an inclusive rectangle", () => {
    const range = metadataGridRange(
      { row: 4, column: 3 },
      { row: 1, column: 5 },
    );
    expect(range).toEqual({
      firstRow: 1,
      lastRow: 4,
      firstColumn: 3,
      lastColumn: 5,
    });
    expect(coordinateInMetadataGridRange({ row: 2, column: 4 }, range)).toBe(
      true,
    );
    expect(coordinateInMetadataGridRange({ row: 0, column: 4 }, range)).toBe(
      false,
    );
  });
});
