import { ApiError } from "./api";
import {
  readCsvRecordPage,
  type CsvCorrectionLayout,
  type CsvCorrectionTarget,
} from "./import-source";

/** Attribution only. The caller must first establish the existing declared,
 * first-dispatch pre-write refusal for the original admitted request. */
export function csvRejectionTarget(
  reason: ApiError,
  chunkIndex: number,
  layout: CsvCorrectionLayout,
): CsvCorrectionTarget | undefined {
  const details = reason.details;
  if (
    !details ||
    details.format !== "openepm-source-csv-diagnostics-v1" ||
    details.function !== "facts.source.csv.append" ||
    details.code !== reason.code ||
    details.chunkIndex !== chunkIndex ||
    !Number.isSafeInteger(chunkIndex) ||
    chunkIndex < 0 ||
    chunkIndex >= 1000 ||
    !Number.isSafeInteger(details.rowIndex) ||
    Number(details.rowIndex) < 1 ||
    Number(details.rowIndex) > 500 ||
    Object.keys(details).sort().join(",") !==
      (details.field === undefined
        ? "chunkIndex,code,format,function,rowIndex"
        : "chunkIndex,code,field,format,function,rowIndex")
  )
    return;
  if (details.field !== undefined) {
    if (
      typeof details.field !== "string" ||
      details.field.length > 205 ||
      /[\x00-\x1f\x7f]/.test(details.field)
    )
      return;
    try {
      if (!readCsvRecordPage(layout.header).header.includes(details.field))
        return;
    } catch {
      return;
    }
  }
  const pages = layout.pages.filter((page) => page.chunkIndex === chunkIndex);
  if (!pages.length) return;
  const originalRow = pages[0].firstRow + Number(details.rowIndex) - 1;
  if (
    !pages.some(
      (page) => originalRow >= page.firstRow && originalRow <= page.lastRow,
    )
  )
    return;
  return {
    originalRow,
    ...(typeof details.field === "string" ? { field: details.field } : {}),
  };
}
