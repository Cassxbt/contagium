// The story: the opening screen, then four chapters over one anchored network, then the colophon.
// The network stays where it is while the reader scrolls; each chapter shows one complete answer
// the engine returned, and the copy takes turns with it. Quantities never animate.

import { useEffect, useMemo, useRef, useState } from "react";

import { useChecks } from "../checks";
import { RELATE_VERSION, useEngine } from "../engine";
import { type Chain, bn, percent, points, share, the } from "../model";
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
  { view: "single", label: "Single pass" },
  { view: "propagated", label: "Reverberating" },
];

const routeName = (route: Chain, names: Record<string, string>) =>
  [...route.chain].reverse().map((code) => names[code] ?? code).join(" ⇢ ");

/** The story stacks as plain sections on a narrow screen, or when the reader asks for less motion. */
function useStacked() {
  const query = "(max-width: 980px), (prefers-reduced-motion: reduce)";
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
        {chapters.map((chapter, index) => {
          const frame = [...FRAMES].reverse().find((f) => f.chapter === index)!;
          return (
            <article key={chapter.eyebrow} className={`chapter-block stage-${frame.stage}`}>
              <ChapterCopy chapter={chapter} index={index} view={frame.view} onStep={() => {}} />
              <Figure snapshot={snapshot} frame={frame} />
            </article>
          );
        })}
      </section>
    );
  }

  const frame = FRAMES[active];
  const chapter = chapters[frame.chapter];
  const jump = (index: number) => tracks.current[index]?.scrollIntoView({ block: "center" });

  return (
    <section className={`story stage-${frame.stage} view-${frame.view}`} aria-label="The story, in four chapters">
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
    return [
      {
        eyebrow: "Propagate",
        headline: "Let it come back.",
        body: (
          <>
            <p>
              In this model, losses propagate along reported interbank exposures: a banking system that loses equity
              passes part of the loss to the systems that lent to it.
            </p>
            <Ladder totals={totals} shares={shares} target={target} rounds={baseline.rounds.reverberating} />
            <p className="aside">The single-pass to reverberating range is model sensitivity, not a confidence interval.</p>
          </>
        ),
      },
      {
        eyebrow: "Trace",
        headline: via ? `Trace the ${via} route.` : "Trace the route.",
        body: (
          <>
            <p>
              {`Strongest returned route: ${routeName(route, names)}, a first-order score of ${percent(route.distress)} of ` +
                `${place}'s equity. Route scores are not additive.`}
            </p>
            <Routes chains={snapshot.chains.slice(0, 5)} names={names} />
            <p className="aside">Direct claims leave out the systems in between. This Relate traversal shows the route.</p>
          </>
        ),
      },
      {
        eyebrow: "Ring-fence",
        headline: "Cut one link.",
        body:
          cutLink && ifCut && after ? (
            <>
              <p>
                {`In this model, remove ${place}'s interbank exposure to ${via}: the total falls by ` +
                  `${bn(baseline.total_loss_usd_m.reverberating - ifCut.total_loss_usd_m.reverberating)}, to ` +
                  `${bn(ifCut.total_loss_usd_m.reverberating)}. ${capital(place)} falls from ${percent(hit.reverberating)} to ` +
                  `${percent(after.reverberating)}. ` +
                  (ifCut.first_round_loss_usd_m === baseline.first_round_loss_usd_m
                    ? `The direct loss stays ${bn(baseline.first_round_loss_usd_m)}.`
                    : `The direct loss moves to ${bn(ifCut.first_round_loss_usd_m)}.`)}
              </p>
              {movers && (
                <table className="diff">
                  <caption>Largest changes after the cut</caption>
                  <thead>
                    <tr>
                      <th scope="col">System</th>
                      <th scope="col">Before</th>
                      <th scope="col">After</th>
                      <th scope="col">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {movers.map((m) => (
                      <tr key={m.code}>
                        <th scope="row">{names[m.code] ?? m.code}</th>
                        <td>{percent(m.before)}</td>
                        <td>{percent(m.after)}</td>
                        <td>{points(m.after - m.before)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <p className="aside">A counterfactual, not a hedge: the model removes the link; it does not price or carry out a policy.</p>
            </>
          ) : (
            <p>No interbank link starts the strongest route in this scenario, so there is nothing to cut.</p>
          ),
      },
      {
        eyebrow: "Refuse",
        headline: "Know what it won't say.",
        body: (
          <>
            <p>
              {`${baseline.coverage.excluded_holders.length} holders of claims on ${the(names[baseline.epicenter] ?? baseline.epicenter)} ` +
                `are excluded from propagation, each with its reason. ${baseline.coverage.missing_interbank_links.length} links ` +
                "are unpublished. These outputs are not probabilities."}
            </p>
            {nl && (
              <p>
                {`${capital(the(names[nl.code] ?? nl.code))}: a direct share of ${share(nl.direct_share_not_propagated!)} is known, ` +
                  `but propagation is refused (${nl.refusal}).`}
              </p>
            )}
            <Refusals />
          </>
        ),
      },
    ];
  }, [baseline, ifCut, route, target, names, cutLink, snapshot.chains]);
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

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
      <dd data-view="direct">{`${bn(totals.direct)} · ${target} ${percent(shares.direct)}`}</dd>
      <dt data-view="single">Single pass</dt>
      <dd data-view="single">{`${bn(totals.single)} · ${target} ${percent(shares.single)}`}</dd>
      <dt data-view="propagated">{`Reverberating, ${rounds} iterations`}</dt>
      <dd data-view="propagated">{`${bn(totals.propagated)} · ${target} ${percent(shares.propagated)}`}</dd>
    </dl>
  );
}

function Routes({ chains, names }: { chains: Chain[]; names: Record<string, string> }) {
  return (
    <ol className="routes">
      {chains.map((chain) => (
        <li key={chain.chain.join(">")}>
          <span>{routeName(chain, names)}</span>
          <span className="routes-score">{percent(chain.distress)}</span>
        </li>
      ))}
    </ol>
  );
}

/** Two live questions about 2008-Q3: one the engine refuses, one it answers. */
function Refusals() {
  const { call } = useEngine();
  const [refused, setRefused] = useState<string | null>(null);
  const [claims, setClaims] = useState<string | null>(null);
  const askScenario = () =>
    call("scenario", "2008-Q3", "IT", 0.3, null, false).then(
      () => setRefused("answered (unexpected)"),
      (error: { type?: string; refusal?: string; message?: string }) =>
        setRefused(`${error.type ?? "Error"} · ${error.message ?? ""}`),
    );
  const askClaims = () =>
    call<{ rows: { n: number }[] }>(
      "cypher",
      "MATCH ()-[c:CLAIM {quarter: $q}]->() RETURN count(c) AS n",
      { q: "2008-Q3" },
      ["2008-Q3"],
    ).then(
      (answer) => setClaims(`${new Intl.NumberFormat("en-US").format(answer.rows[0].n)} claims in 2008-Q3, read from the source graph`),
      (error: { message?: string }) => setClaims(error.message ?? "failed"),
    );
  return (
    <div className="refusals">
      <p>Before 2013-Q4 no reporting system published capital, so propagation is refused, but the claims stay queryable:</p>
      <div className="refusals-actions">
        <button type="button" className="quiet" onClick={askScenario}>
          Run Italy 30% in 2008-Q3
        </button>
        <button type="button" className="quiet" onClick={askClaims}>
          Count 2008-Q3 claims
        </button>
      </div>
      {refused && <p className="refusal">{refused}</p>}
      {claims && <p className="answer">{claims}</p>}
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
