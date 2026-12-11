// The engine in a Web Worker, so a long query never blocks the page. The page talks to it through
// client.js.

import init, { RelateDb } from "@relate/relate-wasm";
import { isWasmTrap } from "@relate/relate-wasm/trap.js";

import { ChannelRefused, Engine, InputError, chains, loops, network, scenario, stability, standing } from "./engine.js";
import { Graph, trace } from "./graph.js";

const answers = { scenario, chains, loops, stability, standing, network };
let engine;
let graph;

// Each step of a start is reported as it ends, with the time since the start, so the page's boot
// log shows what happened rather than a script of what usually does.
async function open({ wasm, data, statementMs, fetchMs }) {
  const start = performance.now();
  const report = (step, detail) => self.postMessage({ progress: { step, ms: performance.now() - start, ...detail } });
  const get = async (url) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(fetchMs) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
  };
  await init({ module_or_path: await get(wasm) });
  report("wasm");
  const read = async (name) => new Uint8Array(await (await get(new URL(name, data))).arrayBuffer());
  graph = await Graph.open(RelateDb, read, { statementMs });
  engine = new Engine(graph, RelateDb);
  report("graph", graph.counts());
  const latest = engine.latestQuarter();
  await graph.claims(latest);
  report("claims", { quarter: latest, counts: graph.counts() });
  return { latest, quarters: graph.quarters };
}

function describe(error) {
  if (error instanceof ChannelRefused) {
    return { type: "ChannelRefused", refusal: error.refusal, message: error.message };
  }
  const type = error instanceof InputError ? "InputError" : (error?.name ?? "Error");
  return { type, message: String(error?.message ?? error), trapped: isWasmTrap(error) };
}

async function answer(id, call, args) {
  const ran = new Map();
  trace((name, ms) => {
    const seen = ran.get(name) ?? { name, count: 0, ms: 0 };
    ran.set(name, { name, count: seen.count + 1, ms: seen.ms + ms });
  });
  try {
    let result;
    if (call === "open") result = await open(...args);
    else if (call === "cypher") result = await graph.read(...args);
    else if (call === "counts") result = graph.counts();
    else if (call === "files") result = graph.files();
    else if (call === "exposures") result = engine.exposures();
    else result = await answers[call](engine, ...args);
    self.postMessage({ id, result, trace: [...ran.values()] });
  } catch (error) {
    self.postMessage({ id, error: describe(error) });
  } finally {
    trace(null);
  }
}

// One request at a time, so what a request's trace records is its own work and nothing else's.
let queue = Promise.resolve();
self.onmessage = ({ data: { id, call, args } }) => {
  queue = queue.then(() => answer(id, call, args));
};
