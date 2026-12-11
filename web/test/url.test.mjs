// The instrument's URL: a link reproduces what it showed, and a bad link says what is wrong.

import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT, parse, serialize } from "../app/url.ts";

test("an empty URL is the default scenario", () => {
  assert.deepEqual(parse(""), { state: DEFAULT, errors: [] });
});

test("a state survives a round trip, with the quarter written out", () => {
  const state = {
    inputs: { quarter: null, epicenter: "IT", shock: 0.3, fails: true, cuts: [["GB", "FR"], ["DE", "FR"]], target: "GB" },
    view: "single",
    tab: "console",
  };
  const url = serialize(state, "2026-Q2");
  assert.equal(url, "?v=1&q=2026-Q2&x=IT&h=0.3&fail=1&cut=GB>FR,DE>FR&t=GB&view=single&tab=console");
  const back = parse(url);
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.state, { ...state, inputs: { ...state.inputs, quarter: "2026-Q2" } });
});

test("every bad or doubled setting is reported, none silently changed", () => {
  const { state, errors } = parse("?v=2&q=2026Q2&x=ITA&h=1.5&fail=yes&cut=GB-FR&t=G&view=all&tab=x&h=0.2&zoom=3");
  assert.deepEqual(errors, [
    "zoom is not a setting of this page",
    "version 2 is not one this page reads",
    "q=2026Q2 is not a quarter like 2026-Q2",
    "x=ITA is not a two-letter code",
    "h is given 2 times",
    "h=1.5 is not a haircut above 0 and at most 1",
    "fail=yes is 0 or 1",
    "cut GB-FR is not a link like GB>FR",
    "t=G is not a two-letter code",
    "view=all is direct, single or propagated",
    "tab=x is chains, loops or console",
  ]);
  assert.deepEqual(state, DEFAULT);
});

test("a haircut of 0 is refused, as the engine refuses it", () => {
  assert.deepEqual(parse("?h=0").errors, ["h=0 is not a haircut above 0 and at most 1"]);
  assert.deepEqual(parse("?h=").errors, ["h= is not a haircut above 0 and at most 1"]);
});

test("codes are read in either case, and a repeated cut counts once", () => {
  const { state } = parse("?x=it&cut=gb>fr,GB>FR&t=gb");
  assert.deepEqual([state.inputs.epicenter, state.inputs.cuts, state.inputs.target], ["IT", [["GB", "FR"]], "GB"]);
});

test("a haircut is a plain decimal: hex and exponents are refused", () => {
  for (const h of ["0x1", "1e0", "3e-1", " 0.3", "+0.3", "Infinity"]) {
    assert.deepEqual(parse(`?h=${encodeURIComponent(h)}`).errors, [`h=${h} is not a haircut above 0 and at most 1`], h);
  }
  assert.equal(parse("?h=.5").state.inputs.shock, 0.5);
  assert.equal(parse("?h=1").state.inputs.shock, 1);
});
