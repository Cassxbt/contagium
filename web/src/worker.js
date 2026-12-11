// The engine in a Web Worker, so a long query never blocks the page. The page talks to it through
// client.js.

import init, { RelateDb } from "@relate/relate-wasm";
import { isWasmTrap } from "@relate/relate-wasm/trap.js";

import { ChannelRefused, Engine, InputError, chains, loops, network, scenario, stability, standing } from "./engine.js";
import { Graph } from "./graph.js";

const answers = { scenario, chains, loops, stability, standing, network };
let engine;
let graph;

async function open({ wasm, data, statementMs, fetchMs }) {
  const get = async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(fetchMs) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
  };
  await init({ module_or_path: await get(wasm) });
  const read = async (name) => new Uint8Array(await (await get(new URL(name, data))).arrayBuffer());
  graph = await Graph.open(RelateDb, read, { statementMs });
  engine = new Engine(graph, RelateDb);
  const latest = engine.latestQuarter();
  await graph.claims(latest);
  return { latest, quarters: graph.quarters };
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
    else if (call === "cypher") result = await graph.read(...args);
    else result = await answers[call](engine, ...args);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: describe(error) });
  }
};
