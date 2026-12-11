import type { ReactNode } from "react";

/** A current correction is the workspace; other recovery remains inspectable. */
export function ImportRecovery({
  correcting,
  open,
  summary,
  children,
}: {
  correcting: boolean;
  open: boolean;
  summary: string;
  children: ReactNode;
}) {
  // Keep the same element and child ownership when review clears a refusal.
  // Replacing this wrapper would remount the retained keyboard action.
  return (
    <details
      className={`import-recovery${correcting ? " import-correction-workspace" : ""}`}
      open={correcting || open}
    >
      <summary hidden={correcting}>{summary}</summary>
      {children}
    </details>
  );
}

/** Guidance for a declared input refusal, never a second input validator. */
export function csvCorrectionMessage(code: string): string {
  switch (code) {
    case "SOURCE_CSV_HEADER_INVALID":
      return "Use distinct CSV column names, including axis columns for coordinates and a value column.";
    case "SOURCE_CSV_BYTES_INVALID":
      return "Use a UTF-8 CSV file. Replace the remaining source if its text cannot be read.";
    case "SOURCE_CHUNK_BYTES_LIMIT":
      return "This source section is too large. Reduce oversized values or replace the remaining source.";
    case "SOURCE_COORDINATE_MEMBER_UNAVAILABLE":
      return "A member is missing or inactive. Use an active member ID from this application.";
    case "SOURCE_AMOUNT_INVALID":
      return "Enter a number with at most 20 digits before the decimal point and 8 decimal places.";
    case "SOURCE_DUPLICATE_COORDINATE":
      return "This coordinate appears more than once. Change or remove the repeated row.";
    case "SOURCE_CSV_LITERAL_INVALID":
      return "Set Value type to AmountLiteral, TextLiteral or LineDetailLiteral.";
    case "SOURCE_CSV_ROW_INVALID":
      return "Match each row to the CSV header. Supporting detail must be a JSON array of items.";
    case "SOURCE_CSV_INVALID":
      return "Check CSV quoting and the JSON syntax of supporting-detail values.";
    case "SOURCE_DETAIL_ROW_INVALID":
      return "Check the supporting-detail descriptions and decimal amounts.";
    case "SOURCE_ROW_INVALID":
      return "Check this row’s coordinates, source reference and text values. Text can contain up to 32768 characters, without NUL.";
    default:
      return "Correct the source rows or header, then review the changes. Technical details identify the reported problem.";
  }
}
