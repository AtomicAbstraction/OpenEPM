import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { expect, it, vi } from "vitest";
import { ImportSourcePage } from "./ImportSourcePage";

const header =
  "axis.Account,axis.Entity,axis.Value,literalType,value,sourceRef,extra";
const source =
  header +
  '\r\n"Rate",North,Input,AmountLiteral,"17.125000020000000001", ref ,""\r\nNote,North,Input,TextLiteral,"one\r\ntwo\rthree\nfour",row2,tail\r\n';
function Editor({
  initial = source,
  retain = (_next: string) => true,
}: {
  initial?: string;
  retain?: (next: string) => boolean;
}) {
  const [value, setValue] = useState(initial);
  const target = useRef<HTMLElement>(null);
  return (
    <>
      <p id="source-help">Original rows 1–2</p>
      <ImportSourcePage
        value={value}
        rawLabel="Source CSV"
        descriptionId="source-help"
        focusTarget={target}
        onChange={(next) => {
          if (!retain(next)) return false;
          setValue(next);
          return true;
        }}
      />
    </>
  );
}

it("groups shared coordinates, edits an exact field, and returns focus to its record", async () => {
  const retain = vi.fn((_next: string) => true);
  render(<Editor retain={retain} />);
  const shared = screen.getByRole("group", {
    name: "Shared coordinates on this page",
  });
  expect(shared).toHaveTextContent("EntityNorth");
  expect(shared).toHaveTextContent("ValueInput");
  const table = screen.getByRole("table", { name: "Source records" });
  expect(table).toHaveTextContent("17.125000020000000001");
  const edit = screen.getByRole("button", { name: "Edit page row 1" });
  fireEvent.click(edit);
  const account = screen.getByLabelText("Account");
  await waitFor(() => expect(account).toHaveFocus());
  // Group membership must not move a focused field when it becomes shared.
  fireEvent.change(account, { target: { value: "Note" } });
  expect(account).toHaveFocus();
  expect(account).toBeVisible();
  fireEvent.change(screen.getByLabelText("Value", { exact: true }), {
    target: { value: "17.125000010000000001" },
  });
  const expected = source
    .replace('"Rate"', "Note")
    .replace('"17.125000020000000001"', "17.125000010000000001");
  expect(retain.mock.calls.at(-1)?.[0]).toBe(expected);
  expect(screen.getByLabelText("Value member")).not.toBeVisible();
  fireEvent.click(screen.getByText("Other coordinates"));
  expect(screen.getByLabelText("Value member")).toBeVisible();
  fireEvent.click(screen.getByText("Value type and source fields"));
  expect(screen.getByLabelText("Source reference")).toHaveValue(" ref ");
  expect(screen.getByLabelText("extra")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Back to records" }));
  await waitFor(() => expect(edit).toHaveFocus());
  expect(within(table).getByText("17.125000010000000001")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "CSV" }));
  expect(screen.getByLabelText("Source CSV")).toHaveValue(
    expected.replace(/\r\n?/g, "\n"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Records" }));
  expect(retain).toHaveBeenCalledTimes(2);
});

it("preserves field line endings on typing and paste, and rejects unretained changes", async () => {
  let accept = true;
  const retain = vi.fn((_next: string) => accept);
  render(<Editor retain={retain} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit page row 2" }));
  const value = screen.getByLabelText("Value", {
    exact: true,
  }) as HTMLTextAreaElement;
  fireEvent.change(value, {
    target: { value: value.value.replace("four", "four!") },
  });
  expect(retain.mock.calls.at(-1)?.[0]).toBe(source.replace("four", "four!"));
  value.focus();
  value.setSelectionRange(
    value.value.indexOf("two"),
    value.value.indexOf("two") + 3,
  );
  fireEvent.paste(value, {
    clipboardData: {
      types: ["text/plain"],
      getData: () => 'new,"text"\r\npasted',
    },
  });
  expect(retain.mock.calls.at(-1)?.[0]).toBe(
    source.replace("four", "four!").replace("two", 'new,""text""\r\npasted'),
  );
  const retainedDisplay = value.value;
  accept = false;
  fireEvent.change(value, { target: { value: "not retained" } });
  expect(value).toHaveValue(retainedDisplay);
});

it("retains incomplete CSV and allows fixing headers without auto-switching presentation", () => {
  const retain = vi.fn((_next: string) => true);
  render(<Editor initial={"axis.,value\nRate,17"} retain={retain} />);
  const raw = screen.getByLabelText("Source CSV");
  expect(screen.getByRole("button", { name: "Records" })).toBeDisabled();
  fireEvent.change(raw, {
    target: { value: 'axis.Account,value\nRate,"unfinished' },
  });
  expect(screen.getByRole("status")).toHaveTextContent("unterminated");
  fireEvent.change(raw, {
    target: { value: "axis.Account,value\nRate,17.000000000001" },
  });
  expect(raw).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Records" }));
  expect(screen.getByRole("table")).toHaveTextContent("17.000000000001");
  expect(retain).toHaveBeenCalledTimes(2);
});

it("bounds rendered rows after structural insertion and keeps oversized pages in CSV", () => {
  const many =
    header +
    "\n" +
    Array.from(
      { length: 130 },
      (_, i) => `A${i},North,Input,AmountLiteral,0,row${i},`,
    ).join("\n");
  const view = render(<Editor initial={many} />);
  expect(screen.getAllByRole("button", { name: /Edit page row/ })).toHaveLength(
    64,
  );
  fireEvent.click(screen.getByRole("button", { name: "Next page rows" }));
  fireEvent.click(screen.getByRole("button", { name: "Next page rows" }));
  expect(screen.getAllByRole("button", { name: /Edit page row/ })).toHaveLength(
    2,
  );
  expect(
    screen.getByRole("button", { name: "Edit page row 130" }),
  ).toBeVisible();
  view.unmount();
  render(
    <Editor
      initial={
        header + "\nA,North,Input,TextLiteral," + "x".repeat(256 * 1024) + ",r,"
      }
    />,
  );
  expect(screen.getByRole("button", { name: "Records" })).toBeDisabled();
  expect(screen.getByLabelText("Source CSV")).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
});
