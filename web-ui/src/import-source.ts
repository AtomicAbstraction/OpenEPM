// Pure import format, integrity and deterministic chunk contracts. No UI or transport dependencies.
export type PreparedSourceFile = {
  text: string | Blob;
  bytes: number;
  digest: string;
  name: string;
  summary: CsvSourceSummary;
  sourceBundle?: {
    artifactId: string;
    bundleDigest: string;
    manifestDigest: string;
    payloadDigest: string;
    chunkCount: number;
  };
};

export function isExportBundleFile(file: File): boolean {
  return (
    file.name.toLowerCase().endsWith(".json") ||
    file.type === "application/json"
  );
}

export async function readImportFile(
  file: File,
  current: () => boolean = () => true,
): Promise<PreparedSourceFile & { text: string }> {
  const checkCurrent = () => {
    if (!current())
      throw new DOMException("Input preparation was superseded.", "AbortError");
  };
  checkCurrent();
  const isBundle = isExportBundleFile(file);
  const limit = isBundle ? 128 * 1024 * 1024 : 8_000_000;
  if (file.size > limit)
    throw new Error(
      isBundle
        ? "Export bundles are limited to 128 MiB in the browser re-import journey."
        : "CSV files are limited to 8 MB.",
    );
  const sourceBytes = await file.arrayBuffer();
  checkCurrent();
  let original: string;
  try {
    original = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  } catch (reason) {
    if (!(reason instanceof TypeError)) throw reason;
    throw new Error(
      isBundle
        ? "This export bundle contains invalid UTF-8 text. Download it again and choose the new file."
        : "This CSV file contains invalid UTF-8 text. Save it as CSV UTF-8 and choose it again.",
    );
  }
  if (new TextEncoder().encode(original).length > limit)
    throw new Error("The UTF-8 source exceeds the browser import limit.");
  let text = original;
  let sourceBundle: PreparedSourceFile["sourceBundle"];
  if (isBundle) {
    const converted = await exportBundleToCsv(original);
    checkCurrent();
    if (converted.rowCount > 100_000)
      throw new Error("Export bundle exceeds the 100,000-row import limit.");
    text = converted.csv;
    sourceBundle = {
      artifactId: converted.artifactId,
      bundleDigest: converted.bundleDigest,
      manifestDigest: converted.manifestDigest,
      payloadDigest: converted.payloadDigest,
      chunkCount: converted.chunkCount,
    };
  }
  const bytes = new TextEncoder().encode(text).length;
  const { summary } = await prepareCsvSource(text, [], "json", current);
  checkCurrent();
  const digest = await sha256(text);
  checkCurrent();
  return {
    text,
    bytes,
    digest,
    summary,
    sourceBundle,
    name:
      file.name.replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 1000) ||
      "upload.csv",
  };
}

