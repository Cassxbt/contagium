// A quarter's claims are fetched exactly once, even when several answers ask for it at the same
// time, and no statement that reads claims runs before its quarter's claims are in the graph.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import init, { RelateDb } from "@relate/relate-wasm";

import { Engine, chains, scenario } from "../src/engine.js";
import { Graph } from "../src/graph.js";

const web = new URL("../", import.meta.url);
await init({ module_or_path: readFileSync(new URL("node_modules/@relate/relate-wasm/relate_bg.wasm", web)) });

const fetched = [];
const read = async (name) => {
  if (name.startsWith("claims/")) fetched.push(name);
  await new Promise((wait) => setTimeout(wait, 20));
  return JSON.parse(readFileSync(new URL(`public/data/${name}`, web), "utf8"));
};
const graph = await Graph.open(RelateDb, read);
const early = [];
const query = graph.query.bind(graph);
graph.query = (cypher, params = null) => {
  const reads = /:CLAIM\b/.test(cypher) && !params?.rows;
  if (reads && !graph.loaded.includes(params?.q)) early.push(params?.q ?? "no quarter");
  return query(cypher, params);
};
const engine = new Engine(graph, RelateDb);

test("claims are fetched once per quarter and read only after they load", async () => {
  await Promise.all([
    scenario(engine, "2019-Q4", "IT", 0.3),
    scenario(engine, "2019-Q4", "US", 0.3),
    chains(engine, "2019-Q4", "IT", 0.3, "GB"),
    scenario(engine, "2015-Q1", "IT", 0.3),
  ]);
  await scenario(engine, "2019-Q4", "IT", 0.5);
  assert.deepEqual(fetched.sort(), ["claims/2015-Q1.json", "claims/2019-Q4.json"]);
  assert.deepEqual(early, []);
});

test("a quarter whose claims failed to arrive is fetched again next time", async () => {
  let fail = true;
  const flaky = await Graph.open(RelateDb, async (name) => {
    if (name.startsWith("claims/") && fail) throw new Error("offline");
    return read(name);
  });
  await assert.rejects(flaky.claims("2016-Q2"), /offline/);
  fail = false;
  await flaky.claims("2016-Q2");
  assert.deepEqual(flaky.loaded, ["2016-Q2"]);
});

test("a quarter that fails part way leaves no claims behind, and loads whole on retry", async () => {
  const QUARTER = "2012-Q1";
  const rows = JSON.parse(readFileSync(new URL(`public/data/claims/${QUARTER}.json`, web), "utf8"));
  let poison = true;
  const flaky = await Graph.open(
    RelateDb,
    async (name) => {
      if (name !== `claims/${QUARTER}.json`) return read(name);
      // the last row carries a value no property can hold, so the load fails after the rows
      // before it went in
      const bad = { ...rows.at(-1), props: { ...rows.at(-1).props, usd_m: { bad: 1 } } };
      return poison ? [...rows.slice(0, -1), bad] : rows;
    },
    { statementMs: 3_000 },
  );
  const count = () =>
    flaky.query("MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n", { q: QUARTER })[0].n;
  await assert.rejects(flaky.claims(QUARTER), /InvalidPropertyType/);
  assert.equal(count(), 0);
  poison = false;
  await flaky.claims(QUARTER);
  assert.equal(count(), rows.length);
  await flaky.claims(QUARTER);
  assert.equal(count(), rows.length);
});
