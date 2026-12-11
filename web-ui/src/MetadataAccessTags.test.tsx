import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MetadataAccessTags } from "./MetadataAccessTags";

const tag = (id: string) => ({
  dimension_id: "Entity",
  tag_id: id,
  display_name: `Region ${id}`,
  short_description: "",
  semantic_description: "",
  status: "Active" as const,
});
const common = {
  loading: false,
  catalogueMessage: "",
  disabled: false,
  readOnly: false,
  targetKind: "Member",
};

it("opens an empty editable value with available choices and preserves the user's filter as the catalogue and draft change", () => {
  const onChange = vi.fn();
  function Editor({
    tags,
    loading,
  }: {
    tags: ReturnType<typeof tag>[] | null;
    loading: boolean;
  }) {
    const [value, setValue] = useState("");
    return (
      <MetadataAccessTags
        {...common}
        value={value}
        current=""
        tags={tags}
        loading={loading}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    );
  }
  const { rerender } = render(<Editor tags={null} loading />);
  expect(screen.getByRole("button", { name: "All tags" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    screen.queryByText("No tag choices available."),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(/0 tags shown/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "All tags (0)" }),
  ).not.toBeInTheDocument();
  rerender(<Editor tags={[tag("North"), tag("South")]} loading={false} />);
  expect(
    screen.getByRole("checkbox", { name: "Read tag North" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("checkbox", { name: "Write tag South" }),
  ).not.toBeChecked();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Selected (0)" }));
  rerender(
    <Editor tags={[tag("North"), tag("South"), tag("East")]} loading={false} />,
  );
  expect(screen.getByRole("button", { name: "Selected (0)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "All tags (3)" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Write tag North" }));
  expect(screen.getByRole("button", { name: "All tags (3)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    screen.getByRole("checkbox", { name: "Write tag South" }),
  ).toBeVisible();
  expect(onChange).toHaveBeenCalledExactlyOnceWith("read=;write=North");
});

it("keeps saved assignments visible when a restored draft removes every assignment", () => {
  render(
    <MetadataAccessTags
      {...common}
      value="read=;write="
      current="read=North;write="
      tags={[tag("North"), tag("South")]}
      onChange={vi.fn()}
    />,
  );
  expect(screen.getByRole("button", { name: "Selected (0)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    screen.getByRole("checkbox", { name: "Read tag North" }),
  ).not.toBeChecked();
  expect(screen.getByText("Removed from this draft")).toBeVisible();
  expect(
    screen.queryByRole("checkbox", { name: "Read tag South" }),
  ).not.toBeInTheDocument();
});

it("distinguishes read-only inspection, an unavailable catalogue and a confirmed empty catalogue", () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MetadataAccessTags
      {...common}
      readOnly
      value=""
      current=""
      tags={[tag("North")]}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole("button", { name: "Selected (0)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByText("No access tags are assigned.")).toBeVisible();
  expect(screen.queryByText(/Choose All tags to add/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "All tags (1)" }));
  expect(
    screen.getByRole("checkbox", { name: "Read tag North" }),
  ).toBeDisabled();
  rerender(
    <MetadataAccessTags
      {...common}
      readOnly
      value=""
      current=""
      tags={null}
      catalogueMessage="Tag choices could not be read."
      onChange={onChange}
    />,
  );
  expect(screen.getByText("Tag choices could not be read.")).toBeVisible();
  expect(
    screen.queryByText("No tag choices available."),
  ).not.toBeInTheDocument();
  rerender(
    <MetadataAccessTags
      {...common}
      readOnly
      value=""
      current=""
      tags={[]}
      onChange={onChange}
    />,
  );
  expect(screen.getByText("No tag choices available.")).toBeVisible();
  rerender(
    <MetadataAccessTags
      {...common}
      readOnly
      value="legacy"
      current="legacy"
      tags={[]}
      onChange={onChange}
    />,
  );
  expect(
    screen.getByText(
      "This value cannot be shown as tag choices. The exact Security String is below.",
    ),
  ).toBeVisible();
  expect(screen.getByLabelText("Member Security String")).toHaveAttribute(
    "readonly",
  );
  expect(onChange).not.toHaveBeenCalled();
});

it("preserves an unrepresentable exact draft and never turns one comma-containing tag ID into two assignments", () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <MetadataAccessTags
      {...common}
      value="read=North,North;write="
      current="read=North;write="
      tags={[tag("North"), tag("East,West")]}
      onChange={onChange}
    />,
  );
  expect(screen.getByLabelText("Member Security String")).toHaveValue(
    "read=North,North;write=",
  );
  expect(
    screen.queryByRole("region", { name: "Member access tags" }),
  ).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  rerender(
    <MetadataAccessTags
      {...common}
      value="read=North;write="
      current="read=North;write="
      tags={[tag("North"), tag("East,West")]}
      onChange={onChange}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "All tags (2)" }));
  expect(
    screen.getByRole("checkbox", { name: "Read tag East,West" }),
  ).toBeDisabled();
  expect(
    screen.getByRole("checkbox", { name: "Write tag East,West" }),
  ).toBeDisabled();
  expect(onChange).not.toHaveBeenCalled();
});

it("searches outside the selected subset, reviews additions and removals, and retains keyboard focus after undo removes the last changed row", () => {
  function Editor() {
    const [value, setValue] = useState("read=North;write=");
    return (
      <MetadataAccessTags
        {...common}
        value={value}
        current="read=North;write="
        tags={[tag("North"), tag("South")]}
        onChange={setValue}
      />
    );
  }
  render(<Editor />);
  fireEvent.change(screen.getByLabelText("Find a tag"), {
    target: { value: "South" },
  });
  fireEvent.click(screen.getByRole("checkbox", { name: "Write tag South" }));
  expect(screen.getByLabelText("Member Security String")).toHaveValue(
    "read=North;write=South",
  );
  fireEvent.click(screen.getByRole("button", { name: "Changed (1)" }));
  expect(screen.queryByRole("checkbox", { name: "Read tag North" })).toBeNull();
  const control = screen.getByRole("checkbox", { name: "Write tag South" });
  control.focus();
  fireEvent.click(control);
  expect(
    screen.getByRole("region", { name: "Member access tags" }),
  ).toHaveFocus();
  expect(
    screen.getByText("No tag assignments have changed."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Selected (1)" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Read tag North" }));
  expect(screen.getByText("Removed")).toBeInTheDocument();
  expect(screen.getByLabelText("Member Security String")).toHaveValue(
    "read=;write=",
  );
});

it("bounds visible choices while search includes later pages, and never enables read-only or inactive assignments", () => {
  const tags = Array.from({ length: 101 }, (_, i) =>
    tag(`R${String(i).padStart(3, "0")}`),
  );
  const { rerender } = render(
    <MetadataAccessTags
      {...common}
      value="read=;write="
      current="read=;write="
      tags={tags}
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "All tags (101)" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(100);
  fireEvent.click(screen.getByRole("button", { name: "Next tags" }));
  fireEvent.change(screen.getByLabelText("Find a tag"), {
    target: { value: "R100" },
  });
  expect(screen.getByRole("checkbox", { name: "Read tag R100" })).toBeEnabled();
  rerender(
    <MetadataAccessTags
      {...common}
      readOnly
      value="read=R100;write="
      current="read=R100;write="
      tags={tags}
      onChange={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("checkbox", { name: "Read tag R100" }),
  ).toBeDisabled();
  expect(screen.getByLabelText("Member Security String")).toHaveAttribute(
    "readonly",
  );
  rerender(
    <MetadataAccessTags
      {...common}
      value="read=;write="
      current="read=;write="
      tags={[{ ...tag("R100"), status: "Inactive" }]}
      onChange={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("checkbox", { name: "Read tag R100" }),
  ).toBeDisabled();
});
