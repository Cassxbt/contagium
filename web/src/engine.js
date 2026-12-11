// Contagion computed by Relate in the browser: the engine of contagium/engine.py and the answers of
// contagium/results.py, running the same Cypher (cypher.js is generated from the Python package).
// Each scenario copies one quarter's core exposure graph into its own in-memory Relate database;
// the shared graph is only read.

import { EigenvalueDecomposition, Matrix } from "ml-matrix";

import { ENGINE, READINGS } from "./cypher.js";
import { run } from "./graph.js";

const REVERBERATING = "reverberating";
const SINGLE_PASS = "single_pass";

export class InputError extends Error {}

export class ChannelRefused extends Error {
  constructor(refusal, detail) {
    super(`${refusal}: ${detail}`);
    this.refusal = refusal;
  }
}

export class Engine {
  #graph;
  #RelateDb;

  constructor(graph, RelateDb) {
    this.#graph = graph;
    this.#RelateDb = RelateDb;
  }

  provenance() {
    const rows = this.#graph.query(ENGINE.DATASET);
    const dataset = rows.length ? rows[0].dataset : {};
    const keys = ["source", "retrieved_utc", "sha256", "extract_sha256", "attribution"];
    return Object.fromEntries(keys.map((key) => [key, dataset[key] ?? null]));
  }

  latestQuarter() {
    return this.#graph.query(ENGINE.LATEST_QUARTER)[0].id;
  }

