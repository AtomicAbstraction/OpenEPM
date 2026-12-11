import { useState } from "react";

/** Search changes the available choices, never the selected resource scope. */
export function ScopeCatalogueSearch({
  label,
  available,
  pending,
  applied,
  onSearch,
}: {
  label: string;
  available: boolean;
  pending: boolean;
  applied: string;
  onSearch: (query: string) => void;
}) {
  const [query, setQuery] = useState("");
  const submit = () => {
    if (!available || pending) return;
    const term = query.trim();
    setQuery(term);
    onSearch(term);
  };
  return (
    <div className="scope-catalogue-search" role="search" aria-label={label}>
      <label className="form-field">
        {label}
        <input
          type="search"
          value={query}
          maxLength={128}
          disabled={!available}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
      </label>
      <button type="button" disabled={!available || pending} onClick={submit}>
        Search
      </button>
      {(query || applied) && (
        <button
          type="button"
          disabled={!available || pending}
          onClick={() => {
            setQuery("");
            onSearch("");
          }}
        >
          Clear search
        </button>
      )}
    </div>
  );
}
