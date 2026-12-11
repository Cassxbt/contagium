// The engine in real Chrome, in a worker: the same answers as Python, a statement timeout and a
// cancel that leave the page responsive and the engine usable, and the timing targets of the
// gate. Runs Chrome for Testing in a fresh temporary profile; set CONTAGIUM_CHROME to its binary.
// GATE=1 runs every recorded case instead of the quick set.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { after, before, test } from "node:test";

import { build } from "esbuild";
import { chromium } from "playwright-core";

import { serve } from "./browser/serve.mjs";
import { differences } from "../src/compare.js";

const web = new URL("../", import.meta.url);
const CHROME =
  process.env.CONTAGIUM_CHROME ??
  `${homedir()}/.cache/puppeteer/chrome/mac_arm-154.0.8037.57/chrome-mac-arm64/` +
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const STATEMENT_MS = 3_000;
const RUNAWAY = "MATCH (a:Jurisdiction), (b:Jurisdiction), (c:Jurisdiction), (d:Jurisdiction) RETURN count(*)";
const { quick, answers, store } = JSON.parse(readFileSync(new URL("test/expected.json", web), "utf8"));
const cases = process.env.GATE ? answers : answers.slice(0, quick);
const skip = existsSync(CHROME) ? false : `no Chrome for Testing at ${CHROME}`;

let server;
let browser;
let page;
const timing = {};

before(async () => {
  if (skip) return;
  await build({
    entryPoints: [new URL("src/worker.js", web).pathname],
    bundle: true,
    format: "esm",
    platform: "browser",
    outfile: new URL("test/browser/dist/worker.js", web).pathname,
    logLevel: "error",
  });
  server = await serve(new URL(".", web).pathname);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  page = await (await browser.newContext()).newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/test/browser/index.html`);
  await page.waitForFunction(() => window.ready);
  timing.readyMs = await page.evaluate(async (statementMs) => {
    await window.engine.open({
      wasm: "/node_modules/@relate/relate-wasm/relate_bg.wasm",
      data: `${location.origin}/public/data/`,
      statementMs,
    });
    return performance.now();
  }, STATEMENT_MS);
});

after(async () => {
  await browser?.close();
  server?.close();
  if (Object.keys(timing).length) console.log("timing (ms):", JSON.stringify(timing));
});

const ask = (name, ...args) => page.evaluate(([n, a]) => window.ask(n, ...a), [name, args]);
const timed = (name, ...args) =>
  page.evaluate(async ([n, a]) => {
    const start = performance.now();
    const answer = await window.ask(n, ...a);
    return { answer, ms: performance.now() - start };
  }, [name, args]);

test(`real Chrome gives Python's answers on ${cases.length} cases`, { skip }, async () => {
  const failures = [];
  for (const { case: call, ...wanted } of cases) {
    const found = await ask(...call);
    if (found.error) delete found.error.trapped;
    const diff = differences(found, wanted);
    if (diff.length) failures.push(`${JSON.stringify(call)}\n    ${diff.slice(0, 4).join("\n    ")}`);
  }
  assert.equal(failures.length, 0, `${failures.length} cases differ:\n${failures.slice(0, 10).join("\n")}`);
});

test("the timing targets hold", { skip }, async () => {
  timing.scenarioMs = (await timed("scenario", "2026-Q2", "IT", 0.3, null, false)).ms;
  timing.chainsMs = (await timed("chains", "2026-Q2", "IT", 0.3, "GB", null, false, 10)).ms;
  // on a fresh engine, so the quarter cannot have been loaded by the cases run before
  const { unloaded, loaded } = await withClient(async () => {
    const client = new EngineClient("/test/browser/dist/worker.js");
    await client.open(settings);
    const time = async () => {
      const start = performance.now();
      await client.call("scenario", "2017-Q3", "IT", 0.3, null, false);
      return performance.now() - start;
    };
    const first = await time();
    const second = await time();
    client.close();
    return { unloaded: first, loaded: second };
  });
  timing.quarterSwitchMs = unloaded - loaded;
  assert.ok(timing.quarterSwitchMs > 0, `loading a quarter measured ${timing.quarterSwitchMs} ms`);
  assert.ok(timing.readyMs <= 4_000, `ready after ${timing.readyMs} ms`);
  assert.ok(timing.scenarioMs <= 1_500, `scenario took ${timing.scenarioMs} ms`);
  assert.ok(timing.chainsMs <= 1_500, `chains took ${timing.chainsMs} ms`);
  assert.ok(timing.quarterSwitchMs <= 800, `switching quarter took ${timing.quarterSwitchMs} ms`);
});

