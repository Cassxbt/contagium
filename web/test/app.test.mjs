// The built site in real Chrome: every figure the opening screen states is the Python package's,
// nothing is shown before the engine answers, and a change of scenario reaches the screen whole.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import { build } from "vite";

import { bn, points, share as percent, signedBn } from "../app/model.ts";
import { serve } from "./browser/serve.mjs";

const web = new URL("../", import.meta.url);
const CHROME =
  process.env.CONTAGIUM_CHROME ??
  `${homedir()}/.cache/puppeteer/chrome/mac_arm-154.0.8037.57/chrome-mac-arm64/` +
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const skip = existsSync(CHROME) ? false : `no Chrome for Testing at ${CHROME}`;

const { answers } = JSON.parse(readFileSync(new URL("test/expected.json", web), "utf8"));
const find = (call) => answers.find((a) => JSON.stringify(a.case) === JSON.stringify(call)).result;
const base = find(["scenario", "2026-Q2", "IT", 0.3, null, false]);
const cut = find(["scenario", "2026-Q2", "it", 0.3, [["gb", "fr"]], false]);
const route = find(["chains", "2026-Q2", "IT", 0.3, "GB", null, false, 10]).chains[0];
const gb = (scenario) => scenario.systems.find((s) => s.code === "GB");
const recorded = JSON.parse(readFileSync(new URL("public/verify.json", web), "utf8")).answers.length;

let server;
let browser;

