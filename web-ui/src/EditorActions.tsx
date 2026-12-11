import type { FocusEvent, ReactNode } from "react";
import "./editor-actions.css";

export function EditorActions({ children }: { children: ReactNode }) {
  return <div className="editor-actions">{children}</div>;
}

// Keep the focused control clear of the scoped footer. Reveal the whole code
// canvas on entry so its moving caret also stays above the action bar.
export function revealEditorFocus(event: FocusEvent<HTMLElement>) {
  const actions = event.currentTarget.querySelector<HTMLElement>(
    ":scope > .editor-actions",
  );
  if (
    !actions ||
    getComputedStyle(actions).position !== "sticky" ||
    actions.contains(event.target)
  )
    return;
  const target =
    event.target.closest<HTMLElement>(".python-rule-editor__canvas") ||
    event.target;
  if (
    event.relatedTarget instanceof Node &&
    target.contains(event.relatedTarget)
  )
    return;
  const field = target.getBoundingClientRect();
  const footer = actions.getBoundingClientRect();
  if (
    field.bottom > footer.top &&
    field.top < footer.bottom &&
    field.right > footer.left &&
    field.left < footer.right
  )
    target.scrollIntoView({ block: "center", inline: "nearest" });
}
