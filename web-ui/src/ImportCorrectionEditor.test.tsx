import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { ImportCorrectionEditor } from "./ImportCorrectionEditor";
import {
  newCsvCorrection,
  prepareCsvSource,
  type CsvCorrectionDraft,
} from "./import-source";

const header = "axis.Account,literalType,value,sourceRef";

async function csvEditor() {
  fireEvent.click(await screen.findByRole("button", { name: "CSV" }));
  return screen.findByLabelText("Rejected and remaining CSV");
}

it("opens prepared source as recognizable records before raw CSV syntax", async () => {
  const source = header + "\nRate,AmountLiteral,17.12500002,forecast-rate";
  const correction = newCsvCorrection(
    (await prepareCsvSource(source, [], "json", () => true, true))
      .correctionLayout!,
    0,
  );
  render(
    <ImportCorrectionEditor
      source={source}
      correction={correction}
      descriptionId="description"
      purpose="source"
      onChange={() => true}
    />,
  );
  const table = await screen.findByRole("table", { name: "Source records" });
  expect(table).toHaveTextContent("Rate");
  expect(table).toHaveTextContent("17.12500002");
});

it("retries the same failed source page without replacing input or changing correction state", async () => {
  const rows = 'A1,TextLiteral,"café\r\n東京",row1\r\n';
  const original = header + "\r\n" + rows;
  const initial = newCsvCorrection(
    (await prepareCsvSource(original, [], "json", () => true, true))
      .correctionLayout!,
    0,
  );
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("Unable to read these source rows."))
    .mockResolvedValue(rows);
  const slice = vi.fn((_start: number, _end: number) => ({ text: read }));
  const retain = vi.fn((_value: CsvCorrectionDraft) => true);
  render(
    <ImportCorrectionEditor
      source={{ slice } as unknown as Blob}
      correction={initial}
      descriptionId="description"
      onChange={retain}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Unable to read these source rows.",
  );
  const retry = screen.getByRole("button", { name: "Retry source rows" });
  retry.focus();
  fireEvent.click(retry);
  const rowsHeading = await screen.findByRole("heading", {
    name: "Rows on this page",
  });
  await waitFor(() => expect(rowsHeading).toHaveFocus());
  const editor = await csvEditor();
  expect(editor).toHaveValue((header + "\n" + rows).replace(/\r\n?/g, "\n"));
  await waitFor(() => expect(editor).toHaveFocus());
  expect(slice.mock.calls).toEqual([
    [initial.layout.pages[0].start, initial.layout.pages[0].end],
    [initial.layout.pages[0].start, initial.layout.pages[0].end],
  ]);
  expect(retain).not.toHaveBeenCalled();
  fireEvent.change(editor, {
    target: {
      value: (editor as HTMLTextAreaElement).value.replace("row1", "corrected"),
    },
  });
  expect(retain.mock.calls.at(-1)?.[0]).toEqual({
    ...initial,
    edits: { 0: header + "\n" + rows.replace("row1", "corrected") },
  });
});

it("retains literal line endings through typing and clipboard replacement instead of storing normalized textarea values", async () => {
  let retained = await draft();
  retained.edits[0] =
    header + '\r\nA500,TextLiteral,"one\r\ntwo\rthree\nfour",row500';
  const original = retained.edits[0];
  render(
    <Editor
      initial={retained}
      retain={(next) => {
        retained = next;
        return true;
      }}
    />,
  );
  const field = (await csvEditor()) as HTMLTextAreaElement;
  expect(field.value).toBe(original.replace(/\r\n?/g, "\n"));
  fireEvent.change(field, {
    target: { value: field.value.replace("row500", "changed") },
  });
  expect(retained.edits[0]).toBe(original.replace("row500", "changed"));
  field.focus();
  field.setSelectionRange(
    field.value.indexOf("two"),
    field.value.indexOf("two") + 3,
  );
  fireEvent.paste(field, {
    clipboardData: { types: ["text/plain"], getData: () => "new\r\npasted" },
  });
  expect(retained.edits[0]).toBe(
    original.replace("row500", "changed").replace("two", "new\r\npasted"),
  );
  expect(field.selectionStart).toBe(field.value.indexOf("pasted") + 6);
  expect(field.selectionEnd).toBe(field.selectionStart);
  const whole = header + '\r\nZ,TextLiteral,"new\r\nvalue",replacement';
  fireEvent.click(
    screen.getByRole("button", { name: "Replace all remaining rows" }),
  );
  const replacement = screen.getByLabelText(
    "Paste replacement CSV",
  ) as HTMLTextAreaElement;
  replacement.focus();
  fireEvent.paste(replacement, {
    clipboardData: { types: ["text/plain"], getData: () => whole },
  });
  expect(retained.replacement).toBe(whole);
});

