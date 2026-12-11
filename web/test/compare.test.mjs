// The comparator must reject every kind of wrong answer, or a passing parity run means nothing;
// and the numeric helpers behind the answers must keep their contracts.

import assert from "node:assert/strict";
import { test } from "node:test";

import { exactSum, pyRound, spectralRadius } from "../src/engine.js";
import { differences } from "../src/compare.js";

const wanted = { rounds: 3, loss: 289796.9, codes: ["GB", "FR"], coverage: { complete: false }, note: "x" };

test("equal answers pass, including float noise below one part in a billion", () => {
  assert.deepEqual(differences(structuredClone(wanted), wanted), []);
  assert.deepEqual(differences({ ...wanted, loss: 289796.9 * (1 + 1e-12) }, wanted), []);
});

test("each kind of wrong answer fails", () => {
  const wrong = [
    { ...wanted, loss: NaN },
    { ...wanted, loss: Infinity },
    { ...wanted, loss: 289796.8 },
    { ...wanted, rounds: 4 },
    { ...wanted, rounds: "3" },
    { ...wanted, codes: ["GB"] },
    { ...wanted, codes: { 0: "GB", 1: "FR" } },
    { ...wanted, coverage: null },
    { ...wanted, coverage: { complete: true } },
    { ...wanted, coverage: {} },
    { ...wanted, note: "y" },
    { ...wanted, extra: 1 },
    (({ note, ...rest }) => rest)(wanted),
    null,
    [],
  ];
  for (const answer of wrong) assert.notDeepEqual(differences(answer, wanted), [], JSON.stringify(answer));
  assert.notDeepEqual(differences(5, NaN), []);
  assert.notDeepEqual(differences(null, {}), []);
});

test("rounding past 2^52 returns the value, as Python does", () => {
  for (const value of [2 ** 52, 1e21, -1e21, 1.7976931348623157e308]) {
    for (const digits of [0, 1, 4]) assert.equal(pyRound(value, digits), value);
  }
  assert.equal(pyRound(2.675, 2), 2.67);
  assert.equal(pyRound(0.125, 2), 0.12);
});

test("the exact sum is correctly rounded", () => {
  assert.equal(exactSum([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]), 1);
  assert.equal(exactSum([1e100, 1, -1e100]), 1);
  assert.equal(exactSum([]), 0);
  assert.ok(Object.is(exactSum([-0]), 0) && Object.is(exactSum([-0, -0]), 0));
  assert.throws(() => exactSum([1e308, 1e308]), /intermediate overflow/);
  assert.throws(() => exactSum([1e308, 1e308, -1e308]), /intermediate overflow/);
});

test("the spectral radius is exact to 1e-6, even on an acyclic matrix whose true radius is 0", () => {
  // ml-matrix gives about 2e-7 here, numpy 0: below the four decimals shown and far from 1
  const acyclic = [
    [0, 0, 0],
    [0, 0, 0.21130088303650485],
    [0.0027970035564200634, 0, 0],
  ];
  assert.ok(spectralRadius(acyclic) < 1e-6);
  assert.ok(Math.abs(spectralRadius([[0.5, 0.25], [0.25, 0.5]]) - 0.75) < 1e-12);
});
