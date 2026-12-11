// The Contagium graph rebuilt inside Relate's WebAssembly engine, from the same statements and rows
// the Python build executes. Claims are loaded one quarter at a time, the first time a quarter is
// asked for, so a page opens without fetching all 86 quarters.

import { STORE } from "./cypher.js";

export class RelateError extends Error {}

export class Graph {
  #db;
  #read;
  #limits;
  #quarters;
  #loading = new Map();
  #loaded = new Set();

  constructor(db, read, quarters, limits) {
    this.#db = db;
    this.#read = read;
    this.#quarters = new Set(quarters);
    this.#limits = limits;
  }

  /**
   * Build the graph without claims. `read(name)` returns a parsed JSON data file.
   * `limits.statementMs` ends any later statement, here or in a scenario, that runs too long.
   */
  static async open(RelateDb, read, limits = {}) {
    const [graph, manifest] = await Promise.all([read("graph.json"), read("manifest.json")]);
    const db = new RelateDb();
    const quarters = Object.keys(manifest.files)
      .filter((name) => name.startsWith("claims/"))
      .map((name) => name.slice("claims/".length, -".json".length));
    const store = new Graph(db, read, quarters, limits);
    for (const index of STORE.INDEXES) store.query(index);
    if (graph.dataset) store.query(STORE.DATASET, { source: graph.dataset });
    for (const [name, cypher] of Object.entries(STORE.STATEMENTS)) {
      if (name !== "claims") store.#insert(cypher, graph.rows[name]);
    }
    store.limit(db);
    return store;
  }

  /** Apply this graph's statement limit to a database, the graph's own or a scenario's. */
  limit(db) {
    if (this.#limits.statementMs) db.setStatementTimeout(this.#limits.statementMs);
    return db;
  }

  /** One statement the engine refuses to let write, for queries a person types. */
  read(cypher, params = null) {
    return run(this.#db, cypher, params, { readOnly: true });
  }

  /** Quarters whose claims are in the graph, not merely on their way. */
  get loaded() {
    return [...this.#loaded];
  }

  /**
   * Load a quarter's claims once; later calls for the same quarter wait on the first. A quarter
   * goes in whole or not at all, so a failed load can be retried without duplicating claims, and
   * the statement limit is lifted while it loads: the data is ours and its size is known.
   */
  claims(quarter) {
    if (!this.#quarters.has(quarter)) return Promise.resolve();
    if (!this.#loading.has(quarter)) {
      const loaded = this.#read(`claims/${quarter}.json`).then((rows) => {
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

  query(cypher, params = null) {
    return run(this.#db, cypher, params);
  }

  #insert(cypher, rows) {
    for (let i = 0; i < rows.length; i += STORE.BATCH) {
      this.query(cypher, { rows: rows.slice(i, i + STORE.BATCH) });
    }
  }
}

export function run(db, cypher, params = null, options = undefined) {
  const json = params === null ? null : JSON.stringify(params);
  const envelope = JSON.parse(db.execute(cypher, json, options));
  if (envelope.error) throw new RelateError(envelope.error);
  return envelope.rows;
}
