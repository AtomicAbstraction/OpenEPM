export const METADATA_CLIPBOARD_MAX_ROWS = 50;
export const METADATA_CLIPBOARD_MAX_COLUMNS = 20;
export const METADATA_CLIPBOARD_MAX_CELLS = 1_000;

export type MetadataGridCoordinate = {
  row: number;
  column: number;
};

export type MetadataGridRange = {
  firstRow: number;
  lastRow: number;
  firstColumn: number;
  lastColumn: number;
};

export function metadataGridRange(
  anchor: MetadataGridCoordinate,
  focus: MetadataGridCoordinate,
): MetadataGridRange {
  return {
    firstRow: Math.min(anchor.row, focus.row),
    lastRow: Math.max(anchor.row, focus.row),
    firstColumn: Math.min(anchor.column, focus.column),
    lastColumn: Math.max(anchor.column, focus.column),
  };
}

export function coordinateInMetadataGridRange(
  coordinate: MetadataGridCoordinate,
  range: MetadataGridRange | null,
) {
  return Boolean(
    range &&
      coordinate.row >= range.firstRow &&
      coordinate.row <= range.lastRow &&
      coordinate.column >= range.firstColumn &&
      coordinate.column <= range.lastColumn,
  );
}

/** Serialize spreadsheet cells without turning text separators into new cells.
 *
 * Terminate every row, including the last, so a final blank row survives the
 * parser's single-terminal-line-ending rule.
 */
export function serializeMetadataClipboard(rows: string[][]): string {
  return rows
    .map(
      (row) =>
        row
          .map((value) =>
            /["\t\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value,
          )
          .join("\t") + "\n",
    )
    .join("");
}

/** Parse bounded spreadsheet TSV, preserving text inside quoted cells exactly.
 * Outside quotes, CRLF, CR and LF separate rows. A single terminal line ending
 * adds no extra row; interior blank rows and empty cells retain their clearing
 * meaning. Quotes inside an unquoted value remain literal text.
 */
export function parseMetadataClipboard(text: string): string[][] {
  if (typeof text !== "string" || text.includes("\u0000"))
    throw new Error("The pasted cells contain unsupported text.");
  const rows: string[][] = [];
  let row: string[] = [];
  let fieldStart = 0;
  let pieces: string[] = [];
  let quoted = false;
  let afterQuote = false;
  let cells = 0;
  const pushCell = (end: number) => {
    cells += 1;
    if (
      rows.length >= METADATA_CLIPBOARD_MAX_ROWS ||
      row.length >= METADATA_CLIPBOARD_MAX_COLUMNS ||
      cells > METADATA_CLIPBOARD_MAX_CELLS
    )
      throw new Error(
        `Paste at most ${METADATA_CLIPBOARD_MAX_ROWS} rows, ${METADATA_CLIPBOARD_MAX_COLUMNS} columns and ${METADATA_CLIPBOARD_MAX_CELLS} cells at once.`,
      );
    const tail = text.slice(fieldStart, end);
    row.push(pieces.length ? [...pieces, tail].join("") : tail);
    pieces = [];
    afterQuote = false;
  };
  for (let index = 0; index < text.length; index += 1) {
    const value = text[index];
    if (quoted) {
      if (value === '"') {
        if (text[index + 1] === '"') {
          pieces.push(text.slice(fieldStart, index), '"');
          index += 1;
          fieldStart = index + 1;
        } else {
          pieces.push(text.slice(fieldStart, index));
          fieldStart = index + 1;
          quoted = false;
          afterQuote = true;
        }
      }
      continue;
    }
    if (afterQuote && value !== "\t" && value !== "\r" && value !== "\n")
      throw new Error("A pasted cell has text after its closing quote.");
    if (value === '"' && index === fieldStart && !pieces.length) {
      quoted = true;
      fieldStart = index + 1;
    } else if (value === "\t") {
      pushCell(index);
      fieldStart = index + 1;
    } else if (value === "\r" || value === "\n") {
      pushCell(index);
      if (value === "\r" && text[index + 1] === "\n") index += 1;
      fieldStart = index + 1;
      rows.push(row);
      row = [];
    }
  }
  if (quoted) throw new Error("A pasted cell has an unclosed quote.");
  if (row.length || fieldStart < text.length || afterQuote || !rows.length) {
    pushCell(text.length);
    rows.push(row);
  }
  return rows;
}

export function metadataClipboardDraft(
  valueType: "Text" | "Decimal" | "Boolean" | "MemberReference",
  value: string,
) {
  if (valueType === "MemberReference")
    throw new Error(
      "Use the member chooser for referenced-member columns; pasted identifiers are not supported.",
    );
  if (valueType === "Boolean") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") return "";
    if (normalized === "true") return "true";
    if (normalized === "false") return "false";
    throw new Error('Boolean cells accept only "True", "False" or blank.');
  }
  return valueType === "Decimal" ? value.trim() : value;
}
