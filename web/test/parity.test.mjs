// The browser engine must give the answers the Python package gives: every field, every refusal and
// every error message, with numbers equal to one part in a billion. expected.json comes from
// `python web/test/expected.py`.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import init, { RelateDb } from "@relate/relate-wasm";

import { ChannelRefused, Engine, InputError, chains, loops, scenario, stability, standing } from "../src/engine.js";
import { Graph } from "../src/graph.js";

const web = new URL("../", import.meta.url);
const read = async (name) => JSON.parse(readFileSync(new URL(`public/data/${name}`, web), "utf8"));
const expected = JSON.parse(readFileSync(new URL("test/expected.json", web), "utf8"));
const calls = { scenario, chains, loops, stability, standing };

await init({ module_or_path: readFileSync(new URL("node_modules/@relate/relate-wasm/relate_bg.wasm", web)) });
const engine = new Engine(await Graph.open(RelateDb, read), RelateDb);

function differences(actual, wanted, path = "$", out = []) {
  if (typeof wanted === "number" && typeof actual === "number") {
    const tolerance = Math.max(1e-9 * Math.abs(wanted), 1e-12);
    if (Math.abs(actual - wanted) > tolerance) out.push(`${path}: ${actual} != ${wanted}`);
  } else if (Array.isArray(wanted)) {
    if (!Array.isArray(actual) || actual.length !== wanted.length) {
      out.push(`${path}: length ${actual?.length} != ${wanted.length}`);
    } else {
      wanted.forEach((item, i) => differences(actual[i], item, `${path}[${i}]`, out));
    }
  } else if (wanted !== null && typeof wanted === "object") {
    const keys = new Set([...Object.keys(wanted), ...Object.keys(actual ?? {})]);
    for (const key of keys) differences(actual?.[key], wanted[key], `${path}.${key}`, out);
  } else if (actual !== wanted) {
    out.push(`${path}: ${JSON.stringify(actual)} != ${JSON.stringify(wanted)}`);
  }
  return out;
}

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
