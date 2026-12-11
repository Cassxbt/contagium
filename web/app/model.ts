// The shapes the engine answers in, and the words the page builds from them. A sentence here never
// states more than the numbers beside it: every figure it quotes is one the engine returned.

export type Pair = [string, string];

export interface SystemResult {
  code: string;
  first_round: number;
  single_pass: number;
  reverberating: number;
}

export interface ExcludedHolder {
  code: string;
  refusal: string;
  published: string;
  claims_usd_m: number | null;
  immediate_basis_usd_m: number | null;
  direct_share_not_propagated: number | null;
}

export interface Coverage {
  systems_modelled: string[];
  missing_interbank_links: Pair[];
  totals_unpublished: { code: string; used: string; immediate_basis_usd_m: number | null }[];
  no_claims_published: string[];
  excluded_holders: ExcludedHolder[];
  complete: boolean;
}

export interface Provenance {
  source: string;
  retrieved_utc: string;
  sha256: string;
  extract_sha256: string;
  attribution: string;
}

export interface Scenario {
  quarter: string;
  epicenter: string;
  shock: number;
  severed: Pair[];
  epicenter_fails: boolean;
  first_round_loss_usd_m: number;
  total_loss_usd_m: { single_pass: number; reverberating: number };
  rounds: { single_pass: number; reverberating: number };
  systems: SystemResult[];
  coverage: Coverage;
  note: string;
  reading: string[];
  provenance: Provenance;
}

export interface Network {
  quarter: string;
  epicenter: string;
  epicenter_fails: boolean;
  systems: { code: string; name: string; equity_usd_m: number; seed_usd_m: number | null }[];
  links: { creditor: string; debtor: string; usd_m: number; w: number }[];
  unpublished_links: Pair[];
  provenance: Provenance;
}

export interface Chain {
  chain: string[];
  interbank_hops: number;
  distress: number;
}

export interface Chains {
  quarter: string;
  chains: Chain[];
  coverage: Coverage;
  reading: string;
  provenance: Provenance;
}

export interface Counts {
  nodes: Record<string, number>;
  relationships: Record<string, number>;
  claims_loaded: string[];
  claims_in_archive: number;
}

/** The extra share of equity lost once the loss propagates, beyond the direct hit. */
export const secondhand = (system: SystemResult): number => system.reverberating - system.first_round;

/**
 * The system whose direct claims hide the most: the largest secondhand gap, then the larger final
 * loss, then the code. None when no system loses anything secondhand.
 */
export function pickTarget(scenario: Pick<Scenario, "systems">): string | null {
  // shares arrive rounded to 5 places, so gaps are compared in those units: 0.3 - 0.2 and
  // 0.2 - 0.1 are a tie, though not as floats
  const gap = (system: SystemResult) => Math.round(secondhand(system) * 1e5);
  const ranked = scenario.systems
    .filter((system) => gap(system) > 0)
    .sort(
      (a, b) =>
        gap(b) - gap(a) ||
        b.reverberating - a.reverberating ||
        (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
    );
  return ranked.length ? ranked[0].code : null;
}

export const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;
/** A share too small for one decimal still reads as not zero: 0.0475% is "0.05%", never "0.0%". */
export const share = (value: number): string =>
  value > 0 && value < 0.0005 ? `${(value * 100).toFixed(2)}%` : percent(value);
export const bn = (usdM: number): string => `$${(usdM / 1000).toFixed(1)} bn`;
export const signedBn = (usdM: number): string => `${usdM < 0 ? "−" : "+"}${bn(Math.abs(usdM))}`;
export const points = (share: number): string => `${share >= 0 ? "+" : "−"}${Math.abs(share * 100).toFixed(1)} pp`;

const TAKES_THE = /^(United |Netherlands|Philippines|Bahamas|Gambia|Isle of |Holy See|Maldives|Comoros)|(Islands|Republic|Emirates)$/;

/** A country name as it reads mid-sentence: "the United Kingdom", "France". */
export const the = (name: string): string => (TAKES_THE.test(name) ? `the ${name}` : name);

function list(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export interface OpeningInput {
  scenario: Pick<Scenario, "epicenter" | "shock" | "epicenter_fails" | "systems">;
  names: Record<string, string>;
  target: string | null;
  route: string[] | null;
  ifCut: Pick<Scenario, "systems"> | null;
}

/** The opening screen's two sentences, from one completed answer. */
export function opening({ scenario, names, target, route, ifCut }: OpeningInput): { lead: string; route: string | null } {
  const origin = the(names[scenario.epicenter] ?? scenario.epicenter);
  const haircut = `${Math.round(scenario.shock * 1000) / 10}%`;
  const premise = scenario.epicenter_fails
    ? `Hypothetical: banks in ${origin} fail, and a ${haircut} haircut applies to other claims on ${origin}.`
    : `Hypothetical: a ${haircut} haircut on claims on ${origin}.`;
  const hit = scenario.systems.find((system) => system.code === target);
  if (!target || !hit) return { lead: `${premise} No secondhand loss in this scenario.`, route: null };
  const place = the(names[target] ?? target);
  const lead =
    `${premise} Banks in ${place} lose ${percent(hit.first_round)} of their equity directly, and ` +
    `${percent(hit.reverberating)} once the loss propagates through the network.`;
  if (!route || route.length < 2) return { lead, route: "No returned route." };
  const through = route.slice(1, -1).map((code) => the(names[code] ?? code));
  if (!through.length) return { lead, route: `Their strongest route is their own claims on ${origin}.` };
  let sentence = `Their strongest route runs through ${list(through)}.`;
  const after = ifCut?.systems.find((system) => system.code === target);
  if (after) {
    const change = after.reverberating < hit.reverberating ? "falls to" : after.reverberating > hit.reverberating ? "rises to" : "stays at";
    sentence += ` Remove ${place}'s exposure to ${through[0]}, and ${percent(hit.reverberating)} ${change} ${percent(after.reverberating)}.`;
  }
  return { lead, route: sentence };
}

/** An engine message without the refusal code it starts with, for showing beside that code. */
export const plain = ({ refusal, message }: { refusal?: string; message: string }): string =>
  refusal && message.startsWith(`${refusal}: `) ? message.slice(refusal.length + 2) : message;
