import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SetStateAction,
} from "react";

// Cursor trails are navigation hints, not retained application rows.
type ViewValues = Record<
  string,
  string | number | boolean | null | readonly number[] | readonly string[]
>;
const MAX_VIEWS = 64;
const MAX_VIEW_BYTES = 16 * 1024;

/** Tab-local presentation hints only. Never retain records, drafts or effects. */
function createViewMemory() {
  const entries = new Map<string, ViewValues>();
  return {
    read<T extends ViewValues>(key: string, fallback: T): T {
      const value = entries.get(key);
      if (!value) return fallback;
      return value as T;
    },
    write(key: string, value: ViewValues) {
      entries.delete(key);
      if (
        new TextEncoder().encode(JSON.stringify([key, value])).length >
        MAX_VIEW_BYTES
      )
        return;
      entries.set(key, { ...value });
      while (entries.size > MAX_VIEWS)
        entries.delete(entries.keys().next().value!);
    },
  };
}
const ViewMemory = createContext<ReturnType<typeof createViewMemory> | null>(
  null,
);

export function ViewMemoryProvider({
  identity,
  children,
}: {
  identity: string;
  children: ReactNode;
}) {
  const memory = useMemo(createViewMemory, [identity]);
  return <ViewMemory.Provider value={memory}>{children}</ViewMemory.Provider>;
}

/** owner must include application scope and the current read authority. */
export function useViewMemory<T extends ViewValues>(
  owner: string,
  view: string,
  defaults: T,
) {
  const shared = useContext(ViewMemory);
  const local = useMemo(createViewMemory, []);
  const memory = shared || local;
  const key = JSON.stringify([owner, view]);
  const [state, setState] = useState(() => ({
    key,
    memory,
    value: memory.read(key, defaults),
  }));
  const current =
    state.key === key && state.memory === memory
      ? state
      : { key, memory, value: memory.read(key, defaults) };
  const live = useRef(current);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    live.current = current;
    if (state !== current) setState(current);
  }, [key, memory, current, state]);
  function setValue(update: SetStateAction<T>) {
    if (
      !mounted.current ||
      live.current.key !== key ||
      live.current.memory !== memory
    )
      return;
    const value =
      typeof update === "function" ? update(live.current.value) : update;
    const next = { key, memory, value };
    live.current = next;
    memory.write(key, value);
    setState(next);
  }
  return [current.value, setValue] as const;
}
