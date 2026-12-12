// The words and choices the page makes from an answer: which system it talks about, and sentences
// that never state more than the numbers beside them.

import assert from "node:assert/strict";
import { test } from "node:test";

import { bn, haircut, opening, percent, pickTarget, plain, points, reason, secondhand, share, signedBn } from "../app/model.ts";

const system = (code, first_round, reverberating) => ({ code, first_round, single_pass: first_round, reverberating });
const scenario = (systems, extra = {}) => ({
  quarter: "2026-Q2",
  epicenter: "IT",
  shock: 0.3,
  severed: [],
  epicenter_fails: false,
  systems,
  ...extra,
});
const names = { IT: "Italy", GB: "United Kingdom", FR: "France", ES: "Spain", US: "United States" };

test("the target is the system whose direct claims hide the most", () => {
  const found = scenario([system("FR", 0.245, 0.3591), system("GB", 0.01873, 0.2553), system("ES", 0.16, 0.267)]);
  assert.equal(pickTarget(found), "GB");
  assert.equal(secondhand(found.systems[1]), 0.2553 - 0.01873);
});

test("a tie goes to the larger final loss, then to the code", () => {
  assert.equal(pickTarget(scenario([system("FR", 0.1, 0.2), system("ES", 0.2, 0.3)])), "ES");
  assert.equal(pickTarget(scenario([system("FR", 0.1, 0.2), system("ES", 0.1, 0.2)])), "ES");
});

test("no secondhand loss means no target", () => {
  assert.equal(pickTarget(scenario([system("FR", 0.1, 0.1), system("ES", 0, 0)])), null);
  assert.equal(pickTarget(scenario([])), null);
});

test("figures are shown as the engine rounded them", () => {
  assert.equal(percent(0.01873), "1.9%");
  assert.equal(percent(0.2553), "25.5%");
  assert.equal(percent(0.07008), "7.0%");
  assert.equal(share(0.0004748842476521812), "0.047%");
  assert.equal(share(0.06931), "6.9%");
  assert.equal(share(0), "0.0%");
  assert.equal(bn(731045.2), "$731.0 bn");
  assert.equal(bn(289796.9), "$289.8 bn");
  assert.equal(signedBn(535345.9 - 731045.2), "−$195.7 bn");
  assert.equal(points(0.07008 - 0.2553), "−18.5 pp");
});

test("the opening sentence states the scenario, the target and both figures", () => {
  const base = scenario([system("FR", 0.245, 0.3591), system("GB", 0.01873, 0.2553)]);
  const cut = scenario([system("FR", 0.245, 0.3), system("GB", 0.01873, 0.07008)], { severed: [["GB", "FR"]] });
  const words = opening({ scenario: base, names, target: "GB", route: ["GB", "FR", "IT"], ifCut: cut });
  assert.equal(
    words.lead,
    "Hypothetical: if 30% of all claims on Italy were written off, banks headquartered in the United Kingdom " +
      "would lose 1.9% of their capital directly, and 25.5% once the losses pass between banking systems.",
  );
  assert.equal(
    words.route,
    "Their strongest route runs through France. Remove the United Kingdom's interbank claims on France, and " +
      "25.5% falls to 7.0%.",
  );
});

test("the sentence says so when there is no secondhand loss or no route", () => {
  const flat = scenario([system("FR", 0.1, 0.1)]);
  assert.equal(opening({ scenario: flat, names, target: null, route: null, ifCut: null }).lead,
    "Hypothetical: if 30% of all claims on Italy were written off. No secondhand loss in this scenario.");
  const base = scenario([system("GB", 0.01, 0.05)]);
  const words = opening({ scenario: base, names, target: "GB", route: null, ifCut: null });
  assert.equal(words.route, "No returned route.");
  const direct = opening({ scenario: base, names, target: "GB", route: ["GB", "IT"], ifCut: null });
  assert.equal(direct.route, "Their strongest route is their own claims on Italy.");
});

test("a failed epicenter is said to fail, not to take a haircut", () => {
  const failed = scenario([system("FR", 0.3, 0.4)], { epicenter_fails: true, epicenter: "US", shock: 0.5 });
  assert.match(
    opening({ scenario: failed, names, target: "FR", route: null, ifCut: null }).lead,
    /^Hypothetical: banks headquartered in the United States fail, and 50% of all other claims on the United States are written off\. Banks headquartered in France would lose 30\.0% of their capital from the write-off, and 40\.0% once the losses pass between banking systems, including their claims on the failed banks\./,
  );
});

test("a refusal's message is shown once beside its code", () => {
  const refusal = { refusal: "UNREPORTED_CAPITAL", message: "UNREPORTED_CAPITAL: JP's banking system cannot be failed in 2026-Q2" };
  assert.equal(plain(refusal), "JP's banking system cannot be failed in 2026-Q2");
  assert.equal(plain({ message: "shock is a haircut between 0 and 1" }), "shock is a haircut between 0 and 1");
});

test("a target outside the model is named as such, never as having no loss", () => {
  const base = scenario([system("GB", 0.01873, 0.2553)]);
  const words = opening({ scenario: base, names: { ...names, JP: "Japan" }, target: "JP", route: null, ifCut: null });
  assert.equal(words.lead, "Hypothetical: if 30% of all claims on Italy were written off. Japan is outside the model in this scenario, so it says nothing about Japan's loss.");
  assert.equal(words.route, null);
});

test("inputs and shares keep their digits, and a share at the model's cap says so", () => {
  assert.equal(haircut(0.3), "30%");
  assert.equal(haircut(0.3004), "30.04%");
  assert.equal(haircut(0.0001), "0.01%");
  const capped = opening({ scenario: scenario([system("CA", 1, 1)]), names: { ...names, CA: "Canada" }, target: "CA", route: null, ifCut: null });
  assert.match(capped.lead, /lose all of their capital directly \(the model's cap\)/);
  const tiny = opening({ scenario: scenario([system("CH", 0.00002, 0.0004)], { shock: 0.0001 }), names: { ...names, CH: "Switzerland" }, target: "CH", route: null, ifCut: null });
  assert.match(tiny.lead, /^Hypothetical: if 0\.01% of all claims on Italy were written off, banks headquartered in Switzerland would lose 0\.002% of their capital directly, and 0\.04%/);
  assert.equal(bn(2808200.4), "$2,808.2 bn");
  assert.equal(bn(4.354), "$4.4 m");
  assert.equal(bn(99.9), "$99.9 m");
  assert.equal(bn(100), "$0.1 bn");
  assert.equal(bn(0), "$0.0 bn");
  assert.equal(reason("MISSING_INTERBANK_BREAKDOWN"), "no interbank breakdown published");
});