export async function sha256(text: string) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function compareUnicodeCodePoints(left: string, right: string): number {
  // Native export identities use Python's Unicode code-point key ordering.
  // Locale collation and JavaScript's UTF-16 ordering both produce different
  // hashed bytes for valid dimension IDs; neither may define a checksum.
  const a = Array.from(left, (character) => character.codePointAt(0)!);
  const b = Array.from(right, (character) => character.codePointAt(0)!);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => compareUnicodeCodePoints(left, right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function exportBundleToCsv(text: string): Promise<{
  csv: string;
  artifactId: string;
  bundleDigest: string;
  manifestDigest: string;
  payloadDigest: string;
  chunkCount: number;
  rowCount: number;
}> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Export bundle must be valid JSON.");
  }
  if (
    !object(value) ||
    value.contractVersion !== "openepm-export-download-v1" ||
    typeof value.artifactId !== "string" ||
    !/^[0-9a-f]{32}$/.test(value.artifactId) ||
    !object(value.manifest) ||
    !Array.isArray(value.chunks) ||
    !Number.isInteger(value.chunkCount) ||
    value.chunkCount !== value.chunks.length ||
    value.chunks.length < 1
  )
    throw new Error("Export bundle envelope is incomplete or invalid.");
  const artifactId = value.artifactId;
  const manifest = value.manifest;
  const claimedManifestDigest = manifest.manifestDigest;
  const unsignedManifest = { ...manifest };
  delete unsignedManifest.manifestDigest;
  if (
    manifest.contractVersion !== "openepm-complete-export-manifest-v2" ||
    manifest.status !== "complete" ||
    typeof claimedManifestDigest !== "string" ||
    !/^[0-9a-f]{64}$/.test(claimedManifestDigest) ||
    (await sha256(canonicalJson(unsignedManifest))) !== claimedManifestDigest ||
    !Number.isInteger(manifest.pageCount) ||
    !Number.isInteger(manifest.totalRowCount) ||
    !Number.isInteger(manifest.totalRowBytes) ||
    !object(manifest.scope) ||
    typeof manifest.scope.workspaceId !== "string" ||
    typeof manifest.scope.applicationId !== "string" ||
    !Number.isInteger(manifest.snapshotRevision) ||
    !Number.isInteger(manifest.metadataRevision) ||
    !Number.isInteger(manifest.securityRevision) ||
    !Array.isArray(manifest.pages) ||
    manifest.pages.length !== manifest.pageCount ||
    !object(manifest.typeCounts)
  )
    throw new Error("Export bundle manifest is incomplete or invalid.");
  let manifestDigest = "";
  let payloadDigest = "";
  let priorSource = "";
  let expectedPageIndex = 0;
  let expectedChunkIndex = 0;
  let pageRows: unknown[] = [];
  let axes: string[] | null = null;
  const rows: Array<{
    members: Record<string, string>;
    literalType: string;
    value: string;
    sourceRef: string;
  }> = [];
  for (const [ordinal, wrapper] of value.chunks.entries()) {
    if (
      !object(wrapper) ||
      wrapper.artifactId !== artifactId ||
      wrapper.ordinal !== ordinal ||
      wrapper.hasMore !== ordinal < value.chunks.length - 1 ||
      typeof wrapper.manifestDigest !== "string" ||
      typeof wrapper.payloadDigest !== "string" ||
      !/^[0-9a-f]{64}$/.test(wrapper.manifestDigest) ||
      !/^[0-9a-f]{64}$/.test(wrapper.payloadDigest) ||
      !object(wrapper.chunk)
    )
      throw new Error("Export bundle chunk sequence is invalid.");
    manifestDigest ||= wrapper.manifestDigest;
    payloadDigest ||= wrapper.payloadDigest;
    if (
      wrapper.manifestDigest !== manifestDigest ||
      wrapper.payloadDigest !== payloadDigest
    )
      throw new Error("Export bundle identity changes between chunks.");
    const chunk = wrapper.chunk;
    const claimedDigest = chunk.chunkDigest;
    const expectedChunkFields = [
      "artifactId",
      "chunkDigest",
      "chunkIndex",
      "ciphertextRef",
      "contractVersion",
      "finalChunkForPage",
      "firstKey",
      "lastKey",
      "manifestDigest",
      "pageContentDigest",
      "pageEntryDigest",
      "pageIndex",
      "rowBytes",
      "rowCount",
      "rows",
      "typeCounts",
    ];
    if (
      Object.keys(chunk).sort().join("\0") !== expectedChunkFields.join("\0") ||
      chunk.contractVersion !== "openepm-export-payload-v2" ||
      chunk.artifactId !== artifactId ||
      chunk.manifestDigest !== manifestDigest ||
      chunk.pageIndex !== expectedPageIndex ||
      chunk.chunkIndex !== expectedChunkIndex ||
      typeof chunk.finalChunkForPage !== "boolean" ||
      typeof claimedDigest !== "string" ||
      !/^[0-9a-f]{64}$/.test(claimedDigest) ||
      !Array.isArray(chunk.rows) ||
      chunk.rowCount !== chunk.rows.length
    )
      throw new Error("Export bundle payload chunk is invalid.");
    const unsigned = { ...chunk };
    delete unsigned.chunkDigest;
    if ((await sha256(canonicalJson(unsigned))) !== claimedDigest)
      throw new Error("Export bundle payload digest does not match.");
    const rowBytes = new TextEncoder().encode(canonicalJson(chunk.rows)).length;
    const typeCounts = { amount: 0, text: 0, lineDetail: 0 };
    for (const row of chunk.rows) {
      const kind = object(row) && object(row.value) ? row.value.type : null;
      if (kind === "AmountLiteral") typeCounts.amount += 1;
      else if (kind === "TextLiteral") typeCounts.text += 1;
      else if (kind === "LineDetailLiteral") typeCounts.lineDetail += 1;
    }
    const firstKey = chunk.rows.length
      ? String((chunk.rows[0] as Record<string, unknown>).sourceRef).slice(7)
      : null;
    const lastKey = chunk.rows.length
      ? String((chunk.rows.at(-1) as Record<string, unknown>).sourceRef).slice(
          7,
        )
      : null;
    if (
      chunk.rowBytes !== rowBytes ||
      canonicalJson(chunk.typeCounts) !== canonicalJson(typeCounts) ||
      chunk.firstKey !== firstKey ||
      chunk.lastKey !== lastKey
    )
      throw new Error("Export bundle payload completeness check failed.");
    for (const row of chunk.rows) {
      if (
        !object(row) ||
        !object(row.members) ||
        !object(row.value) ||
        typeof row.sourceRef !== "string" ||
        !/^export:[0-9a-f]{64}$/.test(row.sourceRef) ||
        row.sourceRef <= priorSource ||
        Object.keys(row.members).length < 1 ||
        Object.values(row.members).some(
          (member) => typeof member !== "string" || !member,
        )
      )
        throw new Error("Export bundle contains an invalid or unordered row.");
      priorSource = row.sourceRef;
      const rowAxes = Object.keys(row.members).sort();
      axes ||= rowAxes;
      if (rowAxes.join("\0") !== axes.join("\0"))
        throw new Error("Export bundle row dimensions are inconsistent.");
      const literal = row.value;
      let literalValue: string;
      if (
        literal.type === "AmountLiteral" &&
        typeof literal.decimal === "string"
      )
        literalValue = literal.decimal;
      else if (
        literal.type === "TextLiteral" &&
        typeof literal.text === "string"
      )
        literalValue = literal.text;
      else if (
        literal.type === "LineDetailLiteral" &&
        Array.isArray(literal.items) &&
        literal.items.every(
          (item) =>
            object(item) &&
            Object.keys(item).sort().join("\0") === "decimal\0description" &&
            typeof item.description === "string" &&
            typeof item.decimal === "string",
        )
      )
        literalValue = canonicalJson(literal.items);
      else throw new Error("Export bundle contains an unsupported literal.");
      rows.push({
        members: row.members as Record<string, string>,
        literalType: String(literal.type),
        value: literalValue,
        sourceRef: row.sourceRef,
      });
    }
    pageRows.push(...chunk.rows);
    if (chunk.finalChunkForPage) {
      const entry = manifest.pages[expectedPageIndex];
      const firstPageKey = pageRows.length
        ? String((pageRows[0] as Record<string, unknown>).sourceRef).slice(7)
        : null;
      const lastPageKey = pageRows.length
        ? String((pageRows.at(-1) as Record<string, unknown>).sourceRef).slice(
            7,
          )
        : null;
      if (
        !object(entry) ||
        entry.pageIndex !== expectedPageIndex ||
        entry.hasMore !== expectedPageIndex < manifest.pages.length - 1 ||
        entry.contentDigest !== chunk.pageContentDigest ||
        (await sha256(canonicalJson(entry))) !== chunk.pageEntryDigest ||
        entry.rowCount !== pageRows.length ||
        entry.firstKey !== firstPageKey ||
        entry.lastKey !== lastPageKey ||
        entry.rowBytes !==
          new TextEncoder().encode(canonicalJson(pageRows)).length ||
        canonicalJson(entry.typeCounts) !==
          canonicalJson(
            pageRows.reduce<{
              amount: number;
              text: number;
              lineDetail: number;
            }>(
              (counts, item) => {
                const kind =
                  object(item) && object(item.value) ? item.value.type : null;
                if (kind === "AmountLiteral") counts.amount += 1;
                else if (kind === "TextLiteral") counts.text += 1;
                else if (kind === "LineDetailLiteral") counts.lineDetail += 1;
                return counts;
              },
              { amount: 0, text: 0, lineDetail: 0 },
            ),
          )
      )
        throw new Error("Export bundle page does not match its manifest.");
      pageRows = [];
      expectedPageIndex += 1;
      expectedChunkIndex = 0;
    } else expectedChunkIndex += 1;
  }
  if (expectedChunkIndex !== 0)
    throw new Error("Export bundle ends before its final page chunk.");
  const observedTypeCounts = { amount: 0, text: 0, lineDetail: 0 };
  for (const row of rows) {
    if (row.literalType === "AmountLiteral") observedTypeCounts.amount += 1;
    else if (row.literalType === "TextLiteral") observedTypeCounts.text += 1;
    else observedTypeCounts.lineDetail += 1;
  }
  if (
    manifest.manifestDigest !== manifestDigest ||
    manifest.pageCount !== expectedPageIndex ||
    manifest.totalRowCount !== rows.length ||
    manifest.totalRowBytes !==
      manifest.pages.reduce(
        (total: number, page: unknown) =>
          total +
          (object(page) && Number.isInteger(page.rowBytes)
            ? Number(page.rowBytes)
            : Number.NaN),
        0,
      ) ||
    canonicalJson(manifest.typeCounts) !== canonicalJson(observedTypeCounts)
  )
    throw new Error("Export bundle does not match its complete manifest.");
  const reconstructedPayload = {
    contractVersion: "openepm-export-payload-v2",
    status: "complete",
    artifactId,
    manifestDigest,
    scope: manifest.scope,
    snapshotRevision: manifest.snapshotRevision,
    metadataRevision: manifest.metadataRevision,
    securityRevision: manifest.securityRevision,
    chunkCount: value.chunks.length,
    rowCount: rows.length,
    rowBytes: manifest.totalRowBytes,
    typeCounts: observedTypeCounts,
    chunks: value.chunks.map(
      (wrapper) => (wrapper as Record<string, unknown>).chunk,
    ),
  };
  if ((await sha256(canonicalJson(reconstructedPayload))) !== payloadDigest)
    throw new Error("Export bundle aggregate payload digest does not match.");
  if (!axes || !rows.length)
    throw new Error("Export bundle contains no re-importable rows.");
  const header = [
    ...axes.map((axis) => `axis.${axis}`),
    "literalType",
    "value",
    "sourceRef",
  ];
  const csv = [
    header.map(encodeCsvCell).join(","),
    ...rows.map((row) =>
      [
        ...axes!.map((axis) => row.members[axis]),
        row.literalType,
        row.value,
        row.sourceRef,
      ]
        .map(encodeCsvCell)
        .join(","),
    ),
  ].join("\n");
  return {
    csv,
    artifactId,
    bundleDigest: await sha256(text),
    manifestDigest,
    payloadDigest,
    chunkCount: value.chunks.length,
    rowCount: rows.length,
  };
}

