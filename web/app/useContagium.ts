// One completed answer at a time. A request gathers everything the screen shows (the scenario,
// the network it ran on, the route and the cut it suggests) and the screen takes it only when all
// of it has arrived and no newer request has started. Until then the previous answer stays, under
// its own inputs.

import { useCallback, useEffect, useRef, useState } from "react";

import { type EngineFailure, type Progress, asFailure, engine, settings } from "./engine";
import { type Chain, type Chains, type Counts, type Network, type Pair, type Scenario, pickTarget } from "./model";

export interface Inputs {
  quarter: string | null;
  epicenter: string;
  shock: number;
  fails: boolean;
  /** Directed links removed: [creditor, debtor]. */
  cuts: Pair[];
}

export interface Snapshot {
  inputs: Inputs;
  /** The answer for the inputs, cuts included. */
  scenario: Scenario;
  /** The same scenario without cuts: the reference the cut is measured against. */
  baseline: Scenario;
  network: Network;
  names: Record<string, string>;
  target: string | null;
  route: Chain | null;
  /** The interbank link the route starts on, which the screen offers to remove. */
  cutLink: Pair | null;
  /** The answer with that link removed. */
  ifCut: Scenario | null;
  ms: number;
}

export interface Boot {
  state: "booting" | "ready" | "failed";
  steps: Progress[];
  counts: Counts | null;
  failure: EngineFailure | null;
}

const sameCuts = (a: Pair[], b: Pair[]) =>
  a.length === b.length && a.every(([x, y], i) => b[i][0] === x && b[i][1] === y);

const answers = new Map<string, Promise<unknown>>();

/** Answers are pure functions of their arguments and the pinned data, so each is asked once. */
function ask<T>(name: string, ...args: unknown[]): Promise<T> {
  const key = JSON.stringify([name, args]);
  if (!answers.has(key)) {
    const answer = engine.call(name, ...args);
    answer.catch(() => answers.delete(key));
    answers.set(key, answer);
  }
  return answers.get(key) as Promise<T>;
}

async function gather(inputs: Inputs): Promise<Snapshot> {
  const start = performance.now();
  const { quarter, epicenter, shock, fails, cuts } = inputs;
  const baseline = await ask<Scenario>("scenario", quarter, epicenter, shock, null, fails);
  const network = await ask<Network>("network", baseline.quarter, epicenter, fails);
  const target = pickTarget(baseline);
  const chains = target
    ? await ask<Chains>("chains", baseline.quarter, epicenter, shock, target, null, fails, 5)
    : null;
  const route = chains?.chains[0] ?? null;
  const cutLink: Pair | null = route && route.chain.length > 2 ? [route.chain[0], route.chain[1]] : null;
  const ifCut = cutLink ? await ask<Scenario>("scenario", baseline.quarter, epicenter, shock, [cutLink], fails) : null;
  const scenario = cuts.length
    ? cutLink && sameCuts(cuts, [cutLink]) && ifCut
      ? ifCut
      : await ask<Scenario>("scenario", baseline.quarter, epicenter, shock, cuts, fails)
    : baseline;
  const names: Record<string, string> = Object.fromEntries(network.systems.map((s) => [s.code, s.name]));
  const others = [epicenter, ...baseline.coverage.excluded_holders.map((h) => h.code)];
  for (const code of others.filter((c) => !(c in names))) {
    names[code] = (await ask<{ name: string }>("standing", baseline.quarter, code)).name;
  }
  return { inputs, scenario, baseline, network, names, target, route, cutLink, ifCut, ms: performance.now() - start };
}

export function useContagium(initial: Inputs) {
  const [boot, setBoot] = useState<Boot>({ state: "booting", steps: [], counts: null, failure: null });
  const [shown, setShown] = useState<Snapshot | null>(null);
  const [pending, setPending] = useState<Inputs | null>(initial);
  const [failure, setFailure] = useState<{ inputs: Inputs; failure: EngineFailure } | null>(null);
  const latest = useRef(0);

  const request = useCallback((inputs: Inputs) => {
    const id = ++latest.current;
    setPending(inputs);
    gather(inputs).then(
      (snapshot) => {
        if (id !== latest.current) return;
        setShown(snapshot);
        setFailure(null);
        setPending(null);
      },
      (error) => {
        if (id !== latest.current) return;
        setFailure({ inputs, failure: asFailure(error) });
        setPending(null);
      },
    );
  }, []);

  // The engine opens once per page. A run torn down before it finishes (React does this once in
  // development) must not report the restart it caused as a failure.
  useEffect(() => {
    let live = true;
    setBoot({ state: "booting", steps: [], counts: null, failure: null });
    engine.onprogress = (step: Progress) => live && setBoot((b) => ({ ...b, steps: [...b.steps, step] }));
    engine
      .open(settings)
      .then(() => engine.call("counts"))
      .then(
        (counts: Counts) => {
          if (!live) return;
          setBoot((b) => ({ ...b, state: "ready", counts }));
          request(initial);
        },
        (error: unknown) => live && setBoot((b) => ({ ...b, state: "failed", failure: asFailure(error) })),
      );
    return () => {
      live = false;
      engine.close();
    };
  }, []);

  return { boot, shown, pending, failure, request };
}
