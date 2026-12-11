// The engine in a Web Worker, so a long query never blocks the page. The page talks to it through
// client.js.

import init, { RelateDb } from "@relate/relate-wasm";
import { isWasmTrap } from "@relate/relate-wasm/trap.js";

import { ChannelRefused, Engine, InputError, chains, loops, scenario, stability, standing } from "./engine.js";
import { Graph } from "./graph.js";

const answers = { scenario, chains, loops, stability, standing };
let engine;
let graph;

async function open({ wasm, data, statementMs }) {
  await init({ module_or_path: wasm });
  const read = async (name) => {
    const response = await fetch(new URL(name, data));
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    return response.json();
  };
  graph = await Graph.open(RelateDb, read, { statementMs });
  engine = new Engine(graph, RelateDb);
  const latest = engine.latestQuarter();
  await graph.claims(latest);
  return { latest };
}

function describe(error) {
  if (error instanceof ChannelRefused) {
    return { type: "ChannelRefused", refusal: error.refusal, message: error.message };
  }
  const type = error instanceof InputError ? "InputError" : (error?.name ?? "Error");
  return { type, message: String(error?.message ?? error), trapped: isWasmTrap(error) };
}

self.onmessage = async ({ data: { id, call, args } }) => {
  try {
    let result;
    if (call === "open") result = await open(...args);
    else if (call === "cypher") result = graph.read(...args);
    else if (call === "loaded") result = graph.loaded;
    else result = await answers[call](engine, ...args);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: describe(error) });
  }
};
