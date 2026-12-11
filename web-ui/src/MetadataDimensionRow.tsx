import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MetadataDimension } from "./metadata-data";

/** A scanning row keeps its complete text available in a wide reading area. */
export function MetadataDimensionRow({
  dimension,
  selected,
  onOpenMembers,
  onOpenProperties,
  onOpenHierarchy,
}: {
  dimension: MetadataDimension;
  selected: boolean;
  onOpenMembers: () => void;
  onOpenProperties: () => void;
  onOpenHierarchy?: () => void;
}) {
  const description = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const readingId = useId();
  const properties = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const elements = description.current ? [description.current] : [];
    // Full text remains reachable when observation is unavailable.
    if (typeof ResizeObserver === "undefined") {
      setOverflow(Boolean(dimension.short_description));
      return;
    }
    const measure = () => {
      const needed = elements.some(
        (element) => element.scrollHeight > element.clientHeight + 1,
      );
      if (!needed && !expanded && document.activeElement === toggle.current)
        properties.current?.focus();
      setOverflow(needed);
    };
    const observer = new ResizeObserver(measure);
    elements.forEach((element) => observer.observe(element));
    measure();
    return () => observer.disconnect();
  }, [dimension.short_description, expanded]);

  return (
    <>
      <tr className={selected ? "selected-row" : undefined}>
        <th scope="row">
          <button
            className="metadata-object-link"
            aria-label={`${dimension.name} ${dimension.dimension_id}`}
            onClick={onOpenMembers}
          >
            <span className="metadata-dimension-symbol" aria-hidden="true">
              ◇
            </span>
            <span>
              <strong className="metadata-dimension-name">
                {dimension.name}
              </strong>
              <small>{dimension.dimension_id}</small>
            </span>
          </button>
        </th>
        <td>
          <span className="metadata-role-badge">{dimension.model_role}</span>
        </td>
        <td>
          <span className={`status-chip ${dimension.status.toLowerCase()}`}>
            {dimension.status}
          </span>
        </td>
        <td>
          {dimension.short_description ? (
            <span
              ref={description}
              className="metadata-dimension-description-preview"
            >
              {dimension.short_description}
            </span>
          ) : (
            <span className="metadata-no-description">No description yet</span>
          )}
        </td>
        <td>
          <div className="metadata-dimension-row-actions">
            {onOpenHierarchy && (
              <button
                type="button"
                className="metadata-row-action"
                aria-label={`Hierarchy for ${dimension.name}`}
                onClick={onOpenHierarchy}
              >
                Hierarchy <span aria-hidden="true">↗</span>
              </button>
            )}
            <button
              ref={properties}
              className="metadata-row-action"
              aria-label={`Properties for ${dimension.name}`}
              onClick={onOpenProperties}
            >
              Properties <span aria-hidden="true">↗</span>
            </button>
            {(overflow || expanded) && (
              <button
                ref={toggle}
                type="button"
                className="metadata-dimension-full-text"
                aria-label={`Full text for ${dimension.dimension_id}`}
                aria-expanded={expanded}
                aria-controls={expanded ? readingId : undefined}
                onClick={() => {
                  if (expanded && !overflow) properties.current?.focus();
                  setExpanded((value) => !value);
                }}
              >
                <span aria-hidden="true">{expanded ? "▾" : "▸"}</span> Full text
              </button>
            )}
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="metadata-dimension-reading-row">
          <td colSpan={5}>
            <section
              id={readingId}
              className="metadata-dimension-reading"
              aria-label={`Full text for ${dimension.dimension_id}`}
            >
              <strong>{dimension.name}</strong>
              {dimension.short_description && (
                <p>{dimension.short_description}</p>
              )}
            </section>
          </td>
        </tr>
      )}
    </>
  );
}
