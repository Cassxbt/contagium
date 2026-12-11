// The engine client's lifecycle against a scripted stand-in for the worker: every request settles
// once, on the engine it was made for, whatever restarts, cancels or traps happen around it.

import assert from "node:assert/strict";
import { test } from "node:test";

import { EngineClient } from "../src/client.js";

const workers = [];
let reply = () => ({ result: "ok" });

globalThis.Worker = class {
  received = [];

  constructor() {
    workers.push(this);
  }

  postMessage({ id, call, args }) {
    this.received.push(call);
    setTimeout(() => {
      if (this.terminated) return;
      const answer = reply(call, args);
      if (answer) this.onmessage({ data: { id, ...answer } });
    });
  }

  terminate() {
    this.terminated = true;
  }
};

const settings = { wasm: "relate.wasm", data: "data/" };
const outcome = (promise) => promise.then((result) => ({ result }), (error) => ({ type: error.type }));

function fresh(script = () => ({ result: "ok" })) {
  workers.length = 0;
  reply = script;
  return new EngineClient("worker.js");
}

test("a request made just before a cancel is cancelled, never sent to the new engine", async () => {
  const client = fresh();
  await client.open(settings);
  const pending = outcome(client.call("standing", "2026-Q2", "IT"));
  await client.cancel();
  assert.deepEqual(await pending, { type: "Cancelled" });
  assert.deepEqual(workers[1].received, ["open"]);
  assert.deepEqual(await client.call("standing", "2026-Q2", "IT"), "ok");
});

test("a request made just before a restart is rejected as restarted", async () => {
  const client = fresh();
  await client.open(settings);
  const pending = outcome(client.call("standing", "2026-Q2", "IT"));
  await client.open(settings);
  assert.deepEqual(await pending, { type: "Restarted" });
  assert.deepEqual(workers[1].received, ["open"]);
});

test("a request made while the engine opens waits for it", async () => {
  const client = fresh();
  const opening = client.open(settings);
  const pending = client.call("standing", "2026-Q2", "IT");
  await opening;
  assert.equal(await pending, "ok");
  assert.deepEqual(workers[0].received, ["open", "standing"]);
});

test("a request to an engine that failed to start is rejected as failed", async () => {
  const client = fresh(() => ({ error: { type: "Error", message: "HTTP 404" } }));
  await assert.rejects(client.open(settings), { type: "Error" });
  assert.deepEqual(await outcome(client.call("standing", "2026-Q2", "IT")), { type: "EngineFailed" });
  assert.equal(client.state, "failed");
});

test("a trap while the engine starts fails it once instead of restarting forever", async () => {
  const client = fresh(() => ({ error: { type: "RuntimeError", message: "unreachable", trapped: true } }));
  await assert.rejects(client.open(settings), { type: "RuntimeError", trapped: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(client.state, "failed");
  assert.equal(workers.length, 1);
});

test("a trap in a request restarts the engine: the request and its siblings are rejected", async () => {
  const client = fresh((call, args) => {
    if (call === "cypher" && args[0] === "trap") {
      return { error: { type: "RuntimeError", message: "unreachable", trapped: true } };
    }
    if (call === "cypher") return undefined;
    return { result: "ok" };
  });
  await client.open(settings);
  const sibling = outcome(client.call("cypher", "slow"));
  assert.deepEqual(await outcome(client.call("cypher", "trap")), { type: "RuntimeError" });
  assert.deepEqual(await sibling, { type: "Restarted" });
  assert.equal(await client.call("standing", "2026-Q2", "IT"), "ok");
  assert.equal(workers.length, 2);
});

test("cancel after close leaves the engine closed", async () => {
  const client = fresh();
  await client.open(settings);
  client.close();
  await client.cancel();
  assert.equal(client.state, "closed");
  assert.equal(workers.length, 1);
  assert.deepEqual(await outcome(client.call("standing", "2026-Q2", "IT")), { type: "Closed" });
});

test("progress reaches the page from the current engine only", async () => {
  const client = fresh();
  const seen = [];
  client.onprogress = (progress) => seen.push(progress.step);
  const opening = client.open(settings);
  workers[0].onmessage({ data: { progress: { step: "wasm", ms: 1 } } });
  await opening;
  const replaced = workers[0];
  await client.open(settings);
  replaced.onmessage({ data: { progress: { step: "from the old engine", ms: 2 } } });
  workers[1].onmessage({ data: { progress: { step: "graph", ms: 3 } } });
  assert.deepEqual(seen, ["wasm", "graph"]);
});

test("a traced call returns what the engine ran for it, and a plain call only the answer", async () => {
  const client = fresh((call) => ({ result: `${call} done`, trace: [{ name: "REVERBERATE", count: 44, ms: 12 }] }));
  await client.open(settings);
  assert.equal(await client.call("scenario"), "scenario done");
  assert.deepEqual(await client.traced("scenario"), {
    result: "scenario done",
    trace: [{ name: "REVERBERATE", count: 44, ms: 12 }],
  });
});