const MAX_CSV_ROWS_PER_CHUNK = 500;
const MAX_CSV_CHUNK_BYTES = 4_000_000;
export type CsvChunkEncoding = "raw" | "json";

export function exampleImportCsv(dimensions: string[]): string {
  const header = [
    ...dimensions.map((dimension) => `axis.${dimension}`),
    "literalType",
    "value",
    "sourceRef",
  ]
    .map(encodeCsvCell)
    .join(",");
  const examples = [
    ["AmountLiteral", "100.00000000", "example-amount"],
    ["AmountLiteral", "0.00000000", "example-zero"],
    ["TextLiteral", "", "example-empty-text"],
  ];
  return [
    header,
    ...examples.map(([kind, value, source], index) =>
      [
        ...dimensions.map(() => `ExampleMember${index + 1}`),
        kind,
        value,
        source,
      ]
        .map((cell) => (cell === "" ? '\"\"' : encodeCsvCell(cell)))
        .join(","),
    ),
  ].join("\n");
}

function encodeCsvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function encodeCsvRecord(record: string[]): string {
  return record.map(encodeCsvCell).join(",");
}

export type CsvSourceSummary = {
  dimensions: string[];
  types: [string, number][];
};
export type CsvCorrectionPage = {
  chunkIndex: number;
  firstRow: number;
  lastRow: number;
  start: number;
  end: number;
};
export type CsvCorrectionLayout = {
  header: string;
  sourceBytes: number;
  rowCount: number;
  pages: CsvCorrectionPage[];
};
export type CsvCorrectionTarget = { originalRow: number; field?: string };
export type CsvCorrectionDraft = {
  target?: CsvCorrectionTarget;
  layout: CsvCorrectionLayout;
  page: number;
  edits: Record<string, string>;
  replacement?: string | Blob;
};

