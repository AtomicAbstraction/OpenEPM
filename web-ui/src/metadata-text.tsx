import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useWorkspaceDialog } from "./workspace-interaction";

/** The textarea's visible representation; the stored draft keeps exact text. */
export function textareaText(value: string) {
  return value.replace(/\r\n?/g, "\n");
}

/** Preserve unchanged source spans when the browser normalizes line endings.
 * Newly entered text uses the browser's LF representation. This changes only
 * the contiguous edited span, without rewriting other CR/CRLF line endings.
 */
export function editTextareaText(previous: string, edited: string) {
  const visible = textareaText(previous);
  if (visible === edited) return previous;
  let start = 0;
  while (
    start < visible.length &&
    start < edited.length &&
    visible[start] === edited[start]
  )
    start += 1;
  let end = visible.length;
  let editedEnd = edited.length;
  while (
    end > start &&
    editedEnd > start &&
    visible[end - 1] === edited[editedEnd - 1]
  ) {
    end -= 1;
    editedEnd -= 1;
  }
  const sourceOffset = (offset: number) => {
    let raw = 0;
    for (let position = 0; position < offset; position += 1) {
      if (previous[raw] === "\r" && previous[raw + 1] === "\n") raw += 1;
      raw += 1;
    }
    return raw;
  };
  return (
    previous.slice(0, sourceOffset(start)) +
    edited.slice(start, editedEnd) +
    previous.slice(sourceOffset(end))
  );
}

/** A separate reading surface keeps long values out of the table's edit events. */
function FullTextReader({
  text,
  label,
  origin,
  onClose,
}: {
  text: string;
  label: string;
  origin: HTMLButtonElement | null;
  onClose: () => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState<"none" | "more" | "end">(
    "none",
  );
  const measure = () => {
    const element = content.current;
    if (!element) return;
    setScrollState(
      element.scrollHeight <= element.clientHeight + 1
        ? "none"
        : element.scrollTop + element.clientHeight >= element.scrollHeight - 2
          ? "end"
          : "more",
    );
  };
  const interactionBlocked = useWorkspaceDialog(
    dialog,
    () => {
      content.current?.focus();
      measure();
    },
    origin,
  );
  useLayoutEffect(() => {
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    if (content.current) observer?.observe(content.current);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [origin]);
  return createPortal(
    <dialog
      ref={dialog}
      inert={interactionBlocked || undefined}
      className="metadata-text-reader"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-context`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onCopy={(event) => event.stopPropagation()}
      onCut={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onClose();
        }
        if (event.key === "Tab") {
          const close = event.currentTarget.querySelector("button");
          if (event.shiftKey && document.activeElement === close) {
            event.preventDefault();
            content.current?.focus();
          } else if (
            !event.shiftKey &&
            document.activeElement === content.current
          ) {
            event.preventDefault();
            close?.focus();
          }
        }
      }}
    >
      <header>
        <div>
          <h2 id={`${id}-title`}>Full text</h2>
          <p id={`${id}-context`}>{label}</p>
        </div>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </header>
      <div
        ref={content}
        className="metadata-text-reader-content"
        tabIndex={0}
        role="region"
        aria-label="Text value"
        onScroll={measure}
      >
        {text}
      </div>
      {scrollState !== "none" && (
        <footer>
          {scrollState === "more" ? "Scroll to read more" : "End of text"}
        </footer>
      )}
    </dialog>,
    document.body,
  );
}

/** Compact wrapped text with an explicit, keyboard-accessible full view. */
export function MetadataTextValue({
  text,
  label,
}: {
  text: string;
  label: string;
}) {
  const origin = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ text: string; label: string } | null>(
    null,
  );
  const expanded = open?.text === text && open?.label === label;
  // Withdraw a reader when its source changes; a later return to the old value
  // must not reopen a dismissed or obsolete view.
  useLayoutEffect(() => {
    setOpen(null);
  }, [text, label]);
  const short = text.length <= 40 && !/[\r\n]/.test(text);
  const canExpand = text.length > 80 || text.split(/\r\n|\r|\n/).length > 3;
  return (
    <span
      className={`metadata-text-value${short ? " metadata-text-short" : ""}`}
    >
      <span
        className={`metadata-text-content${canExpand ? " metadata-text-preview" : ""}`}
      >
        {text}
      </span>
      {canExpand && (
        <button
          ref={origin}
          type="button"
          className="metadata-text-toggle"
          aria-haspopup="dialog"
          aria-label={`Read full text: ${label}`}
          onClick={(event) => {
            event.stopPropagation();
            setOpen({ text, label });
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          Read full text
        </button>
      )}
      {expanded && (
        <FullTextReader
          text={text}
          label={label}
          origin={origin.current}
          onClose={() => setOpen(null)}
        />
      )}
    </span>
  );
}