it("recovers from synchronous source failure and ignores an abandoned retry after switching to retained edits", async () => {
  const initial = await draft();
  initial.edits[1] = header + '\r\nA564,TextLiteral,"unfinished';
  let resolve!: (text: string) => void;
  const pending = new Promise<string>((done) => {
    resolve = done;
  });
  const slice = vi
    .fn()
    .mockImplementationOnce(() => {
      throw new DOMException("Unreadable", "NotReadableError");
    })
    .mockReturnValue({ text: () => pending });
  const retain = vi.fn((_value: CsvCorrectionDraft) => true);
  const file = { slice } as unknown as Blob;
  const view = render(
    <ImportCorrectionEditor
      source={file}
      correction={initial}
      descriptionId="description"
      onChange={retain}
    />,
  );
  const retry = await screen.findByRole("button", {
    name: "Retry source rows",
  });
  await waitFor(() => expect(retry).toHaveFocus());
  fireEvent.click(retry);
  const reading = screen.getByRole("button", { name: "Reading source rows…" });
  expect(reading).toBeDisabled();
  fireEvent.click(reading);
  await waitFor(() => expect(slice).toHaveBeenCalledTimes(2));
  view.rerender(
    <ImportCorrectionEditor
      source={file}
      correction={{ ...initial, page: 1 }}
      descriptionId="description"
      onChange={retain}
    />,
  );
  const editor = screen.getByLabelText("Rejected and remaining CSV");
  expect(editor).toHaveValue(initial.edits[1].replace(/\r\n?/g, "\n"));
  await act(async () => resolve("A500,TextLiteral,obsolete,row500"));
  expect(editor).toHaveValue(initial.edits[1].replace(/\r\n?/g, "\n"));
  expect(slice).toHaveBeenCalledTimes(2);
  expect(retain).not.toHaveBeenCalled();
});

it("keeps the retry available after another failure without moving focus from another task", async () => {
  const initial = await draft();
  let reject!: (error: Error) => void;
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error("first failure"))
    .mockImplementationOnce(
      () =>
        new Promise<string>((_resolve, fail) => {
          reject = fail;
        }),
    );
  render(
    <>
      <button>Other task</button>
      <ImportCorrectionEditor
        source={{ slice: () => ({ text: read }) } as unknown as Blob}
        correction={initial}
        descriptionId="description"
        onChange={() => true}
      />
    </>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry source rows" }),
  );
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  screen.getByRole("button", { name: "Other task" }).focus();
  await act(async () => reject(new Error("still unavailable")));
  expect(
    screen.getByRole("button", { name: "Retry source rows" }),
  ).toBeEnabled();
  expect(screen.getByRole("button", { name: "Other task" })).toHaveFocus();
});
const source = [
  header,
  ...Array.from(
    { length: 650 },
    (_, index) => `A${index},TextLiteral,"café 東京\nline two",row${index}`,
  ),
].join("\r\n");
async function draft() {
  return newCsvCorrection(
    (await prepareCsvSource(source, [], "json", () => true, true))
      .correctionLayout!,
    1,
  );
}
function Editor({
  initial,
  retain = () => true,
}: {
  initial: CsvCorrectionDraft;
  retain?: (value: CsvCorrectionDraft) => boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <p id="error-description">SOURCE_DUPLICATE_COORDINATE</p>
      <ImportCorrectionEditor
        source={source}
        correction={value}
        descriptionId="error-description"
        onChange={(next) => {
          if (!retain(next)) return false;
          setValue(next);
          return true;
        }}
      />
    </>
  );
}

