// The Contagium graph rebuilt inside Relate's WebAssembly engine, from the same statements and rows
// the Python build executes. Claims are loaded one quarter at a time, the first time a quarter is
// asked for, so a page opens without fetching all 86 quarters.

import { STORE } from "./cypher.js";

export class RelateError extends Error {}

export class Graph {
  #db;
  #read;
  #quarters;
  #loading = new Map();

  constructor(db, read, quarters) {
    this.#db = db;
    this.#read = read;
    this.#quarters = new Set(quarters);
  }

  /** Build the graph without claims. `read(name)` returns a parsed JSON data file. */
  static async open(RelateDb, read) {
    const [graph, manifest] = await Promise.all([read("graph.json"), read("manifest.json")]);
    const db = new RelateDb();
    const quarters = Object.keys(manifest.files)
      .filter((name) => name.startsWith("claims/"))
      .map((name) => name.slice("claims/".length, -".json".length));
    const store = new Graph(db, read, quarters);
    for (const index of STORE.INDEXES) store.query(index);
    if (graph.dataset) store.query(STORE.DATASET, { source: graph.dataset });
    for (const [name, cypher] of Object.entries(STORE.STATEMENTS)) {
      if (name !== "claims") store.#insert(cypher, graph.rows[name]);
    }
    return store;
  }

  /** Load a quarter's claims once; later calls for the same quarter wait on the first. */
  claims(quarter) {
    if (!this.#quarters.has(quarter)) return Promise.resolve();
    if (!this.#loading.has(quarter)) {
      const loaded = this.#read(`claims/${quarter}.json`).then((rows) => {
        this.#insert(STORE.STATEMENTS.claims, rows);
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

export function run(db, cypher, params = null) {
  const envelope = JSON.parse(db.execute(cypher, params === null ? null : JSON.stringify(params)));
  if (envelope.error) throw new RelateError(envelope.error);
  return envelope.rows;
}