test("the responsiveness check can see a blocked page", { skip }, async () => {
  const stall = await page.evaluate(async () => {
    await new Promise((wait) => setTimeout(wait, 50));
    window.stall = 0;
    const until = performance.now() + 120;
    while (performance.now() < until);
    await new Promise((wait) => setTimeout(wait, 50));
    return window.stall;
  });
  assert.ok(stall >= 100, `longest stall ${stall} ms`);
});

// In its own context, so the only engine it sees is the one it opens: other tests start engines too.
test("each quarter's claims are fetched once, by the worker", { skip }, async () => {
  const context = await browser.newContext();
  const fetched = [];
  context.on("request", (request) => fetched.push(request.url()));
  try {
    const own = await context.newPage();
    await own.goto(`http://127.0.0.1:${server.address().port}/test/browser/index.html`);
    await own.waitForFunction(() => window.ready);
    const answers = await own.evaluate(async () => {
      await window.engine.open({ wasm: "/node_modules/@relate/relate-wasm/relate_bg.wasm", data: `${location.origin}/public/data/` });
      const found = [];
      for (const quarter of ["2018-Q2", "2018-Q2", "2021-Q3"]) found.push(await window.ask("scenario", quarter, "US", 0.3, null, false));
      return found;
    });
    assert.ok(answers.every((answer) => answer.result));
    const claims = fetched.filter((url) => url.includes("/claims/")).map((url) => url.split("/claims/")[1]);
    assert.deepEqual(claims.sort(), ["2018-Q2.json", "2021-Q3.json", "2026-Q2.json"]);
  } finally {
    await context.close();
  }
});

test("a runaway statement times out without blocking the page", { skip }, async () => {
  await page.evaluate(() => (window.stall = 0));
  const { answer, ms } = await timed("cypher", RUNAWAY);
  timing.timeoutMs = ms;
  assert.match(answer.error?.message ?? "", /timed out/);
  // Relate checks its deadline coarsely: 28 idle runs stopped at 1.15-1.62x the limit, and this
  // statement runs past 15 s when it does not stop. Twice the limit tells the two apart.
  assert.ok(ms <= 2 * STATEMENT_MS, `stopped after ${ms} ms`);
  timing.stallDuringRunawayMs = await page.evaluate(() => window.stall);
  assert.ok(timing.stallDuringRunawayMs <= 50, `the page stalled ${timing.stallDuringRunawayMs} ms`);
  assert.ok((await ask("scenario", "2026-Q2", "IT", 0.3, null, false)).result);
});

test("the page can cancel a running statement and keep working", { skip }, async () => {
  const { answer, ms, restartMs } = await page.evaluate(async (runaway) => {
    const pending = window.ask("cypher", runaway);
    await new Promise((wait) => setTimeout(wait, 300));
    const start = performance.now();
    const restarted = window.engine.cancel();
    const answer = await pending;
    const ms = performance.now() - start;
    await restarted;
    return { answer, ms, restartMs: performance.now() - start };
  }, RUNAWAY);
  timing.cancelMs = ms;
  timing.restartAfterCancelMs = restartMs;
  assert.match(answer.error?.message ?? "", /cancelled/);
  assert.ok(ms <= 1_000, `cancelled after ${ms} ms`);
  assert.ok(restartMs <= 4_000, `usable again after ${restartMs} ms`);
  assert.ok((await ask("scenario", "2026-Q2", "IT", 0.3, null, false)).result);
});

