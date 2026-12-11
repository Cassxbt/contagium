// The instrument's state lives in its URL, so a link reproduces what it showed. Version 1:
//   v=1  q=2026-Q2  x=IT  h=0.3  fail=0|1  cut=GB>FR,DE>FR  t=GB  view=direct|single|propagated
//   tab=chains|loops|console
// A missing field takes its default; a field given twice, or a value that does not parse, is an
// error the page shows. Nothing is silently changed.

import type { Pair } from "./model";
import type { Inputs } from "./snapshot";

export type View = "direct" | "single" | "propagated";
export type Tab = "chains" | "loops" | "console";

export interface State {
  inputs: Inputs;
  view: View;
  tab: Tab;
}

export const DEFAULT: State = {
  inputs: { quarter: null, epicenter: "IT", shock: 0.3, fails: false, cuts: [], target: null },
  view: "propagated",
  tab: "chains",
};

const FIELDS = ["v", "q", "x", "h", "fail", "cut", "t", "view", "tab"];
const QUARTER = /^\d{4}-Q[1-4]$/;
const CODE = /^[A-Z0-9]{2}$/;

export function parse(search: string): { state: State; errors: string[] } {
  const params = new URLSearchParams(search);
  const errors: string[] = [];
  const state: State = structuredClone(DEFAULT);
  const one = (name: string): string | null => {
    const values = params.getAll(name);
    if (values.length > 1) errors.push(`${name} is given ${values.length} times`);
    return values.length ? values[0] : null;
  };
  for (const name of new Set(params.keys())) {
    if (!FIELDS.includes(name)) errors.push(`${name} is not a setting of this page`);
  }
  const version = one("v");
  if (version !== null && version !== "1") errors.push(`version ${version} is not one this page reads`);
  const quarter = one("q");
  if (quarter !== null) {
    if (QUARTER.test(quarter)) state.inputs.quarter = quarter;
    else errors.push(`q=${quarter} is not a quarter like 2026-Q2`);
  }
  const epicenter = one("x");
  if (epicenter !== null) {
    if (CODE.test(epicenter.toUpperCase())) state.inputs.epicenter = epicenter.toUpperCase();
    else errors.push(`x=${epicenter} is not a two-letter code`);
  }
  const haircut = one("h");
  if (haircut !== null) {
    const value = Number(haircut);
    if (haircut.trim() !== "" && Number.isFinite(value) && value > 0 && value <= 1) state.inputs.shock = value;
    else errors.push(`h=${haircut} is not a haircut above 0 and at most 1`);
  }
  const fail = one("fail");
  if (fail !== null) {
    if (fail === "0" || fail === "1") state.inputs.fails = fail === "1";
    else errors.push(`fail=${fail} is 0 or 1`);
  }
  const cut = one("cut");
  if (cut) {
    const pairs: Pair[] = [];
    for (const item of cut.split(",")) {
      const [a, b, extra] = item.toUpperCase().split(">");
      if (extra === undefined && CODE.test(a ?? "") && CODE.test(b ?? "")) {
        if (!pairs.some(([x, y]) => x === a && y === b)) pairs.push([a, b]);
      } else errors.push(`cut ${item} is not a link like GB>FR`);
    }
    state.inputs.cuts = pairs;
  }
  const target = one("t");
  if (target !== null) {
    if (CODE.test(target.toUpperCase())) state.inputs.target = target.toUpperCase();
    else errors.push(`t=${target} is not a two-letter code`);
  }
  const view = one("view");
  if (view !== null) {
    if (view === "direct" || view === "single" || view === "propagated") state.view = view;
    else errors.push(`view=${view} is direct, single or propagated`);
  }
  const tab = one("tab");
  if (tab !== null) {
    if (tab === "chains" || tab === "loops" || tab === "console") state.tab = tab;
    else errors.push(`tab=${tab} is chains, loops or console`);
  }
  return { state, errors };
}

/** The URL for a state: every input written out, so the link does not depend on today's latest quarter. */
export function serialize({ inputs, view, tab }: State, quarter: string): string {
  const params = new URLSearchParams({ v: "1", q: inputs.quarter ?? quarter, x: inputs.epicenter, h: String(inputs.shock) });
  params.set("fail", inputs.fails ? "1" : "0");
  if (inputs.cuts.length) params.set("cut", inputs.cuts.map(([a, b]) => `${a}>${b}`).join(","));
  if (inputs.target) params.set("t", inputs.target);
  if (view !== DEFAULT.view) params.set("view", view);
  if (tab !== DEFAULT.tab) params.set("tab", tab);
  return `?${params.toString().replaceAll("%3E", ">").replaceAll("%2C", ",")}`;
}
