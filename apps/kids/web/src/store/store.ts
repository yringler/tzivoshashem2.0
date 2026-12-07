/** A tiny store: getState / setState / subscribe, plus a `useStore(selector)` hook for Preact. */
import { useEffect, useReducer, useRef } from 'preact/hooks';

export interface Store<S> {
  getState(): S;
  setState(patch: Partial<S> | ((s: S) => Partial<S>)): void;
  subscribe(fn: () => void): () => void;
}

export function createStore<S extends object>(initial: S): Store<S> {
  let state = initial;
  const subs = new Set<() => void>();
  return {
    getState: () => state,
    setState(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p };
      for (const fn of [...subs]) fn();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/**
 * Re-renders when the selected value changes (compared with Object.is). The latest selector is used on every
 * store change, so selectors may close over props.
 */
export function useStore<S extends object, T>(store: Store<S>, select: (s: S) => T): T {
  const value = select(store.getState());
  const latest = useRef({ select, value });
  latest.current = { select, value };
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const check = () => {
      const next = latest.current.select(store.getState());
      if (!Object.is(next, latest.current.value)) rerender(0);
    };
    check();
    return store.subscribe(check);
  }, [store]);
  return value;
}
