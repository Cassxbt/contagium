// The story: the opening screen, then four chapters over one anchored network, then the colophon.
// The network stays where it is while the reader scrolls; each chapter shows one complete answer
// the engine returned, and the copy takes turns with it. Quantities never animate.

import { useEffect, useMemo, useRef, useState } from "react";

import { useChecks } from "../checks";
import { RELATE_VERSION, useEngine } from "../engine";
import { type Chain, bn, capital, plain, points, reason, share, the } from "../model";
import { NetworkFigure, type Scope, type View } from "../Network";
import { Dock, Opening } from "../Opening";
import { Link } from "../router";
import { type Inputs, type Snapshot, useSnapshot } from "../snapshot";

const OPENING: Inputs = { quarter: null, epicenter: "IT", shock: 0.3, fails: false, cuts: [] };

export function Landing() {
  const { shown, pending, failure, request } = useSnapshot(OPENING);
  return (
    <>
      <Opening shown={shown} pending={pending} failure={failure} request={request} />
      {shown && <Story snapshot={shown} />}
      <Colophon snapshot={shown} />
    </>
  );
}

type Stage = "paper" | "board" | "night";

interface Frame {
  chapter: number;
  stage: Stage;
  view: View;
  scope: Scope;
  cut: boolean;
}

const FRAMES: Frame[] = [
  { chapter: 0, stage: "night", view: "direct", scope: "nodes", cut: false },
  { chapter: 0, stage: "night", view: "single", scope: "nodes", cut: false },
  { chapter: 0, stage: "night", view: "propagated", scope: "nodes", cut: false },
  { chapter: 1, stage: "board", view: "propagated", scope: "focused", cut: false },
  { chapter: 2, stage: "board", view: "propagated", scope: "focused", cut: true },
  { chapter: 3, stage: "paper", view: "propagated", scope: "gaps", cut: false },
];

const STEPS: { view: View; label: string }[] = [
  { view: "direct", label: "Direct" },
  { view: "single", label: "One pass" },
  { view: "propagated", label: "Keeps circulating" },
];

const routeName = (route: Chain, names: Record<string, string>) =>
  [...route.chain].reverse().map((code) => names[code] ?? code).join(" ⇢ ");

