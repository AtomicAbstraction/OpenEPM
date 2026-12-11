import { useId, type ReactNode } from "react";

export function TransferScope({
  wholeApplication,
  wholeLabel = "Whole application",
  disabled = false,
  onChange,
  children,
}: {
  wholeApplication: boolean;
  wholeLabel?: string;
  disabled?: boolean;
  onChange: (wholeApplication: boolean) => void;
  children: ReactNode;
}) {
  const name = useId();
  return (
    <div className="transfer-scope">
      <fieldset className="transfer-scope-choice" disabled={disabled}>
        <legend>Data selection</legend>
        <div>
          <label className="transfer-scope-option">
            <input
              type="radio"
              name={name}
              checked={!wholeApplication}
              onChange={() => onChange(false)}
            />
            Selected members
          </label>
          <label className="transfer-scope-option">
            <input
              type="radio"
              name={name}
              checked={wholeApplication}
              onChange={() => onChange(true)}
            />
            {wholeLabel}
          </label>
        </div>
      </fieldset>
      <div hidden={wholeApplication}>{children}</div>
    </div>
  );
}
