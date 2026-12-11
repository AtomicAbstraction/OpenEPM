import { expect, it } from "vitest";
import { read, utils } from "xlsx";
import { createAuditWorkbook } from "./audit-workbook";

it("keeps formula-like, numeric, Unicode and XML-escape names as exact text cells", () => {
  const values = [
    "=1+2",
    "+1+2",
    "-1+2",
    "@SUM(A1)",
    "＝1+2",
    "000123",
    "2026-01-02",
    "_x0041_",
    "_x005F_x0041_",
    "inside\u0001control",
    "A<&>\"'",
    "规划 🧭",
    "Line\nTwo",
  ];
  const rows = [
    ["occurredAt", "actor", "action", "target", "outcome"],
    ...values.map((v) => ["2026-12-04", v, "Grant", v, "Accepted"]),
  ];
  const workbook = read(createAuditWorkbook(rows), {
    type: "array",
    cellNF: true,
  });
  const sheet = workbook.Sheets["Security audit"];
  expect(utils.sheet_to_json(sheet, { header: 1 })).toEqual(rows);
  for (let row = 0; row < rows.length; row++)
    for (let col = 0; col < 5; col++) {
      const cell = sheet[utils.encode_cell({ r: row, c: col })];
      expect(cell.t).toBe("s");
      expect(cell.z).toBe("@");
      expect(cell.f).toBeUndefined();
      expect(cell.l).toBeUndefined();
    }
});

it("refuses oversized audit exports instead of silently truncating them", () => {
  expect(() =>
    createAuditWorkbook(
      Array.from({ length: 10_002 }, () => ["", "", "", "", ""]),
    ),
  ).toThrow(/spreadsheet size/);
  expect(() =>
    createAuditWorkbook([["", "x".repeat(32_768), "", "", ""]]),
  ).toThrow(/spreadsheet size/);
});