/** The story stacks as plain sections on a narrow screen, or when the reader asks for less motion. */
function useStacked() {
  const query = "(max-width: 1360px), (max-height: 660px), (prefers-reduced-motion: reduce)";
  const [stacked, setStacked] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setStacked(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  return stacked;
}

function Story({ snapshot }: { snapshot: Snapshot }) {
  const stacked = useStacked();
  const [active, setActive] = useState(0);
  const tracks = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    if (stacked) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.frame));
        }
      },
      { rootMargin: "-50% 0px -50% 0px" },
    );
    for (const track of tracks.current) if (track) observer.observe(track);
    return () => observer.disconnect();
  }, [stacked]);

  const chapters = useChapters(snapshot);
  if (!chapters) return null;

  if (stacked) {
    return (
      <section className="story story-stacked" aria-label="The story, in four chapters">
        {chapters.map((chapter, index) => (
          <StackedChapter key={chapter.eyebrow} chapter={chapter} index={index} snapshot={snapshot} />
        ))}
      </section>
    );
  }

  const frame = FRAMES[active];
  const chapter = chapters[frame.chapter];
  const jump = (index: number) => tracks.current[index]?.scrollIntoView({ block: "center" });

  return (
    <section className={`story stage-${frame.stage} view-${frame.view}`} aria-label="The story, in four chapters">
      <div className="sr-only">
        {chapters.map((c, index) => (
          <section key={c.eyebrow} aria-label={`Chapter ${index + 1}: ${c.headline}`}>
            <h2>{`${index + 1}. ${c.headline}`}</h2>
            {c.text.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </section>
        ))}
      </div>
      <div className="story-stage">
        <div className={`story-copy story-copy-${frame.chapter % 2 ? "right" : "left"}`} key={frame.chapter}>
          <ChapterCopy
            chapter={chapter}
            index={frame.chapter}
            view={frame.view}
            onStep={(view) => jump(FRAMES.findIndex((f) => f.chapter === 0 && f.view === view))}
          />
        </div>
        <div className={`story-figure story-figure-${frame.chapter % 2 ? "left" : "right"}`}>
          <Figure snapshot={snapshot} frame={frame} />
        </div>
        <ol className="rail" aria-label="Chapters">
          {chapters.map((c, index) => (
            <li key={c.eyebrow}>
              <button
                type="button"
                aria-current={index === frame.chapter ? "step" : undefined}
                onClick={() => jump(FRAMES.findIndex((f) => f.chapter === index))}
              >
                <span>{`0${index + 1}`}</span>
                <span className="rail-label">{c.eyebrow}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="story-tracks" aria-hidden="true">
        {FRAMES.map((f, index) => (
          <div key={index} className="story-track" data-frame={index} ref={(node) => { tracks.current[index] = node; }} />
        ))}
      </div>
    </section>
  );
}

/** One chapter as a plain section; the first keeps its three states, chosen by the reader. */
function StackedChapter({ chapter, index, snapshot }: { chapter: Chapter; index: number; snapshot: Snapshot }) {
  const last = [...FRAMES].reverse().find((f) => f.chapter === index)!;
  const [view, setView] = useState<View>(last.view);
  const frame = index === 0 ? FRAMES.find((f) => f.chapter === 0 && f.view === view)! : last;
  return (
    <article className={`chapter-block stage-${frame.stage} view-${frame.view}`}>
      <ChapterCopy chapter={chapter} index={index} view={frame.view} onStep={setView} />
      <Figure snapshot={snapshot} frame={frame} />
    </article>
  );
}

function Figure({ snapshot, frame }: { snapshot: Snapshot; frame: Frame }) {
  const scenario = frame.cut && snapshot.ifCut ? snapshot.ifCut : snapshot.baseline;
  return (
    <>
      <NetworkFigure snapshot={snapshot} scenario={scenario} view={frame.view} scope={frame.scope} />
      {frame.chapter === 3 && <Dock snapshot={snapshot} compact />}
    </>
  );
}

interface Chapter {
  eyebrow: string;
  headline: string;
  body: React.ReactNode;
  /** The chapter's words without its controls, for readers who cannot see the stage. */
  text: string[];
}

function useChapters(snapshot: Snapshot): Chapter[] | null {
  const { baseline, ifCut, route, target, names, cutLink } = snapshot;
  return useMemo(() => {
    const hit = baseline.systems.find((s) => s.code === target);
    if (!target || !hit || !route) return null;
    const place = the(names[target] ?? target);
    const via = route.chain.length > 2 ? names[route.chain[1]] ?? route.chain[1] : null;
    const after = ifCut?.systems.find((s) => s.code === target);
    const totals = {
      direct: baseline.first_round_loss_usd_m,
      single: baseline.total_loss_usd_m.single_pass,
      propagated: baseline.total_loss_usd_m.reverberating,
    };
    const shares = { direct: hit.first_round, single: hit.single_pass, propagated: hit.reverberating };
    const movers =
      ifCut &&
      ifCut.systems
        .map((s) => {
          const before = baseline.systems.find((b) => b.code === s.code)!;
          return { code: s.code, before: before.reverberating, after: s.reverberating };
        })
        .filter((m) => Math.round((m.after - m.before) * 1e5) !== 0)
        .sort((a, b) => a.after - a.before - (b.after - b.before))
        .slice(0, 5);
    const nl = baseline.coverage.excluded_holders.find((h) => h.direct_share_not_propagated !== null);
    const origin = the(names[baseline.epicenter] ?? baseline.epicenter);
    const mechanism =
      "A banking system that loses capital passes part of the loss on to the systems that lent to it, in proportion to " +
      "how much of their capital they lent. In this model, that is the whole mechanism.";
    const ladder =
      `${capital(place)}: ${share(hit.first_round)} directly, ${share(hit.single_pass)} after one pass of losses, and ` +
      `${share(hit.reverberating)} once losses keep circulating until they settle (${baseline.rounds.reverberating} rounds).`;
    const sensitivity = "The two figures bound the model's sensitivity; the range is not a confidence interval.";
    const traced =
      `Strongest returned route: ${routeName(route, names)}, carrying ${share(route.distress)} of ${place}'s capital on its own. ` +
      "Routes overlap, so their scores do not add up.";
    const cutWords =
      cutLink && ifCut && after
        ? `Remove ${place}'s interbank claims on ${via}: the total falls by ` +
          `${bn(baseline.total_loss_usd_m.reverberating - ifCut.total_loss_usd_m.reverberating)}, to ` +
          `${bn(ifCut.total_loss_usd_m.reverberating)}. ${capital(place)} falls from ${share(hit.reverberating)} to ` +
          `${share(after.reverberating)}. ` +
          (ifCut.first_round_loss_usd_m === baseline.first_round_loss_usd_m
            ? `The direct loss stays ${bn(baseline.first_round_loss_usd_m)}.`
            : `The direct loss moves to ${bn(ifCut.first_round_loss_usd_m)}.`)
        : "No interbank link starts the strongest route in this scenario, so there is nothing to remove.";
    const counterfactual = "A counterfactual, not a hedge: the model removes the link; it does not price or carry out a policy.";
    const left =
      `${baseline.coverage.excluded_holders.length} countries whose banks hold claims on ${origin} are left out, each for a stated ` +
      `reason, and ${baseline.coverage.missing_interbank_links.length} links between modelled systems were never published. ` +
      "The model says nothing it cannot compute from published data, and none of this is a probability.";
    const known = nl
      ? `${capital(the(names[nl.code] ?? nl.code))}: a direct share of ${share(nl.direct_share_not_propagated!)} is known, but ` +
        `it is not propagated (${reason(nl.refusal)}).`
      : null;
    return [
      {
        eyebrow: "Propagate",
        headline: "Let it come back.",
        text: [mechanism, ladder, sensitivity],
        body: (
          <>
            <p>{mechanism}</p>
            <Ladder totals={totals} shares={shares} target={target} rounds={baseline.rounds.reverberating} />
            <p className="aside">{sensitivity}</p>
          </>
        ),
      },
      {
        eyebrow: "Trace",
        headline: via ? `Trace the ${via} route.` : "Trace the route.",
        text: [traced],
        body: (
          <>
            <p>{traced}</p>
            <Routes chains={snapshot.chains.slice(0, 3)} names={names} />
            <RouteQueries quarter={baseline.quarter} target={target} epicenter={baseline.epicenter} />
          </>
        ),
      },
      {
        eyebrow: "Remove a link",
        headline: "Cut one link.",
        text: [cutWords, counterfactual],
        body:
          cutLink && ifCut && after ? (
            <>
              <p>{cutWords}</p>
              {movers && (
                <table className="diff">
                  <caption>Largest changes once the link is removed</caption>
                  <thead>
                    <tr>
                      <th scope="col">Banks of</th>
                      <th scope="col">Before</th>
                      <th scope="col">After</th>
                      <th scope="col">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {movers.map((m) => (
                      <tr key={m.code}>
                        <th scope="row">{names[m.code] ?? m.code}</th>
                        <td>{share(m.before)}</td>
                        <td>{share(m.after)}</td>
                        <td>{points(m.after - m.before)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="aside">{`${counterfactual} pp: percentage points of capital.`}</p>
            </>
          ) : (
            <p>{cutWords}</p>
          ),
      },
      {
        eyebrow: "Refuse",
        headline: "Know what it won't say.",
        text: [left, ...(known ? [known] : [])],
        body: (
          <>
            <p>{left}</p>
            {known && <p>{known}</p>}
            <Refusals />
          </>
        ),
      },
    ];
  }, [baseline, ifCut, route, target, names, cutLink, snapshot.chains]);
}

function ChapterCopy({ chapter, index, view, onStep }: { chapter: Chapter; index: number; view: View; onStep: (view: View) => void }) {
  return (
    <div className="chapter">
      <p className="eyebrow">{`0${index + 1} · ${chapter.eyebrow}`}</p>
      <h2 className="display display-chapter">{chapter.headline}</h2>
      <div className="chapter-body">{chapter.body}</div>
      {index === 0 && (
        <div className="segmented segmented-night" role="group" aria-label="Which engine state to show">
          {STEPS.map((step) => (
            <button key={step.view} type="button" aria-pressed={view === step.view} onClick={() => onStep(step.view)}>
              {step.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Ladder({
  totals,
  shares,
  target,
  rounds,
}: {
  totals: Record<"direct" | "single" | "propagated", number>;
  shares: Record<"direct" | "single" | "propagated", number>;
  target: string;
  rounds: number;
}) {
  return (
    <dl className="ladder">
      <dt data-view="direct">Direct</dt>
      <dd data-view="direct">{`${bn(totals.direct)} · ${target} ${share(shares.direct)}`}</dd>
      <dt data-view="single">One pass</dt>
      <dd data-view="single">{`${bn(totals.single)} · ${target} ${share(shares.single)}`}</dd>
      <dt data-view="propagated">{`Keeps circulating, ${rounds} rounds`}</dt>
      <dd data-view="propagated">{`${bn(totals.propagated)} · ${target} ${share(shares.propagated)}`}</dd>
    </dl>
  );
}

function Routes({ chains, names }: { chains: Chain[]; names: Record<string, string> }) {
  return (
    <ol className="routes">
      {chains.map((chain) => (
        <li key={chain.chain.join(">")}>
          <span>{routeName(chain, names)}</span>
          <span className="routes-score">{share(chain.distress)}</span>
        </li>
      ))}
    </ol>
  );
}

/** The same question asked of the source graph two ways: one relationship, or a route through the systems in between. */
function RouteQueries({ quarter, target, epicenter }: { quarter: string; target: string; epicenter: string }) {
  const { call } = useEngine();
  const [rows, setRows] = useState<Record<string, { rows: Record<string, unknown>[]; ms: number } | string>>({});
  const queries = [
    {
      key: "direct",
      label: "Direct lookup",
      cypher:
        `MATCH (:Jurisdiction {code: $target})-[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: $x})\n` +
        "RETURN c.usd_m AS claims_usd_m",
    },
    {
      key: "route",
      label: "Route traversal",
      cypher:
        `MATCH (:Jurisdiction {code: $target})-[e:EXPOSURE {quarter: $q}]->(mid:Jurisdiction)\n` +
        `      -[c:CLAIM {quarter: $q}]->(:Jurisdiction {code: $x})\n` +
        "WHERE c.usd_m IS NOT NULL\n" +
        "RETURN mid.code AS through, round(e.w * 1000) / 1000 AS share_lent, c.usd_m AS claims_on_x_usd_m\n" +
        "ORDER BY e.w * c.usd_m DESC LIMIT 4",
    },
  ];
  const ask = (key: string, cypher: string) => {
    const start = performance.now();
    call<{ rows: Record<string, unknown>[] }>("cypher", cypher, { q: quarter, target, x: epicenter }, [quarter]).then(
      (answer) => setRows((r) => ({ ...r, [key]: { rows: answer.rows, ms: performance.now() - start } })),
      (error: { message?: string }) => setRows((r) => ({ ...r, [key]: error.message ?? "failed" })),
    );
  };
  return (
    <div className="queries">
      <p className="aside">
        {`A lookup sees only ${target}'s own claims on ${epicenter}; a traversal follows the systems in between. Run both here:`}
      </p>
      {queries.map((q) => {
        const answer = rows[q.key];
        return (
          <div key={q.key} className="query">
            <div className="query-head">
              <span>{q.label}</span>
              <button type="button" className="quiet" onClick={() => ask(q.key, q.cypher)}>
                Run
              </button>
            </div>
            <details>
              <summary>The Cypher</summary>
              <pre>{q.cypher}</pre>
            </details>
            <div aria-live="polite">
              {typeof answer === "string" && <p className="refusal">{answer}</p>}
              {answer && typeof answer !== "string" && (
                <p className="answer">
                  {`${answer.rows.length} row${answer.rows.length === 1 ? "" : "s"} · ${Math.round(answer.ms)} ms · ` +
                    answer.rows
                      .map((row) => Object.values(row).map((v) => (typeof v === "number" ? Number(v.toFixed(3)).toLocaleString("en-US") : v)).join(" "))
                      .join(" | ")}
                </p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Two live questions about 2008-Q3: one the engine refuses, one it answers. */
function Refusals() {
  const { call, refreshCounts } = useEngine();
  const [refused, setRefused] = useState<string | null>(null);
  const [claims, setClaims] = useState<string | null>(null);
  const askScenario = () =>
    call("scenario", "2008-Q3", "IT", 0.3, null, false).then(
      () => setRefused("answered (unexpected)"),
      (error: { type?: string; refusal?: string; message?: string }) =>
        setRefused(
          error.refusal
            ? `Refused · ${reason(error.refusal)} (${error.refusal}): ${plain({ refusal: error.refusal, message: error.message ?? "" })}`
            : `${error.type ?? "Error"}: ${error.message ?? ""}`,
        ),
    );
  const askClaims = () =>
    call<{ rows: { n: number }[] }>(
      "cypher",
      "MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n",
      { q: "2008-Q3" },
      ["2008-Q3"],
    ).then(
      (answer) =>
        setClaims(
          `${new Intl.NumberFormat("en-US").format(answer.rows[0].n)} cross-border claims in 2008-Q3 are still in the graph, ` +
            "read now with MATCH ()-[c:CLAIM {quarter: '2008-Q3'}]->() RETURN count(c)",
        ),
      (error: { message?: string }) => setClaims(error.message ?? "failed"),
    ).finally(refreshCounts);
  return (
    <div className="refusals">
      <p>Before 2013-Q4 no reporting system published its banks' capital, so the model refuses to propagate, but the claims stay readable:</p>
      <div className="refusals-actions">
        <button type="button" className="quiet" onClick={askScenario}>
          Run Italy 30% in 2008-Q3
        </button>
        <button type="button" className="quiet" onClick={askClaims}>
          Count 2008-Q3 claims
        </button>
      </div>
      <div className="refusals-out" aria-live="polite">
        {refused && <p className="refusal">{refused}</p>}
        {claims && <p className="answer">{claims}</p>}
      </div>
    </div>
  );
}

function Colophon({ snapshot }: { snapshot: Snapshot | null }) {
  const { boot } = useEngine();
  const checks = useChecks();
  const provenance = snapshot?.scenario.provenance;
  return (
    <section className="colophon" aria-label="Where this comes from">
      <div className="colophon-block">
        <h2>Source</h2>
        <p>Bank for International Settlements, consolidated banking statistics.</p>
        <dl>
          <dt>BIS archive SHA-256</dt>
          <dd>{provenance ? `${provenance.sha256.slice(0, 16)}…` : "—"}</dd>
          <dt>Extract SHA-256</dt>
          <dd>{provenance ? `${provenance.extract_sha256.slice(0, 16)}…` : "—"}</dd>
          <dt>Retrieved</dt>
          <dd>{provenance?.retrieved_utc ?? "—"}</dd>
        </dl>
      </div>
      <div className="colophon-block">
        <h2>Engine</h2>
        <p>{`Relate ${RELATE_VERSION}, compiled to WebAssembly, in this tab.`}</p>
        <dl>
          <dt>Ready in</dt>
          <dd>{boot.readyMs !== null ? `${(boot.readyMs / 1000).toFixed(2)} s, measured now` : "—"}</dd>
          <dt>This answer</dt>
          <dd>{snapshot ? `${Math.round(snapshot.ms)} ms` : "—"}</dd>
        </dl>
      </div>
      <div className="colophon-block">
        <h2>Checked</h2>
        {checks && checks.completed > 0 ? (
          <p>
            {`${checks.passed} of ${checks.completed} recorded Python answers recomputed in this tab and matched` +
              (checks.failed ? `; ${checks.failed} differ` : "") +
              (checks.state === "running" ? " (still running)" : checks.state === "interrupted" ? " (interrupted)" : ".")}
          </p>
        ) : (
          <p>Not run in this tab yet.</p>
        )}
        <p>
          <Link to="/verify">Recompute them here →</Link>
        </p>
      </div>
      <div className="colophon-actions">
        <Link className="action" to="/app">
          Open the instrument →
        </Link>
        <Link className="quiet" to="/judges">
          Judge it in 90 seconds →
        </Link>
      </div>
    </section>
  );
}
