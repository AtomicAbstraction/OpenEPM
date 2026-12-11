import { useLayoutEffect, useRef, type RefObject } from "react";
import { csvTextareaOffset, preserveCsvTextareaSource } from "./import-source";

export function ImportTextArea({
  value,
  inputRef,
  descriptionId,
  onChange,
  rows,
  className,
  invalid,
}: {
  value: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  descriptionId: string;
  onChange: (text: string) => boolean;
  rows?: number;
  className?: string;
  invalid?: boolean;
}) {
  const local = useRef<HTMLTextAreaElement>(null);
  const target = inputRef ?? local;
  const pasted = useRef<{ value: string; cursor: number } | null>(null);
  useLayoutEffect(() => {
    const pending = pasted.current;
    if (!pending) return;
    pasted.current = null;
    if (pending.value === value && target.current === document.activeElement)
      target.current?.setSelectionRange(pending.cursor, pending.cursor);
  });
  return (
    <textarea
      ref={target}
      rows={rows}
      className={className}
      value={value}
      aria-describedby={descriptionId}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      onChange={(event) =>
        onChange(preserveCsvTextareaSource(value, event.target.value))
      }
      onPaste={(event) => {
        if (!event.clipboardData.types.includes("text/plain")) return;
        event.preventDefault();
        const input = event.currentTarget;
        const text = event.clipboardData.getData("text/plain");
        const start = input.selectionStart;
        const next =
          value.slice(0, csvTextareaOffset(value, start)) +
          text +
          value.slice(csvTextareaOffset(value, input.selectionEnd));
        if (onChange(next))
          pasted.current = {
            value: next,
            cursor: start + text.replace(/\r\n?/g, "\n").length,
          };
      }}
    />
  );
}
