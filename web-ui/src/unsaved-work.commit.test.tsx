import { useLayoutEffect } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  resetUnsavedWorkForTests,
  unsavedWorkSnapshot,
  usePreservedDraft,
  useUnsavedWork,
  type UnsavedWorkItem,
} from "./unsaved-work";

afterEach(resetUnsavedWorkForTests);

it.each(["preserved", "ordinary"] as const)(
  "navigation observes the committed %s editor before passive effects",
  async (kind) => {
    const observed: UnsavedWorkItem[][] = [];
    function Preserved({ dirty }: { dirty: boolean }) {
      usePreservedDraft(
        "ws",
        "app",
        "editor",
        "Unsaved model",
        dirty,
        { value: dirty ? "edit" : "saved" },
        () => {},
      );
      return <output>{dirty ? "Editing" : "Saved"}</output>;
    }
    function Ordinary({ dirty }: { dirty: boolean }) {
      useUnsavedWork("model", "Unsaved model", dirty);
      return <output>{dirty ? "Editing" : "Saved"}</output>;
    }
    function Frame({ dirty }: { dirty: boolean }) {
      // Parent commit-time navigation sees the child's committed interface.
      // This deliberately does not wait for a later passive-effect flush.
      useLayoutEffect(() => {
        observed.push(unsavedWorkSnapshot());
      }, [dirty]);
      return kind === "preserved" ? (
        <Preserved dirty={dirty} />
      ) : (
        <Ordinary dirty={dirty} />
      );
    }
    const view = render(<Frame dirty={false} />);
    await act(async () => {});
    view.rerender(<Frame dirty />);
    const edited = observed.at(-1);
    view.rerender(<Frame dirty={false} />);
    const saved = observed.at(-1);
    expect({ edited: edited?.map((item) => item.label), saved }).toEqual({
      edited: ["Unsaved model"],
      saved: [],
    });
  },
);