before(async () => {
  if (skip) return;
  await build({ root: new URL(".", web).pathname, logLevel: "error" });
  server = await serve(new URL("dist", web).pathname);
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function open({ delay, path = "/", viewport = { width: 1440, height: 900 }, reducedMotion } = {}) {
  const page = await browser.newPage({ viewport, reducedMotion });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  if (delay) await page.route("**/data/claims/2026-Q2.json", async (route) => {
    await new Promise((wait) => setTimeout(wait, delay));
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${server.address().port}${path}`);
  return { page, errors };
}

test("the opening screen states the Python package's figures", { skip }, async () => {
  const { page, errors } = await open();
  await page.waitForSelector(".sentence-route", { timeout: 30_000 });
  const copy = await page.locator(".copy").innerText();
  assert.deepEqual(route.chain, ["GB", "FR", "IT"]);
  for (const figure of [
    percent(gb(base).first_round),
    percent(gb(base).reverberating),
    percent(gb(cut).reverberating),
    bn(base.total_loss_usd_m.single_pass),
    bn(base.total_loss_usd_m.reverberating),
    percent(gb(base).single_pass),
    `${base.rounds.reverberating} rounds`,
    `${base.coverage.excluded_holders.length} others hold claims on Italy`,
    `${base.coverage.missing_interbank_links.length} links between modelled systems were never published`,
  ]) {
    assert.ok(copy.includes(figure), `${figure} is not on the screen:\n${copy}`);
  }
  assert.match(copy, /banks headquartered in the United Kingdom would lose 1\.9% of their capital directly, and 25\.5%/);
  const hook = await page.locator(".hook").innerText();
  assert.ok(hook.includes(percent(gb(base).first_round)) && hook.includes(percent(gb(base).reverberating)), hook);
  const trace = await page.locator(".trace-line").innerText();
  assert.match(trace, /^Relate ran \d{3,} Cypher statements in this tab for what is on screen/, trace);
  assert.match(copy, /Their strongest route runs through France\./);
  const dock = await page.locator(".dock li").allInnerTexts();
  assert.equal(dock.length, base.coverage.excluded_holders.length);
  const nl = base.coverage.excluded_holders.find((h) => h.code === "NL");
  assert.ok(dock.some((row) => row.includes("NL") && row.includes(percent(nl.direct_share_not_propagated))));
  const proof = await page.locator(".proof").innerText();
  assert.match(proof, /2,841 CLAIMS LOADED IN THIS TAB · 187,545 IN THE ARCHIVE/i);
  assert.deepEqual(errors, []);
  await page.close();
});

test("removing the exposure shows the Python package's counterfactual", { skip }, async () => {
  const { page, errors } = await open();
  await page.waitForSelector(".sentence-route", { timeout: 30_000 });
  await page.click(".action");
  await page.waitForSelector(".delta");
  const delta = await page.locator(".delta").innerText();
  const change = cut.total_loss_usd_m.reverberating - base.total_loss_usd_m.reverberating;
  for (const figure of [
    bn(base.total_loss_usd_m.reverberating),
    bn(cut.total_loss_usd_m.reverberating),
    signedBn(change),
    points(gb(cut).reverberating - gb(base).reverberating),
  ]) {
    assert.ok(delta.includes(figure), `${figure} is not in: ${delta}`);
  }
  assert.equal(cut.first_round_loss_usd_m, base.first_round_loss_usd_m);
  assert.ok(delta.includes(`Direct loss unchanged at ${bn(base.first_round_loss_usd_m)}`));
  assert.match(await page.locator(".stamp").innerText(), /REMOVED GB→FR/i);
  assert.deepEqual(errors, []);
  await page.close();
});

test("no figure is shown before the engine has computed it", { skip }, async () => {
  const { page } = await open({ delay: 1_500 });
  await page.waitForSelector(".boot li");
  const copy = await page.locator(".copy").innerText();
  assert.doesNotMatch(copy, /\d+\.\d%|\$\d/, copy);
  assert.equal(await page.locator(".sentence").innerText(), "—");
  await page.waitForSelector(".sentence-route", { timeout: 30_000 });
  const steps = await page.locator(".boot li").count();
  assert.equal(steps, 0, "the boot log gives way to the answer");
  await page.close();
});

test("every frame during a change shows one answer, never a mix", { skip }, async () => {
  const { page } = await open();
  await page.waitForSelector(".sentence-route", { timeout: 30_000 });
  await page.evaluate(() => {
    window.samples = [];
    const sample = () => {
      const stamp = document.querySelector(".stamp")?.textContent ?? "";
      const figure = document.querySelector(".node-focus .node-figure")?.textContent ?? "";
      const delta = Boolean(document.querySelector(".delta"));
      window.samples.push({ stamp, figure, delta });
      if (window.samples.length < 600) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  for (let i = 0; i < 4; i++) {
    await page.click(".action");
    await page.waitForFunction((cut) => Boolean(document.querySelector(".delta")) === cut, i % 2 === 0);
  }
  const frames = await page.evaluate(() => window.samples);
  const mixed = frames.filter(({ stamp, figure, delta }) => {
    const isCut = /removed GB→FR/.test(stamp);
    return isCut !== delta || !figure.endsWith(isCut ? "7.0%" : "25.5%");
  });
  assert.ok(frames.length > 10);
  assert.deepEqual(mixed, []);
  await page.close();
});

test("the story shows one complete engine state at each scroll position", { skip }, async () => {
  const { page, errors } = await open();
  await page.waitForSelector(".story-track", { timeout: 30_000 });
  const wanted = [
    ["stage-night", percent(gb(base).first_round)],
    ["stage-night", `${percent(gb(base).first_round)} → ${percent(gb(base).single_pass)}`],
    ["stage-night", `${percent(gb(base).first_round)} → ${percent(gb(base).reverberating)}`],
    ["stage-board", `${percent(gb(base).first_round)} → ${percent(gb(base).reverberating)}`],
    ["stage-board", `${percent(gb(base).first_round)} → ${percent(gb(cut).reverberating)}`],
    ["stage-paper", `${percent(gb(base).first_round)} → ${percent(gb(base).reverberating)}`],
  ];
  for (const [i, [stage, figure]] of wanted.entries()) {
    await page.evaluate((i) => document.querySelectorAll(".story-track")[i].scrollIntoView({ block: "center" }), i);
    await page.waitForFunction(
      ([stage, figure]) =>
        document.querySelector(".story")?.classList.contains(stage) &&
        document.querySelector(".story-figure .node-focus .node-figure")?.textContent === figure,
      [stage, figure],
      { timeout: 5_000 },
    );
  }
  assert.deepEqual(errors, []);
  await page.close();
});

test("an instrument link reproduces its result, and a bad link says what is wrong", { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const port = server.address().port;
  await page.goto(`http://127.0.0.1:${port}/app?v=1&q=2026-Q2&x=IT&h=0.3&fail=0&cut=GB>FR`);
  await page.waitForSelector(".ledger tbody tr", { timeout: 30_000 });
  const row = await page.locator(".ledger tbody tr", { hasText: "United Kingdom" }).first().innerText();
  assert.ok(row.includes(percent(gb(cut).reverberating)), row);
  assert.match(await page.locator(".stamp").innerText(), /REMOVED GB→FR/i);
  await page.goto(`http://127.0.0.1:${port}/app?h=2&h=0.5&zoom=1`);
  const alert = await page.locator(".instrument > .refusal").innerText();
  assert.match(alert, /zoom is not a setting/);
  assert.match(alert, /h is given 2 times/);
  await page.close();
});

test("every attack on /judges is blocked by the engine, and nothing is written", { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/judges`);
  await page.waitForSelector(".truth-ready", { timeout: 30_000 });
  await page.click("text=Run all eight");
  await page.waitForSelector(".answer", { timeout: 60_000 });
  assert.equal(await page.locator(".judges .state-line").innerText(), "8 of 8 blocked as expected");
  assert.match(await page.locator(".answer").innerText(), /Nodes the write attempt created: 0\./);
  await page.close();
});

test("/verify recomputes the recorded answers in the tab, and the story says so", { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/verify`);
  await page.waitForSelector("text=Recompute them here", { timeout: 30_000 });
  await page.waitForFunction(() => !document.querySelector(".verify .action")?.disabled, null, { timeout: 30_000 });
  await page.click("text=Recompute them here");
  await page.waitForFunction(
    (n) => new RegExp(`^${n} of ${n} recomputed here match$`).test(document.querySelector(".verify .state-line")?.textContent ?? ""),
    recorded,
    { timeout: 120_000 },
  );
  await page.click("text=Story");
  await page.waitForSelector(".colophon", { timeout: 30_000 });
  assert.match(
    await page.locator(".colophon-block").nth(2).innerText(),
    new RegExp(`${recorded} of ${recorded} recorded Python answers recomputed in this tab and matched`),
  );
  await page.close();
});

test("removing a link keeps the reader where they are, and the keyboard can do it", { skip }, async () => {
  const { page, errors } = await open({ path: "/app?x=IT&h=0.3" });
  await page.waitForSelector(".ledger tbody tr", { timeout: 30_000 });
  await page.locator(".remove-link select").selectOption("GB>FR");
  await page.locator(".remove-link button").scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, 400));
  await page.locator(".remove-link button").focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /REMOVED GB→FR/i.test(document.querySelector(".result .stamp")?.textContent ?? ""), null, { timeout: 30_000 });
  assert.ok((await page.evaluate(() => scrollY)) > 300, "the page did not jump to the top");
  const row = await page.locator(".ledger tbody tr", { hasText: "United Kingdom" }).first().innerText();
  assert.ok(row.includes(percent(gb(cut).reverberating)), row);
  assert.deepEqual(errors, []);
  await page.close();
});