/** Textarea offsets count LF even when source fields contain CRLF or CR.
 * Preserve unchanged source characters; normalize only the displayed view. */
export function csvTextareaOffset(
  source: string,
  displayedOffset: number,
): number {
  let raw = 0;
  for (
    let displayed = 0;
    displayed < displayedOffset && raw < source.length;
    displayed++
  ) {
    if (source[raw] === "\r" && source[raw + 1] === "\n") raw++;
    raw++;
  }
  return raw;
}

export function preserveCsvTextareaSource(
  source: string,
  displayed: string,
): string {
  const previous = source.replace(/\r\n?/g, "\n");
  if (previous === displayed) return source;
  let start = 0;
  while (
    start < previous.length &&
    start < displayed.length &&
    previous[start] === displayed[start]
  )
    start++;
  let remaining = 0;
  while (
    remaining < previous.length - start &&
    remaining < displayed.length - start &&
    previous[previous.length - remaining - 1] ===
      displayed[displayed.length - remaining - 1]
  )
    remaining++;
  return (
    source.slice(0, csvTextareaOffset(source, start)) +
    displayed.slice(start, displayed.length - remaining) +
    source.slice(csvTextareaOffset(source, previous.length - remaining))
  );
}
export type CsvSourcePlan = {
  chunks: string[];
  rowCounts: number[];
  summary: CsvSourceSummary;
  correctionLayout?: CsvCorrectionLayout;
};