test("Cypher typed by a person cannot write, and reads the quarters it names", { skip }, async () => {
  const answer = await ask("cypher", "CREATE (:Evil) RETURN 1");
  assert.match(answer.error?.message ?? "", /read access mode|not allowed/i);
  const evil = await ask("cypher", "MATCH (e:Evil) RETURN count(e) AS n");
  assert.deepEqual(evil.result.rows, [{ n: 0 }]);
  const count = "MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n";
  const before = (await ask("cypher", count, { q: "2010-Q2" })).result;
  assert.deepEqual([before.rows[0].n, before.claims_loaded.includes("2010-Q2")], [0, false]);
  const after = (await ask("cypher", count, { q: "2010-Q2" }, ["2010-Q2"])).result;
  assert.deepEqual([after.rows[0].n > 0, after.claims_loaded.includes("2010-Q2")], [true, true]);
});

/** Run `body` in the page with a fresh engine client; returns what it returns. */
const withClient = (body, arg) =>
  page.evaluate(
    async ([source, value]) => {
      const settings = {
        wasm: "/node_modules/@relate/relate-wasm/relate_bg.wasm",
        data: `${location.origin}/public/data/`,
      };
      const settle = (promise) =>
        promise.then(
          (result) => ({ result }),
          (error) => ({ error: { type: error.type, message: error.message } }),
        );
      const run = new Function("EngineClient", "settings", "settle", "value", `return (${source})()`);
      return run(window.EngineClient, settings, settle, value);
    },
    [body.toString(), arg],
  );

test("every request settles when the engine cannot start", { skip }, async () => {
  const missing = await withClient(async () => {
    const client = new EngineClient("/test/browser/dist/missing.js");
    const start = performance.now();
    const opened = await settle(client.open(settings));
    const called = await settle(client.call("loops", null, 5));
    return { opened, called, ms: performance.now() - start, state: client.state };
  });
  assert.equal(missing.opened.error?.type, "EngineFailed");
  assert.equal(missing.called.error?.type, "EngineFailed");
  assert.equal(missing.state, "failed");
  assert.ok(missing.ms < 5_000, `settled after ${missing.ms} ms`);
  const stalled = await withClient(async () => {
    const client = new EngineClient("/test/browser/dist/worker.js");
    const start = performance.now();
    const opened = await settle(client.open({ ...settings, data: `${location.origin}/stall/`, fetchMs: 1_000 }));
    return { opened, ms: performance.now() - start };
  });
  assert.match(stalled.opened.error?.message ?? "", /timed out|abort/i);
  assert.ok(stalled.ms < 5_000, `settled after ${stalled.ms} ms`);
});

test("close, cancel and a second open settle every waiting request", { skip }, async () => {
  const outcome = await withClient(async () => {
    const client = new EngineClient("/test/browser/dist/worker.js");
    const early = await settle(client.call("loops", null, 5));
    const cancelEarly = await client.cancel();
    const first = settle(client.open(settings));
    const second = settle(client.open(settings));
    const [firstOpen, secondOpen] = await Promise.all([first, second]);
    const runaway = "MATCH (a:Jurisdiction), (b:Jurisdiction), (c:Jurisdiction), (d:Jurisdiction) RETURN count(*)";
    const pending = settle(client.call("cypher", runaway));
    await new Promise((wait) => setTimeout(wait, 200));
    client.close();
    const closed = await pending;
    const afterClose = await settle(client.call("loops", null, 5));
    await client.open(settings);
    const working = await settle(client.call("loops", null, 5));
    const beforeCancel = settle(client.call("cypher", "RETURN 7 AS n", null, []));
    await client.cancel();
    const beforeOpen = settle(client.call("cypher", "RETURN 7 AS n", null, []));
    await client.open(settings);
    const raced = [await beforeCancel, await beforeOpen];
    client.close();
    await client.cancel();
    return { early, cancelEarly, firstOpen, secondOpen, closed, afterClose, working, raced, last: client.state };
  });
  assert.equal(outcome.early.error?.type, "Closed");
  assert.equal(outcome.cancelEarly, undefined);
  assert.equal(outcome.firstOpen.error?.type, "Restarted");
  assert.ok(outcome.secondOpen.result?.latest);
  assert.equal(outcome.closed.error?.type, "Closed");
  assert.equal(outcome.afterClose.error?.type, "Closed");
  assert.ok(outcome.working.result?.loops?.length);
  assert.deepEqual(outcome.raced.map((r) => r.error?.type), ["Cancelled", "Restarted"]);
  assert.equal(outcome.last, "closed");
});

