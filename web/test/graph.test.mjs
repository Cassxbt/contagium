// How the browser graph loads its data: each quarter's claims fetched once and read only after
// they load; damaged, mismatched or missing data refused instead of answered; a failed quarter
// retried cleanly; and typed Cypher run over the quarters it names, under the console's limits.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import init, { RelateDb } from "@relate/relate-wasm";

import { Engine, chains, scenario } from "../src/engine.js";
import { Graph, IntegrityError } from "../src/graph.js";

const web = new URL("../", import.meta.url);
await init({ module_or_path: readFileSync(new URL("node_modules/@relate/relate-wasm/relate_bg.wasm", web)) });

const file = (name) => new Uint8Array(readFileSync(new URL(`public/data/${name}`, web)));
const json = (value) => new TextEncoder().encode(JSON.stringify(value));
const manifest = JSON.parse(new TextDecoder().decode(file("manifest.json")));
const { store } = JSON.parse(readFileSync(new URL("test/expected.json", web), "utf8"));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** A reader serving the real files, with some replaced; the manifest can be re-hashed to match. */
function reader(replace = {}, { rehash = false, delay = 0 } = {}) {
  const fetched = [];
  const read = async (name) => {
    fetched.push(name);
    if (delay) await new Promise((wait) => setTimeout(wait, delay));
    if (name === "manifest.json" && rehash) {
      const files = { ...manifest.files };
      for (const [replaced, bytes] of Object.entries(replace)) {
        if (replaced !== "manifest.json") files[replaced] = hash(bytes);
      }
      return json({ ...manifest, files, ...(replace["manifest.json"] ?? {}) });
    }
    return replace[name] ?? file(name);
  };
  return { read, fetched };
}

const claimCount = (graph, quarter) =>
  graph.query("MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n", { q: quarter })[0].n;

test("claims are fetched once per quarter and read only after they load", async () => {
  const { read, fetched } = reader({}, { delay: 20 });
  const graph = await Graph.open(RelateDb, read);
  const early = [];
  const query = graph.query.bind(graph);
  graph.query = (cypher, params = null) => {
    const reads = /:CLAIM\b/.test(cypher) && !params?.rows;
    if (reads && !graph.loaded.includes(params?.q)) early.push(params?.q ?? "no quarter");
    return query(cypher, params);
  };
  const engine = new Engine(graph, RelateDb);
  await Promise.all([
    scenario(engine, "2019-Q4", "IT", 0.3),
    scenario(engine, "2019-Q4", "US", 0.3),
    chains(engine, "2019-Q4", "IT", 0.3, "GB"),
    scenario(engine, "2015-Q1", "IT", 0.3),
  ]);
  await scenario(engine, "2019-Q4", "IT", 0.5);
  const claims = fetched.filter((name) => name.startsWith("claims/")).sort();
  assert.deepEqual(claims, ["claims/2015-Q1.json", "claims/2019-Q4.json"]);
  assert.deepEqual(early, []);
});

test("damaged or mismatched claims are refused, and a clean retry loads them whole", async () => {
  const QUARTER = "2018-Q2";
  const name = `claims/${QUARTER}.json`;
  const rows = JSON.parse(new TextDecoder().decode(file(name)));
  const original = file(name);
  for (const bad of [json([]), json({}), original.slice(0, original.length / 2), json(rows.slice(1))]) {
    const replace = { [name]: bad };
    const { read } = reader(replace);
    const graph = await Graph.open(RelateDb, async (n) => (replace[n] ? replace[n] : read(n)));
    await assert.rejects(graph.claims(QUARTER), IntegrityError);
    assert.equal(claimCount(graph, QUARTER), 0);
    delete replace[name];
    await graph.claims(QUARTER);
    assert.equal(claimCount(graph, QUARTER), rows.length);
  }
});

test("claims that match a manifest but not the schema are refused", async () => {
  const QUARTER = "2018-Q2";
  const rows = JSON.parse(new TextDecoder().decode(file(`claims/${QUARTER}.json`)));
  for (const bad of [{}, [{ ...rows[0], quarter: "2018-Q3" }], [{ ...rows[0], a: 5 }], [{ ...rows[0], props: [] }]]) {
    const { read } = reader({ [`claims/${QUARTER}.json`]: json(bad) }, { rehash: true });
    const graph = await Graph.open(RelateDb, read);
    await assert.rejects(graph.claims(QUARTER), IntegrityError);
    assert.equal(claimCount(graph, QUARTER), 0);
  }
});

test("a quarter that fails part way leaves no claims behind", async () => {
  const QUARTER = "2012-Q1";
  const name = `claims/${QUARTER}.json`;
  const rows = JSON.parse(new TextDecoder().decode(file(name)));
  // the last row passes the schema but carries a value no property can hold
  const bad = [...rows.slice(0, -1), { ...rows.at(-1), props: { usd_m: { nested: 1 } } }];
  const { read } = reader({ [name]: json(bad) }, { rehash: true });
  const graph = await Graph.open(RelateDb, read);
  await assert.rejects(graph.claims(QUARTER), /InvalidPropertyType/);
  assert.equal(claimCount(graph, QUARTER), 0);
});

