// The page's one engine: the tested worker and client from src/, bundled by Vite with the WASM, and
// shared by every page. It opens once; answers are pure functions of their arguments and the
// pinned data, so each is asked once and kept.

import wasm from "@relate/relate-wasm/relate_bg.wasm?url";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { EngineClient } from "../src/client.js";
import worker from "../src/worker.js?worker&url";
import pkg from "../package.json";
import type { Counts } from "./model";

export const RELATE_VERSION = pkg.dependencies["@relate/relate-wasm"];

export const engine = new EngineClient(worker);

export const settings = {
  wasm,
  data: new URL("data/", new URL(import.meta.env.BASE_URL, location.origin)).href,
  statementMs: 10_000,
};

export interface Progress {
  step: "wasm" | "graph" | "claims";
  ms: number;
  quarter?: string;
}

export interface EngineFailure {
  type: string;
  refusal?: string;
  message: string;
}

export const asFailure = (error: unknown): EngineFailure => {
  const { type = "Error", refusal, message = String(error) } = (error ?? {}) as Partial<EngineFailure>;
  return { type, refusal, message };
};

export interface Boot {
  state: "booting" | "ready" | "failed" | "restarting";
  steps: Progress[];
  readyMs: number | null;
  latest: string | null;
  quarters: string[];
  failure: EngineFailure | null;
}

/** One statement the engine ran for an answer: its name in cypher.js, how often, and how long in all. */
export interface Step {
  name: string;
  count: number;
  ms: number;
}

export type Traced<T> = { result: T; trace: Step[] };

interface EngineContextValue {
  boot: Boot;
  counts: Counts | null;
  /** Ask the engine once per distinct question; repeated questions share the first answer. */
  ask: <T>(name: string, ...args: unknown[]) => Promise<T>;
  /** As `ask`, with the statements the engine ran when it first answered. */
  askTraced: <T>(name: string, ...args: unknown[]) => Promise<Traced<T>>;
  /** Ask without keeping the answer: for questions whose answer depends on what is loaded. */
  call: <T>(name: string, ...args: unknown[]) => Promise<T>;
  refreshCounts: () => void;
  /** Stop whatever is running; the engine starts again and loaded quarters are fetched anew. */
  cancel: () => Promise<void>;
}

const EngineContext = createContext<EngineContextValue | null>(null);

const answers = new Map<string, Promise<Traced<unknown>>>();

function askTraced<T>(name: string, ...args: unknown[]): Promise<Traced<T>> {
  const key = JSON.stringify([name, args]);
  if (!answers.has(key)) {
    const answer = engine.traced(name, ...args) as Promise<Traced<unknown>>;
    answer.catch(() => answers.delete(key));
    answers.set(key, answer);
  }
  return answers.get(key) as Promise<Traced<T>>;
}

const ask = <T,>(name: string, ...args: unknown[]) => askTraced<T>(name, ...args).then((answer) => answer.result);

const call = <T,>(name: string, ...args: unknown[]) => engine.call(name, ...args) as Promise<T>;

const BOOTING: Boot = { state: "booting", steps: [], readyMs: null, latest: null, quarters: [], failure: null };

export function EngineProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<Boot>(BOOTING);
  const [counts, setCounts] = useState<Counts | null>(null);

  const refreshCounts = useCallback(() => {
    call<Counts>("counts").then(setCounts, () => {});
  }, []);

  const start = useCallback((live: () => boolean, state: Boot["state"], opening: () => Promise<unknown>) => {
    const started = performance.now();
    // a restart keeps the quarters it knew, so nothing written meanwhile loses its quarter
    setBoot((b) => ({ ...BOOTING, state, latest: b.latest, quarters: b.quarters }));
    setCounts(null);
    engine.onprogress = (step: Progress) => live() && setBoot((b) => ({ ...b, steps: [...b.steps, step] }));
    return opening().then(
      (answer) => {
        if (!live()) return;
        const opened = answer as { latest: string; quarters: string[] };
        setBoot((b) => ({
          ...b,
          state: "ready",
          readyMs: performance.now() - started,
          latest: opened.latest,
          quarters: opened.quarters,
        }));
        refreshCounts();
      },
      (error: unknown) => live() && setBoot((b) => ({ ...b, state: "failed", failure: asFailure(error) })),
    );
  }, [refreshCounts]);

  // A run torn down before it finishes (React does this once in development) must not report the
  // restart it caused as a failure.
  useEffect(() => {
    let live = true;
    start(() => live, "booting", () => engine.open(settings));
    return () => {
      live = false;
      engine.close();
    };
  }, [start]);

  const cancel = useCallback(async () => {
    await start(() => true, "restarting", () => engine.cancel());
  }, [start]);

  const value = useMemo(
    () => ({ boot, counts, ask, askTraced, call, refreshCounts, cancel }),
    [boot, counts, refreshCounts, cancel],
  );
  return <EngineContext.Provider value={value}>{children}</EngineContext.Provider>;
}

export function useEngine(): EngineContextValue {
  const value = useContext(EngineContext);
  if (!value) throw new Error("useEngine is used inside EngineProvider");
  return value;
}
