// The built site in real Chrome: every figure the opening screen states is the Python package's,
// nothing is shown before the engine answers, and a change of scenario reaches the screen whole.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { after, before, test } from "node:test";

import { chromium } from "playwright-core";
import { build } from "vite";

import { bn, percent, points, signedBn } from "../app/model.ts";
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

async function open({ delay } = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  if (delay) await page.route("**/data/claims/2026-Q2.json", async (route) => {
    await new Promise((wait) => setTimeout(wait, delay));
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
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
    `${base.rounds.reverberating} iterations`,
    `${base.coverage.excluded_holders.length} holders excluded`,
    `${base.coverage.missing_interbank_links.length} links unpublished`,
  ]) {
    assert.ok(copy.includes(figure), `${figure} is not on the screen:\n${copy}`);
  }
  assert.match(copy, /Banks in the United Kingdom lose 1\.9% of their equity directly, and 25\.5%/);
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
  assert.match(await page.locator(".stamp").innerText(), /CUT GB→FR/i);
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
    const isCut = /cut GB→FR/.test(stamp);
    return isCut !== delta || !figure.endsWith(isCut ? "7.0%" : "25.5%");
  });
  assert.ok(frames.length > 10);
  assert.deepEqual(mixed, []);
  await page.close();
});