function finishCsvWork<T>(work: Generator<void, T>): T {
  for (;;) {
    const next = work.next();
    if (next.done) return next.value;
  }
}

function* csvRecordsSteps(
  text: string,
  spans?: [number, number][],
  allowHeaderOnly = false,
  fieldSpans?: [number, number][][],
): Generator<void, string[][]> {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let afterQuote = false;
  let nextYield = 32768;
  let recordStart = 0;
  let fieldStart = 0;
  let recordFields: [number, number][] | undefined = fieldSpans
    ? []
    : undefined;
  const pushField = (end: number, nextStart: number) => {
    recordFields?.push([fieldStart, end]);
    fieldStart = nextStart;
    record.push(field);
    field = "";
    afterQuote = false;
  };
  const pushRecord = (end: number, nextStart: number) => {
    spans?.push([recordStart, end]);
    recordStart = nextStart;
    pushField(end, nextStart);
    if (recordFields) fieldSpans!.push(recordFields);
    recordFields = fieldSpans ? [] : undefined;
    records.push(record);
    record = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    if (index >= nextYield) {
      yield;
      nextYield = index + 32768;
    }
    const value = text[index];
    if (quoted) {
      if (value === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else field += value;
      continue;
    }
    if (afterQuote && value !== "," && value !== "\n" && value !== "\r")
      throw new Error("CSV has characters after a closing quote.");
    if (value === '"') {
      if (field) throw new Error("CSV quote must begin a field.");
      quoted = true;
    } else if (value === ",") {
      pushField(index, index + 1);
    } else if (value === "\n" || value === "\r") {
      const end = index;
      if (value === "\r" && text[index + 1] === "\n") index += 1;
      pushRecord(end, index + 1);
    } else field += value;
  }
  if (quoted) throw new Error("CSV has an unterminated quoted field.");
  if (field || record.length) pushRecord(text.length, text.length);
  while (records.length && records.at(-1)?.every((value) => value === "")) {
    records.pop();
    spans?.pop();
    fieldSpans?.pop();
  }
  if (records.length < (allowHeaderOnly ? 1 : 2))
    throw new Error("CSV needs a header and at least one data row.");
  const [header, ...rows] = records;
  if (rows.some((row) => row.length !== header.length))
    throw new Error(
      "Every CSV row must have the same number of columns as the header.",
    );
  return records;
}

function parseCsvRecords(text: string): string[][] {
  return finishCsvWork(csvRecordsSteps(text));
}

export type CsvRecordPage = {
  source: string;
  header: string[];
  rows: string[][];
  fieldSpans: [number, number][][];
};

/** The same strict parser supplies display values and their exact source spans. */
export function readCsvRecordPage(source: string): CsvRecordPage {
  const spans: [number, number][][] = [];
  const [header, ...rows] = finishCsvWork(
    csvRecordsSteps(source, undefined, true, spans),
  );
  return { source, header, rows, fieldSpans: spans.slice(1) };
}

/** Change one field without reserializing other values, quoting or separators. */
export function editCsvRecordField(
  page: CsvRecordPage,
  row: number,
  column: number,
  value: string,
): string {
  if (
    !Number.isSafeInteger(row) ||
    !Number.isSafeInteger(column) ||
    row < 0 ||
    column < 0 ||
    !page.fieldSpans[row]?.[column]
  )
    throw new Error("The source field is unavailable.");
  if (page.rows[row][column] === value) return page.source;
  const [start, end] = page.fieldSpans[row][column];
  return (
    page.source.slice(0, start) + encodeCsvCell(value) + page.source.slice(end)
  );
}

export function csvRowCount(text: string): number {
  return parseCsvRecords(text).length - 1;
}

export function csvChunks(text: string): string[] {
  return finishCsvWork(csvSourceSteps(text)).chunks;
}

function* planCsvChunksSteps(
  header: string[],
  rows: string[][],
  encoding: CsvChunkEncoding,
): Generator<void, { chunks: string[]; rowCounts: number[] }> {
  const encoder = new TextEncoder();
  const lineBytes = (line: string) =>
    encoding === "raw"
      ? encoder.encode(line).length
      : encoder.encode(JSON.stringify(line)).length - 2;
  const separatorBytes = encoding === "raw" ? 1 : 2;
  const headerLine = encodeCsvRecord(header);
  // Leave room for the program and its recovery reference outside the CSV string.
  const headerBytes = lineBytes(headerLine);
  const chunks: string[] = [];
  const rowCounts: number[] = [];
  let current: string[] = [];
  let currentBytes = headerBytes;
  for (const [index, row] of rows.entries()) {
    if (index % 128 === 0) yield;
    const encoded = encodeCsvRecord(row);
    const rowBytes = separatorBytes + lineBytes(encoded);
    if (headerBytes + rowBytes > MAX_CSV_CHUNK_BYTES)
      throw new Error(
        "A single CSV record is too large for the bounded upload envelope.",
      );
    if (
      current.length &&
      (current.length >= MAX_CSV_ROWS_PER_CHUNK ||
        currentBytes + rowBytes > MAX_CSV_CHUNK_BYTES)
    ) {
      chunks.push([headerLine, ...current].join("\n"));
      rowCounts.push(current.length);
      current = [];
      currentBytes = headerBytes;
    }
    current.push(encoded);
    currentBytes += rowBytes;
  }
  if (current.length) {
    chunks.push([headerLine, ...current].join("\n"));
    rowCounts.push(current.length);
  }
  return { chunks, rowCounts };
}

/** Retain the acknowledged prefix exactly; only unsubmitted rows may change. */
export function correctedCsvRemainder(
  original: string,
  nextChunk: number,
  correction: string,
  acknowledgedChunkRows?: number[],
  encoding: CsvChunkEncoding = "json",
): { text: string; acknowledgedChunkRows: number[] } {
  const [header, ...rows] = parseCsvRecords(original);
  const plan = finishCsvWork(
    csvPlanRecordsSteps(header, rows, acknowledgedChunkRows, encoding),
  );
  validateCorrectionBoundary(plan, nextChunk, acknowledgedChunkRows);
  const [correctedHeader, ...remaining] = parseCsvRecords(correction);
  const corrected = correctCsvRecords(
    header,
    rows,
    plan,
    nextChunk,
    correctedHeader,
    remaining,
    acknowledgedChunkRows,
    8_000_000,
  );
  return {
    text: corrected.text,
    acknowledgedChunkRows: corrected.acknowledgedChunkRows,
  };
}

function sameRecord(left: string[], right: string[]) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}
function validateCorrectionBoundary(
  plan: CsvSourcePlan,
  nextChunk: number,
  acknowledgedChunkRows: number[] | undefined,
) {
  if (
    !Number.isSafeInteger(nextChunk) ||
    nextChunk < 0 ||
    nextChunk >= plan.chunks.length ||
    (acknowledgedChunkRows !== undefined &&
      acknowledgedChunkRows.length !== nextChunk)
  )
    throw new Error("The original CSV correction boundary is unavailable.");
}
function correctCsvRecords(
  header: string[],
  rows: string[][],
  plan: CsvSourcePlan,
  nextChunk: number,
  correctedHeader: string[],
  remaining: string[][],
  acknowledgedChunkRows: number[] | undefined,
  maxBytes: number,
) {
  if (maxBytes !== 8_000_000 && maxBytes !== 128 * 1024 * 1024)
    throw new Error("The source correction size class is unavailable.");
  validateCorrectionBoundary(plan, nextChunk, acknowledgedChunkRows);
  if (nextChunk > 0 && !sameRecord(header, correctedHeader))
    throw new Error("Keep the original CSV header and coordinate columns.");
  if (!remaining.length)
    throw new Error("CSV needs a header and at least one data row.");
  const boundaries = plan.rowCounts.slice(0, nextChunk);
  const prefixCount = boundaries.reduce((total, count) => total + count, 0);
  const correctedRows = [...rows.slice(0, prefixCount), ...remaining];
  if (correctedRows.length > 100_000)
    throw new Error("Corrected CSV exceeds the 100,000-row import limit.");
  if (correctedRows.some((row) => row.length !== correctedHeader.length))
    throw new Error(
      "Every CSV row must have the same number of columns as the header.",
    );
  const text = [correctedHeader, ...correctedRows]
    .map(encodeCsvRecord)
    .join("\n");
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > maxBytes)
    throw new Error(
      maxBytes === 8_000_000
        ? "Corrected UTF-8 CSV content is limited to 8 MB."
        : "Corrected export-bundle content is limited to 128 MiB.",
    );
  const revised = finishCsvWork(
    csvPlanRecordsSteps(correctedHeader, correctedRows, boundaries),
  );
  if (
    plan.chunks
      .slice(0, nextChunk)
      .some((chunk, index) => revised.chunks[index] !== chunk)
  )
    throw new Error("Correction must preserve every acknowledged CSV chunk.");
  if (
    sameRecord(header, correctedHeader) &&
    rows.length === correctedRows.length &&
    rows.every((row, index) => sameRecord(row, correctedRows[index]))
  )
    throw new Error("Change the source before preparing a new request.");
  return {
    text,
    bytes,
    acknowledgedChunkRows: boundaries,
    summary: revised.summary,
  };
}

