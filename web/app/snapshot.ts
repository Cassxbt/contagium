// One completed answer at a time. A request gathers everything a screen shows (the scenario, the
// network it ran on, the routes and the cut the screen suggests) and the screen takes it only when
// all of it has arrived and no newer request has started. Until then the previous answer stays,
// under its own inputs.

import { useCallback, useEffect, useRef, useState } from "react";

import { type EngineFailure, type Step, type Traced, asFailure, useEngine } from "./engine";
import { type Chain, type Chains, type Network, type Pair, type Scenario, pickTarget } from "./model";

export interface Inputs {
  quarter: string | null;
  epicenter: string;
  shock: number;
  fails: boolean;
  /** Directed links removed: [creditor, debtor]. */
  cuts: Pair[];
  /** The system to trace; the one whose direct claims hide the most when not given. */
  target?: string | null;
}

export interface Snapshot {
  inputs: Inputs;
  /** The answer for the inputs, cuts included. */
  scenario: Scenario;
  /** The same scenario without cuts: the reference any cut is measured against. */
  baseline: Scenario;
  network: Network;
  names: Record<string, string>;
  target: string | null;
  /** Routes into the target in the scenario shown, strongest first. */
  chains: Chain[];
  /** Why there are no routes, when the engine refused to trace the target. */
  chainsRefused: EngineFailure | null;
  /** The strongest route without cuts: the one the opening sentence names. */
  route: Chain | null;
  /** The interbank link that route starts on, which the screen offers to remove. */
  cutLink: Pair | null;
  /** The answer with that link removed. */
  ifCut: Scenario | null;
  /** Every statement the engine ran to produce this answer, merged across its calls. */
  trace: Step[];
  ms: number;
}

type AskTraced = <T>(name: string, ...args: unknown[]) => Promise<Traced<T>>;

/** Thrown between engine calls when a newer request has replaced this one. */
class Superseded extends Error {}

function merge(steps: Step[]): Step[] {
  const all = new Map<string, Step>();
  for (const step of steps) {
    const seen = all.get(step.name) ?? { name: step.name, count: 0, ms: 0 };
    all.set(step.name, { name: step.name, count: seen.count + step.count, ms: seen.ms + step.ms });
  }
  return [...all.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export const sameCuts = (a: Pair[], b: Pair[]) =>
  a.length === b.length && a.every(([x, y], i) => b[i][0] === x && b[i][1] === y);

async function traced(ask: <T>(name: string, ...args: unknown[]) => Promise<T>, args: unknown[]): Promise<{ chains: Chain[]; refused: EngineFailure | null }> {
  try {
    return { chains: (await ask<Chains>("chains", ...args)).chains, refused: null };
  } catch (error) {
    const failure = asFailure(error);
    if (failure.type !== "ChannelRefused") throw error;
    return { chains: [], refused: failure };
  }
}

export async function gather(askTraced: AskTraced, inputs: Inputs, current: () => boolean = () => true): Promise<Snapshot> {
  const start = performance.now();
  const steps: Step[] = [];
  const ask = async <T,>(name: string, ...args: unknown[]): Promise<T> => {
    if (!current()) throw new Superseded("a newer request replaced this one");
    const answer = await askTraced<T>(name, ...args);
    steps.push(...answer.trace);
    return answer.result;
  };
  const { epicenter, shock, fails, cuts } = inputs;
  const baseline = await ask<Scenario>("scenario", inputs.quarter, epicenter, shock, null, fails);
  const quarter = baseline.quarter;
  const network = await ask<Network>("network", quarter, epicenter, fails);
  const target = inputs.target ?? pickTarget(baseline);
  const plain = target ? await traced(ask, [quarter, epicenter, shock, target, null, fails, 10]) : null;
  const route = plain?.chains[0] ?? null;
  const cutLink: Pair | null = route && route.chain.length > 2 ? [route.chain[0], route.chain[1]] : null;
  const ifCut = cutLink ? await ask<Scenario>("scenario", quarter, epicenter, shock, [cutLink], fails) : null;
  const scenario = !cuts.length
    ? baseline
    : cutLink && ifCut && sameCuts(cuts, [cutLink])
      ? ifCut
      : await ask<Scenario>("scenario", quarter, epicenter, shock, cuts, fails);
  const shown = cuts.length && target ? await traced(ask, [quarter, epicenter, shock, target, cuts, fails, 10]) : plain;
  const names: Record<string, string> = Object.fromEntries(network.systems.map((s) => [s.code, s.name]));
  const others = [epicenter, ...(target ? [target] : []), ...baseline.coverage.excluded_holders.map((h) => h.code)];
  for (const code of others.filter((c) => !(c in names))) {
    names[code] = (await ask<{ name: string }>("standing", quarter, code)).name;
  }
  return {
    inputs,
    scenario,
    baseline,
    network,
    names,
    target,
    chains: shown?.chains ?? [],
    chainsRefused: shown?.refused ?? null,
    route,
    cutLink,
    ifCut,
    trace: merge(steps),
    ms: performance.now() - start,
  };
}

/** The snapshot shown for the latest inputs requested, starting with `initial` once the engine is ready. */
export function useSnapshot(initial: Inputs) {
  const { boot, askTraced } = useEngine();
  const [shown, setShown] = useState<Snapshot | null>(null);
  const [pending, setPending] = useState<Inputs | null>(initial);
  const [failure, setFailure] = useState<{ inputs: Inputs; failure: EngineFailure } | null>(null);
  const latest = useRef(0);
  const wanted = useRef(initial);

  const request = useCallback(
    (inputs: Inputs) => {
      wanted.current = inputs;
      const id = ++latest.current;
      setPending(inputs);
      gather(askTraced, inputs, () => id === latest.current).then(
        (snapshot) => {
          if (id !== latest.current) return;
          setShown(snapshot);
          setFailure(null);
          setPending(null);
        },
        (error) => {
          if (id !== latest.current || error instanceof Superseded) return;
          setFailure({ inputs, failure: asFailure(error) });
          setPending(null);
        },
      );
    },
    [askTraced],
  );

  // Ask again whenever the engine (re)starts: a cancel rejects whatever was on its way.
  useEffect(() => {
    if (boot.state === "ready") request(wanted.current);
  }, [boot.state, request]);

  return { shown, pending, failure, request };
}
