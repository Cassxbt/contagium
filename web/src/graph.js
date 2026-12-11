// The Contagium graph rebuilt inside Relate's WebAssembly engine, from the same statements and rows
// the Python build executes. Claims are loaded one quarter at a time, the first time a quarter is
// asked for, so a page opens without fetching all 86 quarters. Every file is checked against the
// manifest, and the manifest against the BIS extract this code was generated for, so damaged or
// mismatched data stops the engine instead of changing its answers.

import { ENGINE, READ_LIMITS, RELEASE, STORE } from "./cypher.js";

export class RelateError extends Error {
  name = "RelateError";
}

export class IntegrityError extends Error {
  name = "IntegrityError";
}

const NODE_COUNTS = "MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n";
const RELATIONSHIP_COUNTS = "MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class Graph {
  #db;
  #read;
  #manifest;
  #limits;
  #quarters;
  #archive;
  #loading = new Map();
  #loaded = new Set();

  constructor(db, read, manifest, quarters, archive, limits) {
    this.#db = db;
    this.#read = read;
    this.#manifest = manifest;
    this.#quarters = quarters;
    this.#archive = archive;
    this.#limits = limits;
  }

  /**
   * Build the graph without claims. `read(name)` returns a data file's bytes.
   * `limits.statementMs` ends any later statement, here or in a scenario, that runs too long.
   */
  static async open(RelateDb, read, limits = {}) {
    const manifest = parse(await read("manifest.json"), "manifest.json");
    if (manifest?.extract_sha256 !== RELEASE.extract_sha256 || !isObject(manifest.files)) {
      throw new IntegrityError("the data was built from a different BIS extract than this page expects");
    }
    const graph = await verified(read, manifest, "graph.json");
    if (graph?.dataset?.extract_sha256 !== RELEASE.extract_sha256) {
      throw new IntegrityError("graph.json names a different BIS extract than its manifest");
    }
    const quarters = graph.rows.quarters.map((quarter) => quarter.id);
    const missing = quarters.filter((quarter) => !manifest.files[`claims/${quarter}.json`]);
    if (missing.length) throw new IntegrityError(`the manifest has no claims for ${missing.join(", ")}`);
    if (!isObject(graph.claims) || !quarters.every((quarter) => Number.isInteger(graph.claims[quarter]))) {
      throw new IntegrityError("graph.json does not count every quarter's claims");
    }
    const archive = quarters.reduce((total, quarter) => total + graph.claims[quarter], 0);
    const store = new Graph(new RelateDb(), read, manifest, quarters, archive, limits);
    for (const index of STORE.INDEXES) store.query(index);
    store.query(STORE.DATASET, { source: graph.dataset });
    for (const [name, cypher] of Object.entries(STORE.STATEMENTS)) {
      if (name !== "claims") store.#insert(cypher, graph.rows[name]);
    }
    store.limit(store.#db);
    return store;
  }

  /** Apply this graph's statement limit to a database, the graph's own or a scenario's. */
  limit(db) {
    if (this.#limits.statementMs) db.setStatementTimeout(this.#limits.statementMs);
    return db;
  }

  /** Every quarter in the graph, oldest first. */
  get quarters() {
    return [...this.#quarters];
  }

  /** Quarters whose claims are in the graph, not merely on their way. */
  get loaded() {
    return this.#quarters.filter((quarter) => this.#loaded.has(quarter));
  }

  /**
   * Load a quarter's claims once; later calls for the same quarter wait on the first. A quarter
   * goes in whole or not at all, so a failed load can be retried without duplicating claims, and
   * the statement limit is lifted while it loads: the data is ours and its size is known.
   */
  claims(quarter) {
    if (!this.#quarters.includes(quarter)) return Promise.resolve();
    if (!this.#loading.has(quarter)) {
      const loaded = verified(this.#read, this.#manifest, `claims/${quarter}.json`).then((rows) => {
        checkClaims(rows, quarter);
        this.#db.setStatementTimeout(0);
        this.#db.begin();
        try {
          this.#insert(STORE.STATEMENTS.claims, rows);
          this.#db.commit();
        } catch (error) {
          this.#db.rollback();
          throw error;
        } finally {
          this.limit(this.#db);
        }
        this.#loaded.add(quarter);
      });
      loaded.catch(() => this.#loading.delete(quarter));
      this.#loading.set(quarter, loaded);
    }
    return this.#loading.get(quarter);
  }

  /**
   * Cypher a person typed, refused if it would write. Claims exist only for loaded quarters, so the
   * statement names the quarters it needs, or "all", and the answer says which were loaded. Rows
   * and size are capped as in the Python console.
   */
  async read(cypher, params = null, quarters = []) {
    const scope = quarters === "all" ? this.#quarters : quarters;
    if (!Array.isArray(scope)) throw new RelateError('quarters is a list of quarters, or "all"');
    const unknown = scope.filter((quarter) => !this.#quarters.includes(quarter));
    if (unknown.length) throw new RelateError(`no BIS quarter ${unknown.join(", ")} in the store`);
    for (const quarter of scope) await this.claims(quarter);
    const rows = run(this.#db, cypher, params, { readOnly: true });
    const loaded = this.loaded;
    const answer = {
      rows: rows.slice(0, READ_LIMITS.MAX_ROWS),
      truncated: rows.length > READ_LIMITS.MAX_ROWS,
      claims_loaded: loaded,
      claims_complete: loaded.length === this.#quarters.length,
    };
    if (encoder.encode(JSON.stringify(answer)).length > READ_LIMITS.MAX_BYTES) {
      throw new RelateError("result is over 1 MB; aggregate or return fewer columns");
    }
    return answer;
  }

  /** The files this graph was built from, each with the digest it was checked against when it loaded. */
  files() {
    const names = ["graph.json", ...this.loaded.map((quarter) => `claims/${quarter}.json`)];
    return {
      extract_sha256: this.#manifest.extract_sha256,
      files: names.map((name) => ({ name, sha256: this.#manifest.files[name] })),
    };
  }

  /**
   * What is in this tab's graph, counted now: claims only for the quarters loaded so far, beside
   * the number of claims in the whole archive.
   */
  counts() {
    const tally = (rows, key) => Object.fromEntries(rows.map((row) => [row[key], row.n]));
    return {
      nodes: tally(this.query(NODE_COUNTS), "label"),
      relationships: tally(this.query(RELATIONSHIP_COUNTS), "type"),
      claims_loaded: this.loaded,
      claims_in_archive: this.#archive,
    };
  }

  query(cypher, params = null) {
    return run(this.#db, cypher, params);
  }

  #insert(cypher, rows) {
    for (let i = 0; i < rows.length; i += STORE.BATCH) {
      this.query(cypher, { rows: rows.slice(i, i + STORE.BATCH) });
    }
  }
}

async function verified(read, manifest, name) {
  const expected = manifest.files[name];
  if (!expected) throw new IntegrityError(`${name} is not in the manifest`);
  const bytes = await read(name);
  if ((await sha256(bytes)) !== expected) {
    throw new IntegrityError(`${name} does not match its manifest; reload the page`);
  }
  return parse(bytes, name);
}

function parse(bytes, name) {
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    throw new IntegrityError(`${name} is not readable JSON; reload the page`);
  }
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

function checkClaims(rows, quarter) {
  const valid = (row) =>
    typeof row?.a === "string" &&
    typeof row.b === "string" &&
    row.quarter === quarter &&
    typeof row.props === "object" &&
    row.props !== null &&
    !Array.isArray(row.props);
  if (!Array.isArray(rows) || !rows.every(valid)) {
    throw new IntegrityError(`claims/${quarter}.json is not a list of ${quarter} claims`);
  }
}

// Every statement the engine runs passes through `run`, so a tracer set here sees all of them,
// named after the constant in cypher.js they come from.
const NAMES = new Map([
  ...Object.entries(ENGINE).filter(([, cypher]) => typeof cypher === "string").map(([name, cypher]) => [cypher, name]),
  ...Object.entries(STORE.STATEMENTS).map(([name, cypher]) => [cypher, `build ${name}`]),
  ...STORE.INDEXES.map((cypher) => [cypher, "build index"]),
  [STORE.DATASET, "build dataset"],
]);
let tracer = null;

/** Call `record(name, ms)` for each statement run until it is called again with null. */
export function trace(record) {
  tracer = record;
}

export function run(db, cypher, params = null, options = undefined) {
  const json = params === null ? null : JSON.stringify(params);
  const start = tracer ? performance.now() : 0;
  const envelope = JSON.parse(db.execute(cypher, json, options));
  tracer?.(NAMES.get(cypher) ?? "typed Cypher", performance.now() - start);
  if (envelope.error) throw new RelateError(envelope.error);
  return envelope.rows;
}
