import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Native table scrolling with discoverable controls when columns overflow. */
export function SecurityTableViewport({
  children,
  label = "Scrollable security records",
}: {
  children: ReactNode;
  label?: string;
}) {
  const id = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({
    before: false,
    after: false,
    columns: 0,
  });

  function measure() {
    const element = viewport.current;
    if (!element) return;
    const next = {
      before: element.scrollLeft > 1,
      after: element.scrollWidth - element.clientWidth - element.scrollLeft > 1,
      columns: element.querySelector("thead tr")?.children.length || 0,
    };
    if (
      !next.before &&
      !next.after &&
      controls.current?.contains(document.activeElement)
    )
      element.focus({ preventScroll: true });
    setEdges((previous) =>
      previous.before === next.before &&
      previous.after === next.after &&
      previous.columns === next.columns
        ? previous
        : next,
    );
  }

  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    const table = element.querySelector("table");
    if (table) observer?.observe(table);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  function bounds() {
    const element = viewport.current!;
    const headers = [...element.querySelectorAll<HTMLElement>("thead tr > th")];
    const first = headers[0];
    const pinned =
      first &&
      getComputedStyle(first).position === "sticky" &&
      getComputedStyle(first).left !== "auto";
    const rect = element.getBoundingClientRect();
    const left =
      rect.left +
      element.clientLeft +
      (pinned ? first.getBoundingClientRect().width : 0);
    return {
      element,
      headers: pinned ? headers.slice(1) : headers,
      first: pinned ? first : null,
      left,
      right: rect.left + element.clientLeft + element.clientWidth,
    };
  }

  function move(direction: -1 | 1) {
    const { element, headers, left, right } = bounds();
    if ((direction < 0 && !edges.before) || (direction > 0 && !edges.after))
      return;
    const cells = headers.map((header) => header.getBoundingClientRect());
    const target =
      direction > 0
        ? cells.find((cell) => cell.right > right + 1)
        : cells.reverse().find((cell) => cell.left < left - 1);
    if (!target) return;
    const delta = direction > 0 ? target.left - left : target.right - right;
    element.scrollLeft +=
      delta * direction > 1 ? delta : direction * Math.max(1, right - left);
    measure();
  }

  return (
    <div
      className="security-table-viewport"
      data-before={edges.before}
      data-after={edges.after}
    >
      <div
        ref={controls}
        className="security-table-navigation"
        role="group"
        aria-label="Security record columns"
        hidden={!edges.before && !edges.after}
      >
        <span>{edges.columns} columns</span>
        <button
          type="button"
          aria-label="Previous columns"
          aria-controls={id}
          aria-disabled={!edges.before}
          onClick={() => move(-1)}
        >
          <span aria-hidden="true">←</span>
        </button>
        <button
          type="button"
          aria-label="Next columns"
          aria-controls={id}
          aria-disabled={!edges.after}
          onClick={() => move(1)}
        >
          <span aria-hidden="true">→</span>
        </button>
      </div>
      <div className="security-table-frame">
        <div
          id={id}
          ref={viewport}
          className="react-grid-scroll"
          role="region"
          aria-label={label}
          tabIndex={0}
          onScroll={measure}
          onFocusCapture={(event) => {
            if (event.target === event.currentTarget) return;
            const { element, first, left, right } = bounds();
            if (first && event.target.closest("th:first-child")) return;
            const target = event.target.getBoundingClientRect();
            if (target.left < left) element.scrollLeft += target.left - left;
            else if (target.right > right)
              element.scrollLeft += Math.min(
                target.right - right,
                target.left - left,
              );
            measure();
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
