import { expect, it, vi } from "vitest";
import { csvChunks, prepareCsvSource } from "./import-source";

it("preserves unchanged CRLF, CR and LF text when textarea edits use normalized offsets", async () => {
  const { preserveCsvTextareaSource, csvTextareaOffset } = await import(
    "./import-source"
  );
  const original =
    'axis.Account,literalType,value,sourceRef\r\nA,TextLiteral,"one\r\ntwo\rthree\nfour",row1\r\nB,AmountLiteral,0.00000001,row2\r\n';
  const displayed = original.replace(/\r\n?/g, "\n");
  expect(preserveCsvTextareaSource(original, displayed)).toBe(original);
  expect(
    preserveCsvTextareaSource(original, displayed.replace("row1", "changed")),
  ).toBe(original.replace("row1", "changed"));
  expect(
    preserveCsvTextareaSource(
      original,
      displayed.slice(0, displayed.indexOf("B,AmountLiteral")),
    ),
  ).toBe(original.slice(0, original.indexOf("B,AmountLiteral")));
  const selection = displayed.indexOf("three");
  expect(
    original.slice(
      csvTextareaOffset(original, selection),
      csvTextareaOffset(original, selection + 5),
    ),
  ).toBe("three");
  expect(
    preserveCsvTextareaSource(original, displayed.replace("two", "new\nline")),
  ).toBe(original.replace("two", "new\nline"));
});