export function newCsvCorrection(
  layout: CsvCorrectionLayout,
  nextChunk: number,
  target?: CsvCorrectionTarget,
): CsvCorrectionDraft {
  const pages = layout.pages.filter((page) => page.chunkIndex >= nextChunk);
  if (!pages.length || pages[0].chunkIndex !== nextChunk)
    throw new Error("The original CSV correction boundary is unavailable.");
  const selected =
    target && Number.isSafeInteger(target.originalRow)
      ? pages.findIndex(
          (page) =>
            page.chunkIndex === nextChunk &&
            target.originalRow >= page.firstRow &&
            target.originalRow <= page.lastRow,
        )
      : -1;
  return {
    layout: { ...layout, pages },
    page: Math.max(0, selected),
    edits: {},
    ...(selected >= 0 ? { target } : {}),
  };
}

/** Worker composition shares the staging parser and preserves the accepted
 * prefix by construction, then checks its exact encoded chunks again. */
export function composeCsvCorrection(
  original: string,
  nextChunk: number,
  correction: CsvCorrectionDraft,
  acknowledgedChunkRows: number[] | undefined,
  encoding: CsvChunkEncoding,
  maxBytes: number,
) {
  const spans: [number, number][] = [];
  const [header, ...rows] = finishCsvWork(csvRecordsSteps(original, spans));
  const plan = finishCsvWork(
    csvPlanRecordsSteps(header, rows, acknowledgedChunkRows, encoding),
  );
  validateCorrectionBoundary(plan, nextChunk, acknowledgedChunkRows);
  const layout = finishCsvWork(
    csvCorrectionLayoutSteps(original, spans, plan.rowCounts),
  );
  const expected = newCsvCorrection(layout, nextChunk).layout;
  if (
    canonicalJson(expected) !== canonicalJson(correction.layout) ||
    !Number.isSafeInteger(correction.page) ||
    correction.page < 0 ||
    correction.page >= expected.pages.length
  )
    throw new Error("The original CSV correction pages are unavailable.");
  if (correction.replacement !== undefined) {
    if (typeof correction.replacement !== "string")
      throw new Error("The replacement CSV has not been read.");
    const [correctedHeader, ...remaining] = parseCsvRecords(
      correction.replacement,
    );
    return correctCsvRecords(
      header,
      rows,
      plan,
      nextChunk,
      correctedHeader,
      remaining,
      acknowledgedChunkRows,
      maxBytes,
    );
  }
  const edited = new Map<number, string[][]>();
  for (const [key, text] of Object.entries(correction.edits)) {
    const index = Number(key);
    if (
      !/^(0|[1-9][0-9]*)$/.test(key) ||
      !Number.isSafeInteger(index) ||
      index >= expected.pages.length ||
      typeof text !== "string"
    )
      throw new Error("The original CSV correction page is unavailable.");
    edited.set(index, finishCsvWork(csvRecordsSteps(text, undefined, true)));
  }
  const correctedHeader = edited.get(0)?.[0] ?? header;
  const remaining: string[][] = [];
  for (const [index, page] of expected.pages.entries()) {
    const changed = edited.get(index);
    if (
      changed &&
      !sameRecord(changed[0], correctedHeader) &&
      !sameRecord(changed[0], header)
    )
      throw new Error(
        "Use one consistent CSV header across the corrected pages.",
      );
    for (const row of changed
      ? changed.slice(1)
      : rows.slice(page.firstRow - 1, page.lastRow))
      remaining.push(row);
  }
  return correctCsvRecords(
    header,
    rows,
    plan,
    nextChunk,
    correctedHeader,
    remaining,
    acknowledgedChunkRows,
    maxBytes,
  );
}