test("damaged data stops the engine with an integrity error, and a retry recovers", { skip }, async () => {
  const route = "**/public/data/claims/2026-Q2.json";
  await page.route(route, (request) => request.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  const damaged = await withClient(async () => {
    const client = new EngineClient("/test/browser/dist/worker.js");
    const opened = await settle(client.open(settings));
    window.retryClient = client;
    return opened;
  });
  await page.unroute(route);
  assert.equal(damaged.error?.type, "IntegrityError");
  assert.match(damaged.error.message, /does not match its manifest/);
  const recovered = await page.evaluate(async () => {
    const client = window.retryClient;
    await client.open({ wasm: "/node_modules/@relate/relate-wasm/relate_bg.wasm", data: `${location.origin}/public/data/` });
    const answer = await client.call("scenario", "2026-Q2", "IT", 0.3, null, false);
    client.close();
    return answer.first_round_loss_usd_m;
  });
  assert.equal(recovered, 289796.9);
});

test("a start reports each step as it ends, and the tab counts what it has loaded", { skip }, async () => {
  const { steps, counts } = await withClient(async () => {
    const client = new EngineClient("/test/browser/dist/worker.js");
    const steps = [];
    client.onprogress = (progress) => steps.push(progress);
    await client.open(settings);
    const counts = await client.call("counts");
    client.close();
    return { steps, counts };
  });
  assert.deepEqual(steps.map((s) => s.step), ["wasm", "graph", "claims"]);
  assert.ok(steps.every((s, i) => s.ms > 0 && (i === 0 || s.ms >= steps[i - 1].ms)), JSON.stringify(steps));
  assert.equal(steps[1].relationships.CLAIM, undefined);
  assert.equal(steps[2].quarter, "2026-Q2");
  assert.deepEqual(counts, steps[2].counts);
  assert.deepEqual(counts.nodes, store.nodes);
  assert.deepEqual(counts.relationships, { ...store.relationships, CLAIM: store.claims_latest });
  assert.equal(counts.claims_in_archive, store.relationships.CLAIM);
  assert.deepEqual(counts.claims_loaded, ["2026-Q2"]);
  const exposures = await ask("exposures");
  assert.equal(exposures.result.length, store.relationships.EXPOSURE);
  assert.deepEqual(Object.keys(exposures.result[0]).sort(), ["a", "b", "quarter", "w"]);
});

test("a traced answer lists every statement the engine ran, each one of its own", { skip }, async () => {
  const { result, trace } = await page.evaluate(() => window.engine.traced("scenario", "2026-Q2", "IT", 0.3, null, false));
  const count = Object.fromEntries(trace.map((t) => [t.name, t.count]));
  assert.equal(count.REVERBERATE, result.rounds.reverberating, JSON.stringify(trace));
  for (const name of ["FIRST_ROUND", "SCRATCH_NODES", "SCRATCH_EDGES", "RESULT", "HOLDERS", "MISSING_LINKS"]) {
    assert.ok(count[name] >= 1, `${name} is not in ${JSON.stringify(trace)}`);
  }
  assert.equal(count["typed Cypher"], undefined);
  const cut = await page.evaluate(() => window.engine.traced("scenario", "2026-Q2", "IT", 0.3, [["GB", "FR"]], false));
  assert.equal(Object.fromEntries(cut.trace.map((t) => [t.name, t.count])).SEVER, 2);
});
