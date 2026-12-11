import { expect, it } from "vitest";
import { ApiError } from "./api";
import { newCsvCorrection, prepareCsvSource } from "./import-source";
import { csvRejectionTarget } from "./source-csv-diagnostic";

const header = "axis.Account,literalType,value,sourceRef";
const source = [
  header,
  ...Array.from(
    { length: 650 },
    (_, i) => `A${i},TextLiteral,"first\r\nsecond",r${i}`,
  ),
].join("\r\n");
const details = {
  format: "openepm-source-csv-diagnostics-v1",
  function: "facts.source.csv.append",
  code: "SOURCE_AMOUNT_INVALID",
  chunkIndex: 1,
  rowIndex: 65,
  field: "value",
};

it("maps logical chunk records across accepted rows and editor pages without counting embedded line breaks", async () => {
  const layout = (await prepareCsvSource(source, [], "json", () => true, true))
    .correctionLayout!;
  const target = csvRejectionTarget(
    new ApiError(400, details.code, undefined, false, details),
    1,
    layout,
  );
  expect(target).toEqual({ originalRow: 565, field: "value" });
  const draft = newCsvCorrection(layout, 1, target);
  expect(draft.page).toBe(1);
  expect(draft.layout.pages[draft.page].firstRow).toBe(565);
  expect(draft.target).toEqual(target);
  expect(draft.edits).toEqual({});
});

it("ignores foreign, malformed or unlocatable context and preserves ordinary correction", async () => {
  const layout = (await prepareCsvSource(source, [], "json", () => true, true))
    .correctionLayout!;
  for (const changed of [
    { chunkIndex: 0 },
    { rowIndex: 151 },
    { rowIndex: 0 },
    { rowIndex: 501 },
    { rowIndex: true },
    { rowIndex: 1.5 },
    { field: "axis.Missing" },
    { field: [] },
    { field: "value\n" },
    { code: "OTHER" },
    { function: "facts.source.publish" },
    { value: "private" },
  ]) {
    const error = new ApiError(400, details.code, undefined, false, {
      ...details,
      ...changed,
    });
    expect(csvRejectionTarget(error, 1, layout)).toBeUndefined();
  }
  expect(
    csvRejectionTarget(new ApiError(400, details.code), 1, layout),
  ).toBeUndefined();
  expect(newCsvCorrection(layout, 1).page).toBe(0);
  const { field: _field, ...rowOnly } = details;
  expect(
    csvRejectionTarget(
      new ApiError(400, details.code, undefined, false, rowOnly),
      1,
      layout,
    ),
  ).toEqual({ originalRow: 565 });
});