  #quarter(quarter) {
    const rows = this.#graph.query(ENGINE.QUARTER, { q: quarter });
    if (!rows.length) throw new InputError(`no BIS quarter ${quarter} in the store`);
    return rows[0].core_systems;
  }

  #requireCore(quarter) {
    if (this.#quarter(quarter) === 0) {
      throw new ChannelRefused(
        "UNREPORTED_CAPITAL",
        `no reporting system published capital in ${quarter}; the BIS capital series begins in 2013-Q4`,
      );
    }
  }

  standing(quarter, jurisdiction) {
    this.#quarter(quarter);
    const rows = this.#graph.query(ENGINE.STANDING, { q: quarter, code: code(jurisdiction) });
    return rows.length ? rows[0] : null;
  }

  #checkEpicenter(quarter, epicenter, fails) {
    checkFails(fails);
    this.#requireCore(quarter);
    const standing = this.standing(quarter, epicenter);
    if (standing === null) throw new InputError(`unknown jurisdiction ${epicenter}`);
    if (fails && standing.tier !== "core") {
      throw new ChannelRefused(
        standing.refusal,
        `${epicenter}'s banking system cannot be failed in ${quarter}`,
      );
    }
  }

  /** What a scenario on this epicenter runs on, for drawing it; see Engine.network in Python. */
  async network(quarter, epicenter, fails = false) {
    epicenter = code(epicenter);
    this.#checkEpicenter(quarter, epicenter, fails);
    await this.#graph.claims(quarter);
    // the haircut only scales h0, which is not read here
    const seed = this.#graph.query(ENGINE.FIRST_ROUND, { q: quarter, x: epicenter, shock: 1.0, fails });
    const codes = seed.map((r) => r.code);
    const inNetwork = new Set(codes);
    const names = new Map(this.#graph.query(ENGINE.NAMES, { codes }).map((r) => [r.code, r.name]));
    const links = this.#graph
      .query(ENGINE.CORE_EXPOSURES, { q: quarter })
      .filter((e) => inNetwork.has(e.a) && inNetwork.has(e.b))
      .sort((x, y) => (x.a < y.a ? -1 : x.a > y.a ? 1 : x.b < y.b ? -1 : x.b > y.b ? 1 : 0));
    const missing = this.#graph.query(ENGINE.MISSING_LINKS, { q: quarter, codes });
    return {
      epicenter,
      epicenter_fails: fails,
      systems: seed.map((r) => ({
        code: r.code,
        name: names.get(r.code),
        equity_usd_m: r.equity,
        seed_usd_m: r.seed_usd_m,
      })),
      links: links.map((e) => ({ creditor: e.a, debtor: e.b, usd_m: e.usd_m, w: e.w })),
      unpublished_links: missing.map((m) => [m.creditor, m.debtor]),
    };
  }

  async #scenario(quarter, epicenter, shock, sever, fails, use) {
    checkShock(shock);
    this.#checkEpicenter(quarter, epicenter, fails);
    await this.#graph.claims(quarter);
    const seed = this.#graph.query(ENGINE.FIRST_ROUND, {
      q: quarter, x: epicenter, shock, fails,
    });
    const codes = seed.map((r) => r.code);
    const inNetwork = new Set(codes);
    const edges = this.#graph
      .query(ENGINE.CORE_EXPOSURES, { q: quarter })
      .filter((e) => inNetwork.has(e.a) && inNetwork.has(e.b));
    const present = new Set(edges.map((e) => `${e.a}>${e.b}`));
    for (const [a, b] of sever) {
      if (!present.has(`${a}>${b}`)) throw new InputError(`no exposure from ${a} to ${b} in ${quarter}`);
    }
    const severed = new Set(sever.map(([a, b]) => `${a}>${b}`));
    const w = matrix(codes, edges.filter((e) => !severed.has(`${e.a}>${e.b}`)));
    const rho = spectralRadius(w);
    // written so that a radius that is not a number is refused too
    if (!(rho < 1)) {
      throw new ChannelRefused("UNSTABLE_CHANNEL", `spectral radius ${rho.toFixed(3)} in ${quarter}`);
    }
    const db = this.#graph.limit(new this.#RelateDb());
    try {
      run(db, ENGINE.SCRATCH_NODES, { rows: seed });
      run(db, ENGINE.SCRATCH_EDGES, { rows: edges });
      for (const [a, b] of sever) run(db, ENGINE.SEVER, { a, b });
      const coverage = coverageOf(
        seed,
        this.#graph.query(ENGINE.HOLDERS, { q: quarter, x: epicenter }),
        this.#graph.query(ENGINE.MISSING_LINKS, { q: quarter, codes }),
        epicenter,
        shock,
      );
      return use(db, coverage, w);
    } finally {
      db.free();
    }
  }

  async run(quarter, epicenter, shock, sever = null, variant = REVERBERATING, fails = false) {
    if (![SINGLE_PASS, REVERBERATING].includes(variant)) {
      throw new InputError(`variant must be one of ('${SINGLE_PASS}', '${REVERBERATING}')`);
    }
    epicenter = code(epicenter);
    sever = pairs(sever);
    return this.#scenario(quarter, epicenter, shock, sever, fails, (db, coverage, w) => {
      let rounds = 1;
      let settled = false;
      for (let i = 0; i < ENGINE.MAX_ROUNDS; i++) {
        if (variant === REVERBERATING) {
          if (run(db, ENGINE.REVERBERATE)[0].change < ENGINE.TOLERANCE) {
            settled = true;
            break;
          }
          rounds += 1;
        } else {
          run(db, ENGINE.SINGLE_PASS_SPREAD);
          const step = run(db, ENGINE.SINGLE_PASS_ADVANCE)[0];
          rounds += step.change > 0 ? 1 : 0;
          if (step.spreading === 0) {
            settled = true;
            break;
          }
        }
      }
      if (!settled) throw new Error(`distress did not settle within ${ENGINE.MAX_ROUNDS} rounds`);
      const rows = run(db, ENGINE.RESULT);
      return {
        quarter, epicenter, shock, rounds, severed: sever, fails, coverage, w,
        codes: rows.map((r) => r.code),
        equity: rows.map((r) => r.equity),
        h0: rows.map((r) => r.h0),
        h: rows.map((r) => r.h),
      };
    });
  }

  async band(quarter, epicenter, shock, sever = null, fails = false) {
    const low = await this.run(quarter, epicenter, shock, sever, SINGLE_PASS, fails);
    const high = await this.run(quarter, epicenter, shock, sever, REVERBERATING, fails);
    return [low, high];
  }

  async explain(quarter, epicenter, shock, target, sever = null, fails = false, limit = 10) {
    epicenter = code(epicenter);
    target = code(target);
    checkLimit(limit);
    if (target === epicenter) throw new InputError("the target must differ from the epicenter");
    this.#requireCore(quarter);
    const standing = this.standing(quarter, target);
    if (standing === null) throw new InputError(`unknown jurisdiction ${target}`);
    if (standing.tier !== "core") {
      throw new ChannelRefused(standing.refusal, `${target} does not propagate in ${quarter}`);
    }
    return this.#scenario(quarter, epicenter, shock, pairs(sever), fails, (db, coverage) => ({
      chains: run(db, ENGINE.CHAINS, { target, x: epicenter, limit }),
      coverage,
    }));
  }

  cycles(quarter, limit = 10) {
    checkLimit(limit);
    this.#requireCore(quarter);
    return this.#graph.query(ENGINE.CYCLES, { q: quarter, limit });
  }

  stability(quarter) {
    this.#requireCore(quarter);
    const edges = this.#graph.query(ENGINE.CORE_EXPOSURES, { q: quarter });
    return spectralRadius(matrix(codesOf(edges), edges));
  }

  /** Every quarter's interbank exposures, for replaying the network over time. */
  exposures() {
    return this.#graph.query(ENGINE.ALL_EXPOSURES);
  }

  stabilitySeries() {
    const byQuarter = new Map(this.#graph.query(ENGINE.CORE_QUARTERS).map((r) => [r.id, []]));
    for (const edge of this.#graph.query(ENGINE.ALL_EXPOSURES)) byQuarter.get(edge.quarter).push(edge);
    const series = {};
    for (const [quarter, edges] of byQuarter) {
      series[quarter] = edges.length ? spectralRadius(matrix(codesOf(edges), edges)) : 0;
    }
    return series;
  }
}

// The answers, shaped exactly as contagium/results.py returns them.

export async function scenario(engine, quarter, epicenter, shock, sever = null, fails = false) {
  quarter = quarterOf(engine, quarter);
  const [low, high] = await engine.band(quarter, epicenter, shock, sever, fails);
  const foreign = (r, values) => exactSum(values.filter((_, i) => r.codes[i] !== r.epicenter));
  const direct = foreign(low, low.h0.map((h, i) => h * low.equity[i]));
  return {
    quarter,
    epicenter: low.epicenter,
    shock,
    severed: low.severed.map((pair) => [...pair]),
    epicenter_fails: fails,
    first_round_loss_usd_m: pyRound(direct, 1),
    total_loss_usd_m: {
      single_pass: pyRound(foreign(low, low.h.map((h, i) => h * low.equity[i])), 1),
      reverberating: pyRound(foreign(high, high.h.map((h, i) => h * high.equity[i])), 1),
    },
    rounds: { single_pass: low.rounds, reverberating: high.rounds },
    systems: low.codes.map((code, i) => ({
      code,
      first_round: pyRound(low.h0[i], 5),
      single_pass: pyRound(low.h[i], 5),
      reverberating: pyRound(high.h[i], 5),
    })),
    coverage: low.coverage,
    note: READINGS.DISTRESS_NOTE,
    reading: READINGS.SCENARIO_READING,
    provenance: engine.provenance(),
  };
}

export async function chains(engine, quarter, epicenter, shock, target, sever = null, fails = false, limit = 10) {
  quarter = quarterOf(engine, quarter);
  const explained = await engine.explain(quarter, epicenter, shock, target, sever, fails, limit);
  return { quarter, ...explained, reading: READINGS.CHAIN_READING, provenance: engine.provenance() };
}

export async function network(engine, quarter, epicenter, fails = false) {
  quarter = quarterOf(engine, quarter);
  return { quarter, ...(await engine.network(quarter, epicenter, fails)), provenance: engine.provenance() };
}

export function loops(engine, quarter, limit = 10) {
  quarter = quarterOf(engine, quarter);
  return { quarter, loops: engine.cycles(quarter, limit), provenance: engine.provenance() };
}

export function stability(engine, quarter = null) {
  if (quarter === null) {
    const radius = Object.fromEntries(
      Object.entries(engine.stabilitySeries()).map(([q, rho]) => [q, pyRound(rho, 4)]),
    );
    return { spectral_radius: radius, reading: READINGS.STABILITY_READING, provenance: engine.provenance() };
  }
  quarter = quarterOf(engine, quarter);
  return {
    quarter,
    spectral_radius: pyRound(engine.stability(quarter), 4),
    reading: READINGS.STABILITY_READING,
    provenance: engine.provenance(),
  };
}

export function standing(engine, quarter, code) {
  quarter = quarterOf(engine, quarter);
  const row = engine.standing(quarter, code);
  if (row === null) throw new InputError(`unknown jurisdiction ${code}`);
  return { quarter, ...row, provenance: engine.provenance() };
}

// The pieces engine.py builds outside Cypher.

// Inputs arrive as JSON, so each is checked for its JSON type; the words match engine.py's.

function quarterOf(engine, quarter) {
  if (quarter === null || quarter === undefined || quarter === "") return engine.latestQuarter();
  if (typeof quarter !== "string") throw new InputError("a quarter is given like '2026-Q2'");
  return quarter;
}

function code(value) {
  if (typeof value !== "string") throw new InputError("a jurisdiction is given by its code, such as 'GB'");
  return value.toUpperCase();
}

function checkShock(shock) {
  if (!(typeof shock === "number" && shock > 0 && shock <= 1)) {
    throw new InputError("shock is a haircut between 0 and 1");
  }
}

function checkFails(fails) {
  if (typeof fails !== "boolean") throw new InputError("epicenter_fails is true or false");
}

function pairs(sever) {
  const malformed = () => new InputError("a ring-fence is a list of [creditor, debtor] pairs of codes");
  if (sever !== null && sever !== undefined && !Array.isArray(sever)) throw malformed();
  const out = [];
  for (const pair of sever ?? []) {
    if (!Array.isArray(pair) || pair.length !== 2) throw malformed();
    if (!pair.every((c) => typeof c === "string")) throw malformed();
    const link = [pair[0].toUpperCase(), pair[1].toUpperCase()];
    if (!out.some(([a, b]) => a === link[0] && b === link[1])) out.push(link);
  }
  return out;
}

function checkLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > ENGINE.MAX_LIMIT) {
    throw new InputError(`limit must be a whole number from 1 to ${ENGINE.MAX_LIMIT}`);
  }
}