test("data from another extract, or a quarter the manifest lacks, stops the engine at open", async () => {
  const other = { "manifest.json": { extract_sha256: "0".repeat(64) } };
  await assert.rejects(Graph.open(RelateDb, reader(other, { rehash: true }).read), IntegrityError);
  const files = { ...manifest.files };
  delete files["claims/2018-Q2.json"];
  const gap = { "manifest.json": { files } };
  await assert.rejects(Graph.open(RelateDb, reader(gap, { rehash: true }).read), /no claims for 2018-Q2/);
  const graph = JSON.parse(new TextDecoder().decode(file("graph.json")));
  graph.dataset.extract_sha256 = "0".repeat(64);
  const renamed = { "graph.json": json(graph) };
  await assert.rejects(Graph.open(RelateDb, reader(renamed, { rehash: true }).read), IntegrityError);
  await assert.rejects(Graph.open(RelateDb, reader({ "graph.json": json(graph) }).read), IntegrityError);
  const empty = { "manifest.json": { files: null } };
  await assert.rejects(Graph.open(RelateDb, reader(empty, { rehash: true }).read), IntegrityError);
  const cut = { "manifest.json": new TextEncoder().encode("{") };
  await assert.rejects(Graph.open(RelateDb, reader(cut).read), IntegrityError);
});

test("a quarter whose claims failed to arrive is fetched again next time", async () => {
  let fail = true;
  const { read } = reader();
  const graph = await Graph.open(RelateDb, async (name) => {
    if (name.startsWith("claims/") && fail) throw new Error("offline");
    return read(name);
  });
  await assert.rejects(graph.claims("2016-Q2"), /offline/);
  fail = false;
  await graph.claims("2016-Q2");
  assert.deepEqual(graph.loaded, ["2016-Q2"]);
});

test("typed Cypher reads the quarters it names and says which were loaded", async () => {
  const graph = await Graph.open(RelateDb, reader().read);
  const count = "MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n";
  const before = await graph.read(count, { q: "2018-Q2" });
  assert.deepEqual([before.rows[0].n, before.claims_loaded, before.claims_complete], [0, [], false]);
  const after = await graph.read(count, { q: "2018-Q2" }, ["2018-Q2"]);
  assert.deepEqual([after.rows[0].n, after.claims_loaded], [2396, ["2018-Q2"]]);
  await assert.rejects(graph.read(count, null, ["2099-Q1"]), /no BIS quarter 2099-Q1/);
  await assert.rejects(graph.read("CREATE (:Evil) RETURN 1"), /read access mode|not allowed/i);
});

test("typed Cypher is capped at the console's rows and size", async () => {
  const graph = await Graph.open(RelateDb, reader().read);
  const many = await graph.read("MATCH (a)-[e:EXPOSURE]->(b) RETURN a.code, b.code, e.quarter, e.w");
  assert.deepEqual([many.rows.length, many.truncated], [200, true]);
  const big = "UNWIND range(1, 150) AS i RETURN reduce(s = '', x IN range(1, 800) | s + 'xxxxxxxxxx') AS s";
  await assert.rejects(graph.read(big), /over 1 MB/);
  const wide = "UNWIND range(1, 150) AS i RETURN reduce(s = '', x IN range(1, 300) | s + '界界界界界界界界界界') AS s";
  await assert.rejects(graph.read(wide), /over 1 MB/);
});

test("every quarter can be loaded for an unrestricted query", async () => {
  const graph = await Graph.open(RelateDb, reader().read);
  const start = performance.now();
  const all = await graph.read("MATCH ()-[c:CLAIM]->() RETURN count(c) AS n", null, "all");
  console.log(`all 86 quarters loaded in ${Math.round(performance.now() - start)} ms`);
  assert.equal(all.claims_complete, true);
  assert.equal(all.rows[0].n, 187_545);
});

test("the graph counts what this tab has loaded and what the archive holds", async () => {
  const graph = await Graph.open(RelateDb, reader().read);
  const before = graph.counts();
  assert.deepEqual(before.nodes, store.nodes);
  const { CLAIM, ...others } = store.relationships;
  assert.deepEqual(before.relationships, others);
  assert.equal(before.claims_in_archive, CLAIM);
  assert.deepEqual(before.claims_loaded, []);
  await graph.claims("2026-Q2");
  const after = graph.counts();
  assert.deepEqual(after.relationships, { ...others, CLAIM: store.claims_latest });
  assert.deepEqual(after.claims_loaded, ["2026-Q2"]);
  assert.deepEqual(graph.files(), {
    extract_sha256: manifest.extract_sha256,
    files: [
      { name: "graph.json", sha256: hash(file("graph.json")) },
      { name: "claims/2026-Q2.json", sha256: hash(file("claims/2026-Q2.json")) },
    ],
  });
});

test("a graph file without its claim counts stops the engine at open", async () => {
  const graph = JSON.parse(new TextDecoder().decode(file("graph.json")));
  delete graph.claims["2026-Q2"];
  const { read } = reader({ "graph.json": json(graph) }, { rehash: true });
  await assert.rejects(Graph.open(RelateDb, read), IntegrityError);
});
