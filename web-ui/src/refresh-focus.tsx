import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject,
} from "react";

type Target = { owner: string; key: string; ready: boolean };
type Context = {
  scope: string;
  route: string;
  ready: boolean;
  root: RefObject<HTMLElement | null>;
  fallback: RefObject<HTMLElement | null>;
  blockingRoot?: RefObject<HTMLElement | null>;
};
type Selection = {
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
};
type Pending = {
  element: HTMLElement;
  scope: string;
  route: string;
  target?: Target;
  selection?: Selection;
  fallback?: HTMLElement;
};

function createRefreshFocus() {
  let context: Context;
  let pending: Pending | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const targets = new Map<HTMLElement, Target>();
  function insideBlockingRoot(target: EventTarget | null) {
    return (
      target instanceof Node &&
      Boolean(context.blockingRoot?.current?.contains(target))
    );
  }
  function cancel() {
    pending = null;
    clearTimeout(timer);
    timer = undefined;
  }
  function usable(element: HTMLElement) {
    return (
      element.isConnected &&
      context.root.current?.contains(element) &&
      !element.closest("[inert], [hidden], [aria-hidden='true']") &&
      !element.matches(":disabled")
    );
  }
  function resume() {
    const request = pending;
    if (!request) return;
    if (request.scope !== context.scope || request.route !== context.route)
      return cancel();
    if (!context.ready) return;
    const active = document.activeElement;
    // A required recovery surface temporarily owns focus. It is not the user
    // choosing another workspace control, and may close before fields remount.
    if (insideBlockingRoot(active)) return;
    if (
      active !== document.body &&
      active !== request.element &&
      active !== request.fallback
    )
      return cancel();
    const matching = (value: Target | undefined) =>
      value?.ready &&
      value.owner === request.target?.owner &&
      value.key === request.target?.key;
    const candidates = request.target
      ? [...targets]
          .filter(([element, value]) => usable(element) && matching(value))
          .map(([element]) => element)
      : usable(request.element)
        ? [request.element]
        : [];
    if (candidates.length === 1) {
      const element = candidates[0];
      cancel();
      element.focus({ preventScroll: true });
      if (
        document.activeElement === element &&
        request.selection &&
        (element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement) &&
        element.selectionStart !== null &&
        element.selectionEnd !== null
      ) {
        const { start, end, direction } = request.selection;
        element.setSelectionRange(start, end, direction);
      }
      return;
    }
    // A registered field can arrive after a current asynchronous read. Keep
    // keyboard navigation usable meanwhile; later user interaction cancels it.
    if (
      active === document.body &&
      context.fallback.current &&
      usable(context.fallback.current)
    ) {
      request.fallback = context.fallback.current;
      request.fallback.focus({ preventScroll: true });
    }
    if (!request.target) cancel();
  }
  return {
    configure(value: Context) {
      context = value;
    },
    capture(registeredOnly = false) {
      const element = document.activeElement;
      if (
        !(element instanceof HTMLElement) ||
        !context.root.current?.contains(element) ||
        element === pending?.fallback
      )
        return;
      const target = targets.get(element);
      if (registeredOnly && !target) return;
      let selection: Selection | undefined;
      if (
        (element instanceof HTMLInputElement ||
          element instanceof HTMLTextAreaElement) &&
        element.selectionStart !== null &&
        element.selectionEnd !== null
      )
        selection = {
          start: element.selectionStart,
          end: element.selectionEnd,
          direction: element.selectionDirection || "none",
        };
      cancel();
      pending = {
        element,
        scope: context.scope,
        route: context.route,
        target,
        selection,
      };
      // This is one presentation handoff, never a deferred command or an
      // indefinite autofocus subscription. Slow/error reads abandon focus.
      timer = setTimeout(cancel, 15_000);
    },
    register(element: HTMLElement, target: Target) {
      if (
        pending?.target?.key === target.key &&
        pending.target.owner !== target.owner
      )
        cancel();
      targets.set(element, target);
      resume();
      return () => {
        if (targets.get(element) === target) targets.delete(element);
      };
    },
    focusChanged(event: FocusEvent) {
      if (
        pending &&
        !insideBlockingRoot(event.target) &&
        event.target !== document.body &&
        event.target !== pending.element &&
        event.target !== pending.fallback
      )
        cancel();
    },
    interacted(event: Event) {
      if (!insideBlockingRoot(event.target)) cancel();
    },
    cancel,
    resume,
    dispose() {
      cancel();
      targets.clear();
    },
  };
}

const RefreshFocus = createContext<ReturnType<
  typeof createRefreshFocus
> | null>(null);
export const RefreshFocusProvider = RefreshFocus.Provider;

/** One shell-owned focus lifecycle. Stores no field values, records or effects. */
export function useRefreshFocus() {
  const controller = useMemo(createRefreshFocus, []);
  useEffect(() => {
    document.addEventListener("focusin", controller.focusChanged);
    document.addEventListener("pointerdown", controller.interacted);
    document.addEventListener("keydown", controller.interacted);
    return () => {
      document.removeEventListener("focusin", controller.focusChanged);
      document.removeEventListener("pointerdown", controller.interacted);
      document.removeEventListener("keydown", controller.interacted);
      controller.dispose();
    };
  }, [controller]);
  useLayoutEffect(() => controller.resume());
  return controller;
}

/** A currently rendered field opts in with its presentation owner and readiness.
 * The owner never grants access; the workspace must complete its current reads. */
export function useRefreshFocusTarget<T extends HTMLElement>(
  owner: string,
  key: string,
  ready: boolean,
) {
  const controller = useContext(RefreshFocus);
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element && controller)
      return controller.register(element, { owner, key, ready });
  }, [controller, owner, key, ready]);
  return ref;
}
