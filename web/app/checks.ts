// What /verify has checked in this tab, so other pages can say so: nothing is claimed as checked
// here until a run here has checked it.

import { useSyncExternalStore } from "react";

export interface CheckRun {
  fixture: string;
  total: number;
  completed: number;
  passed: number;
  failed: number;
  state: "running" | "done" | "interrupted";
}

let current: CheckRun | null = null;
const listeners = new Set<() => void>();

export function report(run: CheckRun | null) {
  current = run;
  for (const listener of listeners) listener();
}

export function useChecks(): CheckRun | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
