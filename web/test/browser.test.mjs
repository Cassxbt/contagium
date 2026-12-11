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
import { differences } from "./compare.mjs";

const web = new URL("../", import.meta.url);
const CHROME =
  process.env.CONTAGIUM_CHROME ??
  `${homedir()}/.cache/puppeteer/chrome/mac_arm-154.0.8037.57/chrome-mac-arm64/` +
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const STATEMENT_MS = 3_000;
const RUNAWAY = "MATCH (a:Jurisdiction), (b:Jurisdiction), (c:Jurisdiction), (d:Jurisdiction) RETURN count(*)";
const { quick, answers } = JSON.parse(readFileSync(new URL("test/expected.json", web), "utf8"));
const cases = process.env.GATE ? answers : answers.slice(0, quick);
const skip = existsSync(CHROME) ? false : `no Chrome for Testing at ${CHROME}`;

let server;
let browser;
let page;
const timing = {};
const requests = [];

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
  const context = await browser.newContext();
  context.on("request", (request) => requests.push(request.url()));
  page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/test/browser/index.html`);
  await page.waitForFunction(() => window.ready);
  timing.readyMs = await page.evaluate(async () => {
    await window.engine.open({
      wasm: "/node_modules/@relate/relate-wasm/relate_bg.wasm",
      data: `${location.origin}/public/data/`,
      statementMs: 3_000,
    });
    return performance.now();
  });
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
  const unloaded = (await timed("scenario", "2017-Q3", "IT", 0.3, null, false)).ms;
  const loaded = (await timed("scenario", "2017-Q3", "IT", 0.3, null, false)).ms;
  timing.quarterSwitchMs = unloaded - loaded;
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

test("each quarter's claims are fetched once, by the worker", { skip }, async () => {
  for (const quarter of ["2018-Q2", "2018-Q2", "2021-Q3"]) {
    assert.ok((await ask("scenario", quarter, "US", 0.3, null, false)).result);
  }
  const claims = requests.filter((url) => url.includes("/claims/"));
  assert.equal(claims.length, new Set(claims).size, claims.join("\n"));
  assert.ok(claims.some((url) => url.endsWith("/claims/2021-Q3.json")));
});

test("a runaway statement times out without blocking the page", { skip }, async () => {
  await page.evaluate(() => (window.stall = 0));
  const { answer, ms } = await timed("cypher", RUNAWAY);
  timing.timeoutMs = ms;
  assert.match(answer.error?.message ?? "", /timed out/);
  assert.ok(ms <= STATEMENT_MS + 1_000, `stopped after ${ms} ms`);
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

test("Cypher typed by a person cannot write", { skip }, async () => {
  const answer = await ask("cypher", "CREATE (:Evil) RETURN 1");
  assert.match(answer.error?.message ?? "", /read access mode|not allowed/i);
  const count = await ask("cypher", "MATCH (e:Evil) RETURN count(e) AS n");
  assert.deepEqual(count.result, [{ n: 0 }]);
});
