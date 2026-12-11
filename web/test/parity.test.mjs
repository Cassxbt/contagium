// The browser engine must give the answers the Python package gives: every field, every refusal and
// every error message, with numbers equal to one part in a billion. expected.json comes from
// `python web/test/expected.py`.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import init, { RelateDb } from "@relate/relate-wasm";

import {
  ChannelRefused,
  Engine,
  InputError,
  chains,
  exactSum,
  loops,
  network,
  scenario,
  stability,
  standing,
} from "../src/engine.js";
import { Graph } from "../src/graph.js";
import { differences } from "../src/compare.js";

const web = new URL("../", import.meta.url);
const read = async (name) => new Uint8Array(readFileSync(new URL(`public/data/${name}`, web)));
const { answers: expected, sums } = JSON.parse(readFileSync(new URL("test/expected.json", web), "utf8"));
const calls = { scenario, chains, loops, stability, standing, network };

await init({ module_or_path: readFileSync(new URL("node_modules/@relate/relate-wasm/relate_bg.wasm", web)) });
const engine = new Engine(await Graph.open(RelateDb, read), RelateDb);

async function answer([name, ...args]) {
  try {
    return { result: await calls[name](engine, ...args) };
  } catch (error) {
    if (error instanceof ChannelRefused) {
      return { error: { type: "ChannelRefused", refusal: error.refusal, message: error.message } };
    }
    if (error instanceof InputError) return { error: { type: "InputError", message: error.message } };
    throw error;
  }
}

test(`the browser engine matches the Python package on ${expected.length} cases`, async () => {
  const failures = [];
  for (const { case: call, ...wanted } of expected) {
    const found = differences(await answer(call), wanted);
    if (found.length) failures.push(`${JSON.stringify(call)}\n    ${found.slice(0, 5).join("\n    ")}`);
  }
  assert.equal(failures.length, 0, `${failures.length} cases differ:\n${failures.slice(0, 20).join("\n")}`);
});

test(`the exact sum gives math.fsum's float, bit for bit, on ${sums.length} arrays`, () => {
  const differ = sums.filter(([values, fsum]) => !Object.is(exactSum(values), fsum));
  assert.deepEqual(differ, []);
});
