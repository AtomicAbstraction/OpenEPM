import { useId, type ComponentPropsWithRef } from "react";
import { metadataTextProblem } from "./metadata-create";
import { editTextareaText, textareaText } from "./metadata-text";
import "./metadata-creation.css";

type TextValueProps = {
  value: string;
  limit: number;
  "aria-label": string;
  onValueChange: (value: string) => void;
};
type InputProps = Omit<
  ComponentPropsWithRef<"input">,
  "value" | "maxLength" | "onChange"
> &
  TextValueProps;
type AreaProps = Omit<
  ComponentPropsWithRef<"textarea">,
  "value" | "maxLength" | "onChange"
> &
  TextValueProps;

function TextProblem({ id, problem }: { id: string; problem: string | null }) {
  return problem ? (
    <span id={id} className="metadata-text-error" role="status">
      {problem}
    </span>
  ) : null;
}

/** Native controls retain the full draft; fixed Python still validates effects. */
export function MetadataTextInput({
  value,
  limit,
  onValueChange,
  ...props
}: InputProps) {
  const message = useId();
  const problem = metadataTextProblem(value, limit);
  return (
    <>
      <input
        {...props}
        value={value}
        aria-invalid={problem ? true : props["aria-invalid"]}
        aria-describedby={
          [props["aria-describedby"], problem ? message : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onChange={(event) => onValueChange(event.currentTarget.value)}
      />
      <TextProblem id={message} problem={problem} />
    </>
  );
}

export function MetadataTextArea({
  value,
  limit,
  onValueChange,
  ...props
}: AreaProps) {
  const message = useId();
  const problem = metadataTextProblem(value, limit);
  return (
    <>
      <textarea
        {...props}
        value={textareaText(value)}
        aria-invalid={problem ? true : props["aria-invalid"]}
        aria-describedby={
          [props["aria-describedby"], problem ? message : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
        onChange={(event) =>
          onValueChange(editTextareaText(value, event.currentTarget.value))
        }
      />
      <TextProblem id={message} problem={problem} />
    </>
  );
}