it("keeps incomplete edits on each page, jumps by original rows, and restores the edited selection", async () => {
  let retained = await draft();
  const view = render(
    <Editor
      initial={retained}
      retain={(next) => {
        retained = next;
        return true;
      }}
    />,
  );
  const first = await csvEditor();
  expect((first as HTMLTextAreaElement).value).toContain("A500,TextLiteral");
  expect((first as HTMLTextAreaElement).value).not.toContain(
    "A564,TextLiteral",
  );
  expect(first).toHaveAccessibleDescription(
    /SOURCE_DUPLICATE_COORDINATE.*Original rows 501–564/,
  );
  await waitFor(() => expect(first).toHaveFocus());
  fireEvent.change(first, {
    target: { value: header + '\nA500,TextLiteral,"unfinished' },
  });
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  const second = await csvEditor();
  expect((second as HTMLTextAreaElement).value).toContain("A564,TextLiteral");
  fireEvent.change(second, {
    target: { value: header + "\nA564,TextLiteral,changed,row564" },
  });
  fireEvent.change(screen.getByLabelText("Original row"), {
    target: { value: "500" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Go to row" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Choose an original row from 501 to 650",
  );
  fireEvent.change(screen.getByLabelText("Original row"), {
    target: { value: "501" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Go to row" }));
  expect(await csvEditor()).toHaveValue(
    header + '\nA500,TextLiteral,"unfinished',
  );
  view.unmount();
  render(<Editor initial={structuredClone(retained)} />);
  expect(await csvEditor()).toHaveValue(
    header + '\nA500,TextLiteral,"unfinished',
  );
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(await csvEditor()).toHaveValue(
    header + "\nA564,TextLiteral,changed,row564",
  );
});

it("does not display edits rejected by retention and keeps page edits when switching from whole-remainder replacement", async () => {
  const initial = await draft();
  initial.edits[0] = header + "\nA500,TextLiteral,kept,row500";
  let accept = false;
  const retain = vi.fn((_next: CsvCorrectionDraft) => accept);
  render(<Editor initial={initial} retain={retain} />);
  const editor = await csvEditor();
  fireEvent.change(editor, { target: { value: "not retained" } });
  expect(editor).toHaveValue(initial.edits[0]);
  fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
  expect(editor).toHaveValue(initial.edits[0]);
  accept = true;
  fireEvent.click(
    screen.getByRole("button", { name: "Replace all remaining rows" }),
  );
  fireEvent.change(screen.getByLabelText("Paste replacement CSV"), {
    target: { value: header + "\nR,TextLiteral,replacement,row" },
  });
  expect(retain.mock.calls.at(-1)?.[0]).toMatchObject({
    replacement: header + "\nR,TextLiteral,replacement,row",
  });
  fireEvent.click(screen.getByRole("button", { name: "Use page edits" }));
  expect(await csvEditor()).toHaveValue(initial.edits[0]);
});

it("ignores a stale page read and does not move focus after the user moves elsewhere", async () => {
  const initial = await draft();
  const reads: {
    start: number;
    end: number;
    resolve: (text: string) => void;
  }[] = [];
  const file = {
    slice: (start: number, end: number) => ({
      text: () =>
        new Promise<string>((resolve) => reads.push({ start, end, resolve })),
    }),
  } as unknown as Blob;
  const view = render(
    <>
      <button>Other task</button>
      <ImportCorrectionEditor
        source={file}
        correction={initial}
        descriptionId="description"
        onChange={() => true}
      />
    </>,
  );
  await waitFor(() => expect(reads).toHaveLength(1));
  view.rerender(
    <>
      <button>Other task</button>
      <ImportCorrectionEditor
        source={file}
        correction={{ ...initial, page: 1 }}
        descriptionId="description"
        onChange={() => true}
      />
    </>,
  );
  await waitFor(() => expect(reads).toHaveLength(2));
  expect(reads.map(({ start, end }) => [start, end])).toEqual(
    initial.layout.pages.slice(0, 2).map(({ start, end }) => [start, end]),
  );
  screen.getByRole("button", { name: "Other task" }).focus();
  await act(async () => reads[1].resolve("A564,TextLiteral,current,row564"));
  expect(
    screen.getByRole("table", { name: "Source records" }),
  ).toHaveTextContent("current");
  await act(async () => reads[0].resolve("A500,TextLiteral,stale,row500"));
  expect(
    screen.getByRole("table", { name: "Source records" }),
  ).toHaveTextContent("current");
  expect(screen.getByRole("button", { name: "Other task" })).toHaveFocus();
});

it("opens the rejected original row and disclosed field, then clears attribution only after retaining an edit", async () => {
  const layout = (await prepareCsvSource(source, [], "json", () => true, true))
    .correctionLayout!;
  let retained = newCsvCorrection(layout, 1, {
    originalRow: 565,
    field: "sourceRef",
  });
  let accept = false;
  const view = render(
    <Editor
      initial={retained}
      retain={(next) => {
        if (!accept) return false;
        retained = next;
        return true;
      }}
    />,
  );
  const field = await screen.findByLabelText("Source reference");
  await waitFor(() => expect(field).toHaveFocus());
  expect(field).toBeVisible();
  expect(field).toHaveValue("row564");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(field).toHaveAccessibleDescription(/Original source row 565/);
  fireEvent.change(field, { target: { value: "rejected" } });
  expect(field).toHaveValue("row564");
  expect(retained.target).toEqual({ originalRow: 565, field: "sourceRef" });
  accept = true;
  fireEvent.change(field, { target: { value: "corrected" } });
  expect(retained.target).toBeUndefined();
  expect(field).not.toHaveAttribute("aria-invalid");
  expect(retained.edits[1]).toContain("corrected");
  view.unmount();
  render(<Editor initial={retained} />);
  expect(
    await screen.findByRole("table", { name: "Source records" }),
  ).toBeVisible();
  expect(screen.queryByLabelText("Source reference")).toBeNull();
});

it.each([false, true])(
  "reveals a shared coordinate target while respecting focus moved elsewhere: %s",
  async (moved) => {
    const fullHeader = "axis.Account,axis.Entity,literalType,value,sourceRef";
    const rows = "A,Unknown,AmountLiteral,1,a\nB,Unknown,AmountLiteral,2,b";
    const text = fullHeader + "\n" + rows;
    const layout = (await prepareCsvSource(text, [], "json", () => true, true))
      .correctionLayout!;
    const correction = newCsvCorrection(layout, 0, {
      originalRow: 1,
      field: "axis.Entity",
    });
    let resolve!: (value: string) => void;
    const read = new Promise<string>((done) => {
      resolve = done;
    });
    render(
      <>
        <button>Other task</button>
        <ImportCorrectionEditor
          source={{ slice: () => ({ text: () => read }) } as unknown as Blob}
          correction={correction}
          descriptionId="description"
          onChange={() => true}
        />
      </>,
    );
    if (moved) screen.getByRole("button", { name: "Other task" }).focus();
    await act(async () => resolve(rows));
    const field = await screen.findByLabelText("Entity");
    expect(field).toBeVisible();
    expect(field).toHaveValue("Unknown");
    expect(field).toHaveAttribute("aria-invalid", "true");
    await waitFor(() =>
      expect(
        moved ? screen.getByRole("button", { name: "Other task" }) : field,
      ).toHaveFocus(),
    );
  },
);