export function stagingCsvChunks(
  text: string,
  acknowledgedChunkRows: number[] = [],
  encoding: CsvChunkEncoding = "json",
): string[] {
  return finishCsvWork(csvSourceSteps(text, acknowledgedChunkRows, encoding))
    .chunks;
}

function* csvSourceSteps(
  text: string,
  acknowledgedChunkRows: number[] = [],
  encoding: CsvChunkEncoding = "json",
  includeCorrectionLayout = false,
): Generator<void, CsvSourcePlan> {
  const spans: [number, number][] | undefined = includeCorrectionLayout
    ? []
    : undefined;
  const [header, ...rows] = yield* csvRecordsSteps(text, spans);
  const plan = yield* csvPlanRecordsSteps(
    header,
    rows,
    acknowledgedChunkRows,
    encoding,
  );
  if (spans)
    plan.correctionLayout = yield* csvCorrectionLayoutSteps(
      text,
      spans,
      plan.rowCounts,
    );
  return plan;
}

function* csvPlanRecordsSteps(
  header: string[],
  rows: string[][],
  acknowledgedChunkRows: number[] = [],
  encoding: CsvChunkEncoding = "json",
): Generator<void, CsvSourcePlan> {
  const typeColumn = header.indexOf("literalType");
  const types = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    if (index % 128 === 0) yield;
    const kind = row[typeColumn] || "Missing type";
    types.set(kind, (types.get(kind) || 0) + 1);
  }
  let offset = 0;
  const chunks: string[] = [];
  const rowCounts: number[] = [];
  for (const count of acknowledgedChunkRows) {
    yield;
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > MAX_CSV_ROWS_PER_CHUNK ||
      offset + count > rows.length
    )
      throw new Error("The acknowledged CSV chunk boundaries are unavailable.");
    const chunk = [header, ...rows.slice(offset, offset + count)]
      .map(encodeCsvRecord)
      .join("\n");
    if (new TextEncoder().encode(chunk).length > MAX_CSV_CHUNK_BYTES)
      throw new Error(
        "An acknowledged CSV chunk exceeds the original upload bound.",
      );
    chunks.push(chunk);
    rowCounts.push(count);
    offset += count;
  }
  if (offset < rows.length) {
    const remaining = yield* planCsvChunksSteps(
      header,
      rows.slice(offset),
      encoding,
    );
    chunks.push(...remaining.chunks);
    rowCounts.push(...remaining.rowCounts);
  }
  return {
    chunks,
    rowCounts,
    summary: {
      dimensions: header
        .filter((name) => name.startsWith("axis."))
        .map((name) => name.slice(5)),
      types: [...types.entries()],
    },
  };
}

