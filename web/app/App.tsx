import { RELATE_VERSION } from "./engine";
import { Opening } from "./Opening";
import { type Inputs, useContagium } from "./useContagium";

const OPENING: Inputs = { quarter: null, epicenter: "IT", shock: 0.3, fails: false, cuts: [] };
const count = new Intl.NumberFormat("en-US");

export function App() {
  const { boot, shown, pending, failure, request } = useContagium(OPENING);
  const state = boot.state === "failed" ? "FAILED" : boot.state === "booting" ? "BOOTING" : "LIVE";
  const claims = boot.counts;

  return (
    <>
      <p className="truth" role="status">
        <span className={`truth-state truth-${state.toLowerCase()}`}>{state}</span>
        {` Computed in this tab by Relate (WASM) · BIS CBS ${shown?.scenario.quarter ?? "—"} · model output, not a forecast`}
      </p>
      <header className="masthead">
        <a className="wordmark" href="/">
          Contagium
        </a>
        <nav aria-label="Pages">
          <a aria-disabled="true" title="Not built yet">
            Open the instrument →
          </a>
          <a aria-disabled="true" title="Not built yet">
            Judge in 90 s →
          </a>
        </nav>
      </header>
      <Opening boot={boot} shown={shown} pending={pending} failure={failure} request={request} />
      <footer className="colophon">
        <p className="proof">
          {claims
            ? `${count.format(claims.relationships.CLAIM ?? 0)} claims loaded in this tab · ` +
              `${count.format(claims.claims_in_archive)} in the archive`
            : "—"}
        </p>
        <p>
          {`@relate/relate-wasm ${RELATE_VERSION} · Source: Bank for International Settlements (BIS), consolidated banking ` +
            "statistics. Not an official BIS product. Not affiliated with or endorsed by Neo4j. Not advice."}
        </p>
      </footer>
    </>
  );
}
