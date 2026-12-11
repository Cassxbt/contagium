// The words and choices the page makes from an answer: which system it talks about, and sentences
// that never state more than the numbers beside them.

import assert from "node:assert/strict";
import { test } from "node:test";

import { bn, opening, percent, pickTarget, plain, points, secondhand, share, signedBn } from "../app/model.ts";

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
  assert.equal(share(0.0004748842476521812), "0.05%");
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
    "Hypothetical: a 30% haircut on claims on Italy. Banks in the United Kingdom lose 1.9% of their " +
      "equity directly, and 25.5% once the loss propagates through the network.",
  );
  assert.equal(
    words.route,
    "Their strongest route runs through France. Remove the United Kingdom's exposure to France, and " +
      "25.5% falls to 7.0%.",
  );
});

test("the sentence says so when there is no secondhand loss or no route", () => {
  const flat = scenario([system("FR", 0.1, 0.1)]);
  assert.equal(opening({ scenario: flat, names, target: null, route: null, ifCut: null }).lead,
    "Hypothetical: a 30% haircut on claims on Italy. No secondhand loss in this scenario.");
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
    /^Hypothetical: banks in the United States fail, and a 50% haircut applies to other claims on the United States\./,
  );
});

test("a refusal's message is shown once beside its code", () => {
  const refusal = { refusal: "UNREPORTED_CAPITAL", message: "UNREPORTED_CAPITAL: JP's banking system cannot be failed in 2026-Q2" };
  assert.equal(plain(refusal), "JP's banking system cannot be failed in 2026-Q2");
  assert.equal(plain({ message: "shock is a haircut between 0 and 1" }), "shock is a haircut between 0 and 1");
});
