/** Fit model scrolling to its page position; short results stay natural. */
export function revealMetadataRow(viewport: HTMLElement, row: HTMLElement) {
  const bounds = row.getBoundingClientRect();
  const box = viewport.getBoundingClientRect();
  if (bounds.top < box.top || bounds.height > box.height)
    viewport.scrollTop += bounds.top - box.top;
  else if (bounds.bottom > box.bottom)
    viewport.scrollTop += bounds.bottom - box.bottom;
}

function observeViewport(node: HTMLDivElement | null, keepSelection: boolean) {
  const page = node?.closest<HTMLElement>(".metadata-page");
  if (!node || !page || typeof ResizeObserver === "undefined") return;
  const element = node;
  const root = page;
  const main = root.closest("main");
  let frame = 0;
  let disposed = false;
  let wasVisible = false;
  let previous: { width: number; height: number; top: number } | null = null;
  const selected = () =>
    element.querySelector<HTMLElement>(
      '[aria-selected="true"] > .hierarchy-tree-row',
    );
  const geometry = () => ({
    width: element.clientWidth,
    height: element.clientHeight,
    top: element.getBoundingClientRect().top + window.scrollY,
  });
  const changed = (current: ReturnType<typeof geometry>) =>
    previous &&
    (Math.abs(previous.width - current.width) > 0.5 ||
      Math.abs(previous.height - current.height) > 0.5 ||
      Math.abs(previous.top - current.top) > 0.5);
  function visibleSelection() {
    const row = selected();
    if (!row) return false;
    const r = row.getBoundingClientRect(),
      box = element.getBoundingClientRect();
    return (
      r.top >= box.top - 1 &&
      (r.bottom <= box.bottom + 1 || r.height > box.height)
    );
  }

  function measure() {
    if (disposed || !element?.isConnected || !element.getClientRects().length)
      return;
    const bounds = element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const parent = element.parentElement?.getBoundingClientRect();
    // Reserve pagination/feedback, and keep sizing independent of page scroll.
    const trailing = Math.max(
      0,
      (parent?.bottom || bounds.bottom) - bounds.bottom,
    );
    const available = Math.max(
      200,
      Math.floor(
        window.innerHeight -
          bounds.top -
          window.scrollY -
          trailing -
          Math.max(24, parseFloat(getComputedStyle(root).paddingBottom) + 8),
      ),
    );
    const value = `${available}px`;
    if (element.style.getPropertyValue("--metadata-scroll-height") !== value)
      element.style.setProperty("--metadata-scroll-height", value);
    if (keepSelection) {
      const current = geometry();
      const row = selected();
      if (changed(current) && wasVisible && row)
        revealMetadataRow(element, row);
      previous = current;
      wasVisible = visibleSelection();
    }
  }
  function queue() {
    if (disposed || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  }
  const observer = new ResizeObserver(queue);
  function observeLayout() {
    observer.disconnect();
    for (
      let ancestor: HTMLElement | null = element;
      ancestor;
      ancestor = ancestor.parentElement
    ) {
      observer.observe(ancestor);
      if (ancestor === main || (ancestor === root && !main)) break;
    }
    // Adjacent navigation or a release banner can move an unchanged page.
    if (main) for (const child of main.children) observer.observe(child);
  }
  const siblings = main
    ? new MutationObserver(() => {
        observeLayout();
        queue();
      })
    : null;
  const toggle = (event: Event) => {
    if (event.target instanceof Node && root.contains(event.target)) queue();
  };
  const scrolled = () => {
    // Scroll anchoring caused by reflow is not deliberate exploration.
    if (!changed(geometry())) wasVisible = visibleSelection();
  };
  const interaction = () => {
    wasVisible = false;
  };
  const selection = keepSelection ? new MutationObserver(queue) : null;
  measure();
  observeLayout();
  if (main) siblings?.observe(main, { childList: true });
  root.addEventListener("toggle", toggle, true);
  window.addEventListener("resize", queue);
  if (keepSelection) element.addEventListener("scroll", scrolled);
  if (keepSelection) {
    selection?.observe(element, {
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    });
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
      element.addEventListener(event, interaction, { passive: true });
  }
  return () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    siblings?.disconnect();
    selection?.disconnect();
    root.removeEventListener("toggle", toggle, true);
    window.removeEventListener("resize", queue);
    element.removeEventListener("scroll", scrolled);
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"])
      element.removeEventListener(event, interaction);
    element.style.removeProperty("--metadata-scroll-height");
  };
}

export function observeMetadataViewport(element: HTMLDivElement | null) {
  return observeViewport(element, false);
}

export function observeMetadataTreeViewport(element: HTMLDivElement | null) {
  return observeViewport(element, true);
}