function fallbacks(seed, epicenter) {
  return seed
    .filter((r) => r.total_unpublished && r.code !== epicenter)
    .map((r) => ({
      code: r.code,
      used: r.banks_usd_m > 0 ? "interbank claims" : "nothing",
      immediate_basis_usd_m: r.immediate_usd_m ?? null,
    }));
}

function published(holder) {
  if (holder.usd_m !== null) return "total";
  if (holder.banks_usd_m !== null) return "interbank only";
  if (holder.immediate_usd_m !== null) return "immediate basis only";
  return "other items only";
}

function directShare(holder, shock) {
  const claims = holder.usd_m;
  if (holder.refusal !== "MISSING_INTERBANK_BREAKDOWN" || claims === null || !holder.equity) return null;
  return Math.min(1, (shock * Math.max(0, claims)) / holder.equity);
}

function coverageOf(seed, holders, missing, epicenter, shock) {
  const modelled = new Set(seed.map((r) => r.code));
  const excluded = holders
    .filter((h) => h.tier !== "core" && h.has_claim)
    .map((h) => ({
      code: h.code,
      refusal: h.refusal,
      published: published(h),
      claims_usd_m: h.usd_m !== null ? h.usd_m : h.banks_usd_m,
      immediate_basis_usd_m: h.immediate_usd_m,
      direct_share_not_propagated: directShare(h, shock),
    }));
  const unpublished = holders
    .filter((h) => modelled.has(h.code) && !h.has_claim)
    .map((h) => h.code)
    .sort();
  const standIns = fallbacks(seed, epicenter);
  const links = missing.map((m) => [m.creditor, m.debtor]);
  return {
    systems_modelled: [...modelled].filter((c) => c !== epicenter).sort(),
    missing_interbank_links: links,
    totals_unpublished: standIns,
    no_claims_published: unpublished,
    excluded_holders: excluded,
    complete: !(links.length || standIns.length || unpublished.length || excluded.length),
  };
}

