import { type ReactNode, useEffect } from "react";

import { EngineProvider, RELATE_VERSION, useEngine } from "./engine";
import { Instrument } from "./pages/Instrument";
import { Judges } from "./pages/Judges";
import { Landing } from "./pages/Landing";
import { Verify } from "./pages/Verify";
import { Link, reveal, useLocation } from "./router";

const count = new Intl.NumberFormat("en-US");

const PAGES: { path: string; label: string }[] = [
  { path: "/", label: "Story" },
  { path: "/app", label: "Instrument" },
  { path: "/judges", label: "Judge in 90 s" },
  { path: "/verify", label: "Verify" },
];

const TITLES: Record<string, string> = {
  "/": "Contagium: how far a banking loss travels",
  "/app": "Instrument · Contagium",
  "/judges": "Judge it in 90 seconds · Contagium",
  "/verify": "Check it here · Contagium",
};

function Shell({ children }: { children: ReactNode }) {
  const { boot, counts, cancel } = useEngine();
  const path = useLocation().split("?")[0];
  const mismatch = boot.failure?.type === "IntegrityError";
  const state = mismatch
    ? "DATA MISMATCH"
    : { booting: "BOOTING", restarting: "RESTARTING", failed: "FAILED", ready: "LIVE" }[boot.state];

  useEffect(() => {
    document.title = TITLES[path] ?? "Contagium";
  }, [path]);
  useEffect(() => reveal(), []);

  return (
    <>
      <a className="skip" href="#main">
        Skip to the content
      </a>
      <p className="truth" role="status">
        <span className={`truth-state truth-${boot.state}`}>{state}</span>
        {` Computed in this tab with Relate (WASM) from Bank for International Settlements data, ${boot.latest ?? "—"} · a model, not a forecast`}
      </p>
      {boot.state === "failed" && (
        <div className="failed" role="alert">
          <p>
            {mismatch
              ? "The data in this tab does not match its manifest, so nothing is computed from it. Reload the page; if it persists, the files on the server have changed."
              : `The engine did not start: ${boot.failure?.message ?? "unknown error"}.`}
          </p>
          <button type="button" className="action" onClick={() => cancel()}>
            Retry
          </button>
        </div>
      )}
      <header className="masthead">
        <Link className="wordmark" to="/">
          Contagium
        </Link>
        <nav aria-label="Pages">
          {PAGES.map(({ path: to, label }) => (
            <Link key={to} to={to} aria-current={to === path ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <div id="main" tabIndex={-1}>
        {children}
      </div>
      <footer className="footer">
        <p className="proof">
          {counts
            ? `${count.format(counts.relationships.CLAIM ?? 0)} claims loaded in this tab · ` +
              `${count.format(counts.claims_in_archive)} in the archive`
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

function Page() {
  const path = useLocation().split("?")[0].replace(/\/$/, "") || "/";
  if (path === "/app") return <Instrument />;
  if (path === "/judges") return <Judges />;
  if (path === "/verify") return <Verify />;
  if (path === "/") return <Landing />;
  return (
    <main className="page">
      <h1 className="display">Not here.</h1>
      <p className="lede">
        There is no page at {path}. <Link to="/">Back to the story</Link>.
      </p>
    </main>
  );
}

export function App() {
  return (
    <EngineProvider>
      <Shell>
        <Page />
      </Shell>
    </EngineProvider>
  );
}