test("nothing can write the URL before the engine knows its quarters", { skip }, async () => {
  const { page } = await open({ path: "/app", delay: 3_000 });
  await page.waitForSelector(".rail-fields");
  assert.equal(await page.locator(".rail-fields").evaluate((f) => f.disabled), true);
  await page.locator(".check input").click({ force: true });
  assert.equal(new URL(page.url()).search, "");
  await page.waitForSelector(".ledger tbody tr", { timeout: 30_000 });
  await page.locator(".check input").click();
  await page.waitForFunction(() => location.search.includes("fail=1"));
  assert.match(new URL(page.url()).search, /q=2026-Q2/);
  await page.close();
});

test("the stacked story keeps the night chapter dark and its three states live", { skip }, async () => {
  for (const options of [{ viewport: { width: 390, height: 844 } }, { reducedMotion: "reduce" }]) {
    const { page, errors } = await open(options);
    await page.waitForSelector(".chapter-block", { timeout: 30_000 });
    const night = page.locator(".chapter-block").first();
    assert.equal(await night.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(22, 10, 7)");
    for (const [label, figure] of [
      ["Direct", percent(gb(base).first_round)],
      ["One pass", `${percent(gb(base).first_round)} → ${percent(gb(base).single_pass)}`],
      ["Keeps circulating", `${percent(gb(base).first_round)} → ${percent(gb(base).reverberating)}`],
    ]) {
      await night.getByRole("button", { name: label, exact: true }).click();
      assert.equal(await night.getByRole("button", { name: label, exact: true }).getAttribute("aria-pressed"), "true");
      assert.equal(await night.locator(".node-focus .node-figure").textContent(), figure);
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test("no page scrolls sideways on a phone", { skip }, async () => {
  for (const path of ["/", "/app", "/judges", "/verify"]) {
    const { page } = await open({ path, viewport: { width: 390, height: 844 } });
    await page.waitForSelector(".truth-ready", { timeout: 30_000 });
    await page.waitForTimeout(500);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(wide <= 390, `${path} is ${wide} px wide`);
    await page.close();
  }
});

test("the route queries in chapter 02 show their rows where the reader can see them", { skip }, async () => {
  const { page, errors } = await open();
  await page.waitForSelector(".story-track", { timeout: 30_000 });
  await page.evaluate(() => document.querySelectorAll(".story-track")[3].scrollIntoView({ block: "center" }));
  const run = page.locator(".query").filter({ hasText: "Route traversal" }).getByRole("button", { name: "Run" });
  await run.click();
  const answer = page.locator(".query").filter({ hasText: "Route traversal" }).locator(".answer");
  await answer.waitFor({ state: "visible", timeout: 10_000 });
  assert.match(await answer.innerText(), /^4 rows · \d+ ms · FR /);
  assert.equal(await page.locator(".query summary button").count(), 0, "no button inside a summary");
  assert.deepEqual(errors, []);
  await page.close();
});

test("on /app the drawn route can be clicked away, and after a cut the figure draws the route that remains", { skip }, async () => {
  const { page, errors } = await open({ path: "/app?x=IT&h=0.3" });
  await page.waitForSelector(".leg-hit", { timeout: 30_000 });
  await page.locator(".leg-hit").first().click({ force: true });
  await page.waitForFunction(() => /cut=GB(>|%3E)FR/.test(location.search), null, { timeout: 10_000 });
  await page.waitForFunction(() => /REMOVED GB→FR/i.test(document.querySelector(".result .stamp")?.textContent ?? ""), null, { timeout: 30_000 });
  const sentence = await page.locator(".result .sentence-route").innerText();
  assert.match(sentence, /their own claims on Italy/);
  assert.equal(await page.locator(".result .leg-cut").count(), 1, "the removed link is drawn, dashed");
  assert.equal(await page.locator(".result .leg").count(), 2, "the remaining route (Italy to the UK) and the removed link");
  const labels = (await page.locator(".result .leg-label tspan:first-child").allTextContents()).sort();
  assert.deepEqual(labels, ["GB on FR · removed", "GB on IT"], "the figure draws the route the sentence names");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a re-run note belongs to the scenario it was run on", { skip }, async () => {
  const { page } = await open({ path: "/app?x=IT&h=0.3" });
  await page.waitForSelector(".details", { timeout: 30_000 });
  await page.getByRole("button", { name: /Re-run this scenario/ }).click();
  await page.locator(".details .hint", { hasText: "same as shown" }).waitFor({ timeout: 30_000 });
  await page.getByRole("button", { name: "United States 30%" }).click();
  await page.waitForFunction(() => /· US ·/.test(document.querySelector(".result .stamp")?.textContent ?? ""), null, { timeout: 30_000 });
  assert.equal(await page.locator(".details .hint", { hasText: "same as shown" }).count(), 0);
  await page.close();
});