/** Byte ranges come from the same parser as staging, not newline splitting.
 * Page boundaries never cross an upload boundary, so a rejected upload opens
 * at an exact source row even when preceding uploads used byte-based sizing. */
function* csvCorrectionLayoutSteps(
  text: string,
  spans: [number, number][],
  chunkRows: number[],
): Generator<void, CsvCorrectionLayout> {
  const encoder = new TextEncoder();
  const header = text.slice(...spans[0]);
  let previousCharacter = spans[0][1];
  let previousByte = encoder.encode(header).length;
  let chunkIndex = 0;
  let chunkEnd = chunkRows[0];
  let page: CsvCorrectionPage | null = null;
  const pages: CsvCorrectionPage[] = [];
  for (let index = 1; index < spans.length; index++) {
    if (index % 128 === 0) yield;
    const [start, end] = spans[index];
    // Only record separators occur between parser spans. Encode them explicitly
    // so CRLF and any future parser change cannot corrupt a byte offset.
    const startByte =
      previousByte +
      encoder.encode(text.slice(previousCharacter, start)).length;
    const endByte = startByte + encoder.encode(text.slice(start, end)).length;
    if (index - 1 === chunkEnd) {
      chunkIndex++;
      chunkEnd += chunkRows[chunkIndex];
    }
    if (
      page &&
      (page.chunkIndex !== chunkIndex ||
        index - page.firstRow >= 64 ||
        endByte - page.start > 128 * 1024)
    ) {
      pages.push(page);
      page = null;
    }
    if (!page)
      page = {
        chunkIndex,
        firstRow: index,
        lastRow: index,
        start: startByte,
        end: endByte,
      };
    else {
      page.lastRow = index;
      page.end = endByte;
    }
    previousCharacter = end;
    previousByte = endByte;
  }
  if (page) pages.push(page);
  return {
    header,
    sourceBytes:
      previousByte + encoder.encode(text.slice(previousCharacter)).length,
    rowCount: spans.length - 1,
    pages,
  };
}

/** One parser and chunk planner serve synchronous recovery helpers and UI work. */
export async function prepareCsvSource(
  text: string,
  acknowledgedChunkRows: number[] = [],
  encoding: CsvChunkEncoding = "json",
  current: () => boolean = () => true,
  includeCorrectionLayout = false,
): Promise<CsvSourcePlan> {
  const work = csvSourceSteps(
    text,
    acknowledgedChunkRows,
    encoding,
    includeCorrectionLayout,
  );
  let deadline = performance.now() + 8;
  for (;;) {
    if (!current())
      throw new DOMException("Input preparation was superseded.", "AbortError");
    const next = work.next();
    if (next.done) return next.value;
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      deadline = performance.now() + 8;
    }
  }
}

export function csvRemainder(chunks: string[], nextChunk: number): string {
  const remaining = chunks
    .slice(nextChunk)
    .flatMap((chunk, index) => parseCsvRecords(chunk).slice(index ? 1 : 0));
  return remaining.map(encodeCsvRecord).join("\n");
}