function codesOf(edges) {
  return [...new Set(edges.flatMap((e) => [e.a, e.b]))].sort();
}

function matrix(codes, edges) {
  const index = new Map(codes.map((c, i) => [c, i]));
  const w = codes.map(() => new Array(codes.length).fill(0));
  for (const e of edges) {
    if (index.has(e.a) && index.has(e.b)) w[index.get(e.a)][index.get(e.b)] = e.w;
  }
  return w;
}

export function spectralRadius(w) {
  if (!w.length) return 0;
  const eigen = new EigenvalueDecomposition(new Matrix(w));
  return Math.max(...eigen.realEigenvalues.map((re, i) => Math.hypot(re, eigen.imaginaryEigenvalues[i])));
}

/**
 * The correctly rounded sum of the values: CPython's math.fsum, which engine.py uses, so both
 * engines give the same float and therefore the same rounded figure.
 */
export function exactSum(values) {
  if (!values.every(Number.isFinite)) return values.reduce((total, v) => total + v, 0);
  const partials = [];
  for (let x of values) {
    let i = 0;
    for (let y of partials) {
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x];
      const hi = x + y;
      const lo = y - (hi - x);
      if (lo) partials[i++] = lo;
      x = hi;
    }
    partials.length = i;
    if (!Number.isFinite(x)) throw new RangeError("intermediate overflow in fsum");
    if (x) partials.push(x);
  }
  let n = partials.length;
  if (n === 0) return 0;
  let hi = partials[--n];
  let lo = 0;
  while (n > 0) {
    const x = hi;
    const y = partials[--n];
    hi = x + y;
    lo = y - (hi - x);
    if (lo) break;
  }
  // round half to even across the remaining partials, as CPython does
  if (n > 0 && ((lo < 0 && partials[n - 1] < 0) || (lo > 0 && partials[n - 1] > 0))) {
    const y = lo * 2;
    const x = hi + y;
    if (y === x - hi) hi = x;
  }
  return hi;
}

/** Python's round(): the exact binary value, rounded to `digits` places, ties to even. */
export function pyRound(value, digits) {
  // from 2^52 up every float is a whole number, which Python returns unchanged
  if (!Number.isFinite(value) || Math.abs(value) >= 2 ** 52) return value;
  const exact = Math.abs(value).toFixed(100);
  const point = exact.indexOf(".");
  const kept = exact.slice(0, point + 1 + digits);
  const rest = exact.slice(point + 1 + digits);
  let rounded = Number(kept);
  const half = rest[0] > "5" || (rest[0] === "5" && /[1-9]/.test(rest.slice(1)));
  const tie = rest[0] === "5" && !/[1-9]/.test(rest.slice(1));
  const lastDigit = Number(kept.replace(".", "").slice(-1));
  if (half || (tie && lastDigit % 2 === 1)) rounded = Number(addUnit(kept, digits));
  return Math.sign(value) * rounded || 0;
}

function addUnit(kept, digits) {
  const scaled = BigInt(kept.replace(".", "")) + 1n;
  const text = scaled.toString().padStart(digits + 1, "0");
  return digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text;
}