it("composes a file replacement in the worker with strict UTF-8 and exact accepted-prefix bytes", async () => {
  const { Blob: NativeBlob } = await vi.importActual<{ Blob: typeof Blob }>(
    "node:buffer",
  );
  const { executeImportSourceWork } = await import("./import-source-work");
  const { newCsvCorrection, sha256 } = await import("./import-source");
  const header = "axis.Account,literalType,value,sourceRef";
  const original = [
    header,
    ...Array.from(
      { length: 525 },
      (_, i) => `A${i},AmountLiteral,0.00000001,row${i}`,
    ),
  ].join("\n");
  const plan = await prepareCsvSource(original, [], "json", () => true, true);
  const correction = newCsvCorrection(plan.correctionLayout!, 1);
  const replacement = header + '\nA500,TextLiteral,"東京\ncafé",replacement';
  vi.stubGlobal("Blob", NativeBlob);
  try {
    const request = {
      kind: "correct" as const,
      source: new NativeBlob([original]),
      nextChunk: 1,
      correction: { ...correction, replacement: new NativeBlob([replacement]) },
      acknowledgedChunkRows: [500],
      encoding: "json" as const,
      maxBytes: 8_000_000,
    };
    const result = await executeImportSourceWork(request);
    if (result.kind !== "correct") throw new Error("wrong operation");
    expect(result.value.text).toBeInstanceOf(NativeBlob);
    const text = await (result.value.text as Blob).text();
    expect(csvChunks(text)).toEqual([plan.chunks[0], replacement]);
    expect(result.value.digest).toBe(await sha256(text));
    expect(result.value.bytes).toBe(new TextEncoder().encode(text).length);
    expect(result.value.summary.types).toEqual([
      ["AmountLiteral", 500],
      ["TextLiteral", 1],
    ]);
    await expect(
      executeImportSourceWork({
        ...request,
        correction: {
          ...correction,
          replacement: new NativeBlob([new Uint8Array([0xff])]),
        },
      }),
    ).rejects.toThrow("invalid UTF-8");
    await expect(
      executeImportSourceWork({
        ...request,
        correction: {
          ...correction,
          edits: { 0: replacement.replace("café", "bad\ud800text") },
        },
      }),
    ).rejects.toThrow("invalid Unicode text");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("maps the original UTF-8 source by parsed records, preserving quotes, embedded newlines, CRLF and trailing blanks", async () => {
  const { Blob: NativeBlob } = await vi.importActual<{ Blob: typeof Blob }>(
    "node:buffer",
  );
  const header = '"axis.Account\ncode",literalType,value,sourceRef';
  const rows = Array.from(
    { length: 525 },
    (_, i) => `A${i},TextLiteral,"café 東京 📈\r\nline ""two""",row${i}`,
  );
  const text = [header, ...rows].join("\r\n") + "\r\n\r\n";
  const plan = await prepareCsvSource(text, [], "json", () => true, true);
  const layout = plan.correctionLayout!;
  expect(layout.header).toBe(header);
  expect(layout.sourceBytes).toBe(new TextEncoder().encode(text).length);
  expect(layout.rowCount).toBe(525);
  expect(plan.chunks).toEqual(csvChunks(text));
  const source = new NativeBlob([text]);
  const pieces = await Promise.all(
    layout.pages.map((page) => source.slice(page.start, page.end).text()),
  );
  expect(pieces.join("\r\n")).toBe(rows.join("\r\n"));
  expect(layout.pages.find((page) => page.chunkIndex === 1)).toMatchObject({
    firstRow: 501,
    lastRow: 525,
  });
  expect(
    layout.pages.every((page) => page.lastRow - page.firstRow + 1 <= 64),
  ).toBe(true);
});

it("resets correction pages at the exact acknowledged and byte-sized upload boundaries", async () => {
  const header = "axis.Account,literalType,value,sourceRef";
  const text = [
    header,
    ...Array.from(
      { length: 520 },
      (_, i) => `A${i},TextLiteral,"${'x""'.repeat(2500)}",row${i}`,
    ),
  ].join("\n");
  const plan = await prepareCsvSource(text, [17], "json", () => true, true);
  expect(plan.rowCounts[0]).toBe(17);
  let first = 1;
  for (const [chunkIndex, count] of plan.rowCounts.entries()) {
    const pages = plan.correctionLayout!.pages.filter(
      (page) => page.chunkIndex === chunkIndex,
    );
    expect(pages[0].firstRow).toBe(first);
    expect(pages.at(-1)!.lastRow).toBe(first + count - 1);
    expect(
      pages.reduce(
        (total, page) => total + page.lastRow - page.firstRow + 1,
        0,
      ),
    ).toBe(count);
    expect(pages.every((page) => page.end - page.start <= 128 * 1024)).toBe(
      true,
    );
    first += count;
  }
  expect(first).toBe(521);
});

it("keeps a single large record whole instead of splitting inside its quoted value", async () => {
  const text =
    'axis.Account,literalType,value,sourceRef\nA,TextLiteral,"' +
    "📈".repeat(32768) +
    '",row0\nB,AmountLiteral,0.00000001,row1';
  const plan = await prepareCsvSource(text, [], "json", () => true, true);
  expect(
    plan.correctionLayout!.pages.map((page) => [page.firstRow, page.lastRow]),
  ).toEqual([
    [1, 1],
    [2, 2],
  ]);
  expect(
    plan.correctionLayout!.pages[0].end - plan.correctionLayout!.pages[0].start,
  ).toBeGreaterThan(128 * 1024);
});

it("composes edits on different source pages while keeping every acknowledged chunk exact", async () => {
  const { composeCsvCorrection, newCsvCorrection } = await import(
    "./import-source"
  );
  const { Blob: NativeBlob } = await vi.importActual<{ Blob: typeof Blob }>(
    "node:buffer",
  );
  const header = "axis.Account,literalType,value,sourceRef";
  const original = [
    header,
    ...Array.from(
      { length: 650 },
      (_, i) =>
        `A${i},AmountLiteral,${i === 500 ? "wrong" : "0.00000001"},row${i}`,
    ),
  ].join("\r\n");
  const source = new NativeBlob([original]);
  const plan = await prepareCsvSource(original, [], "json", () => true, true);
  const correction = newCsvCorrection(plan.correctionLayout!, 1);
  for (const index of [0, 1]) {
    const page = correction.layout.pages[index];
    correction.edits[index] =
      header + "\n" + (await source.slice(page.start, page.end).text());
  }
  correction.edits[0] = correction.edits[0].replace(",wrong,", ",17.12500001,");
  correction.edits[1] = correction.edits[1].replace(
    ",0.00000001,",
    ",-0.00000001,",
  );
  const result = composeCsvCorrection(
    original,
    1,
    correction,
    [500],
    "json",
    8_000_000,
  );
  expect(result.acknowledgedChunkRows).toEqual([500]);
  expect(csvChunks(result.text)[0]).toBe(plan.chunks[0]);
  expect(result.text).toContain("A500,AmountLiteral,17.12500001,row500");
  expect(result.text).toContain("A564,AmountLiteral,-0.00000001,row564");
  expect(result.text).toContain("A649,AmountLiteral,0.00000001,row649");
  expect(result.summary.types).toEqual([["AmountLiteral", 650]]);
  const stale = {
    ...correction,
    layout: {
      ...correction.layout,
      pages: correction.layout.pages.map((page, index) =>
        index ? page : { ...page, end: page.end - 1 },
      ),
    },
  };
  expect(() =>
    composeCsvCorrection(original, 1, stale, [500], "json", 8_000_000),
  ).toThrow("pages are unavailable");
  correction.edits[0] = correction.edits[0].replace(
    "axis.Account",
    "axis.Entity",
  );
  expect(() =>
    composeCsvCorrection(original, 1, correction, [500], "json", 8_000_000),
  ).toThrow("original CSV header");
});

it("preserves global header correction before staging and permits deleting a page without deleting the remaining source", async () => {
  const { composeCsvCorrection, newCsvCorrection } = await import(
    "./import-source"
  );
  const original = [
    "axis.Old,literalType,value,sourceRef",
    ...Array.from(
      { length: 130 },
      (_, i) => `A${i},AmountLiteral,0.00000001,row${i}`,
    ),
  ].join("\n");
  const plan = await prepareCsvSource(original, [], "json", () => true, true);
  const correction = newCsvCorrection(plan.correctionLayout!, 0);
  expect(() =>
    composeCsvCorrection(original, 0, correction, [], "json", 8_000_000),
  ).toThrow("Change the source");
  correction.edits[0] = "axis.Account,literalType,value,sourceRef";
  const result = composeCsvCorrection(
    original,
    0,
    correction,
    [],
    "json",
    8_000_000,
  );
  expect(result.text.split("\n")[0]).toBe(
    "axis.Account,literalType,value,sourceRef",
  );
  expect(result.text).not.toContain("row63");
  expect(result.text).toContain("A64,AmountLiteral,0.00000001,row64");
  expect(result.summary.types).toEqual([["AmountLiteral", 66]]);
  correction.edits[1] = "axis.Account,literalType,value,sourceRef";
  correction.edits[2] = "axis.Account,literalType,value,sourceRef";
  expect(() =>
    composeCsvCorrection(original, 0, correction, [], "json", 8_000_000),
  ).toThrow("at least one data row");
});

it("keeps ordinary CSV correction bounded while using the existing large-source class for a bundle correction", async () => {
  const { composeCsvCorrection, newCsvCorrection } = await import(
    "./import-source"
  );
  const header = "axis.Account,literalType,value,sourceRef";
  const original = [
    header,
    ...Array.from(
      { length: 300 },
      (_, i) => `A${i},TextLiteral,${"z".repeat(30000)},row${i}`,
    ),
  ].join("\n");
  const plan = await prepareCsvSource(original, [], "json", () => true, true);
  const correction = newCsvCorrection(plan.correctionLayout!, 0);
  correction.edits[0] = [
    header,
    "A0,TextLiteral,corrected,row0",
    ...original.split("\n").slice(2, 5),
  ].join("\n");
  expect(() =>
    composeCsvCorrection(original, 0, correction, [], "json", 8_000_000),
  ).toThrow("limited to 8 MB");
  const result = composeCsvCorrection(
    original,
    0,
    correction,
    [],
    "json",
    128 * 1024 * 1024,
  );
  expect(result.bytes).toBeGreaterThan(8_000_000);
  expect(result.text).toContain("A299,TextLiteral,");
  expect(result.summary.types).toEqual([["TextLiteral", 300]]);
});

it("edits exactly one lexical CSV field without changing any other source bytes", async () => {
  const { readCsvRecordPage, editCsvRecordField } = await import(
    "./import-source"
  );
  const source =
    'axis.Account,literalType,value,sourceRef,extra\r\n"東京😀",TextLiteral,"one\r\ntwo\rthree\nfour, ""five""",  ref  ,""\r' +
    'Rate,AmountLiteral,"00017.12500002000000000001",,tail\nZero,AmountLiteral,0,last,\r\n';
  const page = readCsvRecordPage(source);
  expect(page.rows).toEqual([
    ["東京😀", "TextLiteral", 'one\r\ntwo\rthree\nfour, "five"', "  ref  ", ""],
    ["Rate", "AmountLiteral", "00017.12500002000000000001", "", "tail"],
    ["Zero", "AmountLiteral", "0", "last", ""],
  ]);
  const replacements = [
    'new,"quoted"\r\n東京😀',
    "",
    "0.00000001000000000000001",
  ];
  page.rows.forEach((row, r) =>
    row.forEach((value, c) => {
      expect(editCsvRecordField(page, r, c, value)).toBe(source);
      for (const replacement of replacements) {
        const updated = editCsvRecordField(page, r, c, replacement);
        const [start, end] = page.fieldSpans[r][c];
        expect(updated.slice(0, start)).toBe(source.slice(0, start));
        expect(updated.endsWith(source.slice(end))).toBe(true);
        const expected = page.rows.map((entry) => [...entry]);
        expected[r][c] = replacement;
        expect(readCsvRecordPage(updated).rows).toEqual(expected);
      }
    }),
  );
  expect(readCsvRecordPage("axis.Account,value\r\n").rows).toEqual([]);
  for (const [row, column] of [
    [-1, 0],
    [0, -1],
    [99, 0],
    [0, 99],
    [0.1, 1],
    [0, NaN],
  ])
    expect(() => editCsvRecordField(page, row, column, "x")).toThrow(
      "unavailable",
    );
  expect(() => readCsvRecordPage('axis.Account,value\nA,"unfinished')).toThrow(
    "unterminated",
  );
  expect(() => readCsvRecordPage("axis.Account,value\nA,1,extra")).toThrow(
    "same number",
  );
});
