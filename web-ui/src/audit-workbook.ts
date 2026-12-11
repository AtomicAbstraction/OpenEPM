import { utils, write } from "xlsx";

/** Audit values are data: never infer dates, numbers, links or formulas. */
export function createAuditWorkbook(rows: string[][]): ArrayBuffer {
  if (
    rows.length < 1 ||
    rows.length > 10_001 ||
    rows.some(
      (row) =>
        row.length !== 5 ||
        row.some((value) => typeof value !== "string" || value.length > 32_767),
    )
  )
    throw new Error("The audit exceeds the supported spreadsheet size.");
  const sheet = utils.aoa_to_sheet(
    rows.map((row) =>
      row.map((value) => ({
        t: "s",
        z: "@",
        // SheetJS 0.20.3 escapes control characters but not literal SpreadsheetML
        // escape sequences. Encode their leading underscore once to preserve names.
        v: value.replace(/_x(?=[\da-fA-F]{4}_)/g, "_x005F_x"),
      })),
    ),
  );
  sheet["!cols"] = [27, 28, 64, 32, 14].map((wch) => ({ wch }));
  sheet["!autofilter"] = { ref: `A1:E${rows.length}` };
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, sheet, "Security audit");
  return write(workbook, {
    type: "array",
    bookType: "xlsx",
    bookSST: true,
    compression: true,
  });
}
