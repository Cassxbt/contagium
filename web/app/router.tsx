// Four pages and the URL as their state, on the History API alone.

import { type AnchorHTMLAttributes, useSyncExternalStore } from "react";

const CHANGE = "contagium:navigate";

function subscribe(onChange: () => void) {
  addEventListener("popstate", onChange);
  addEventListener(CHANGE, onChange);
  return () => {
    removeEventListener("popstate", onChange);
    removeEventListener(CHANGE, onChange);
  };
}

/** The current path and query, re-rendering on every navigation. */
export const useLocation = () => useSyncExternalStore(subscribe, () => location.pathname + location.search);

/** Go to a path and query. Only a new page starts at the top and takes focus; a new query keeps the reader where they are. */
export function navigate(to: string, { replace = false } = {}) {
  if (to === location.pathname + location.search) return;
  const page = new URL(to, location.origin).pathname !== location.pathname;
  history[replace ? "replaceState" : "pushState"](null, "", to);
  dispatchEvent(new Event(CHANGE));
  if (page) {
    scrollTo(0, 0);
    requestAnimationFrame(() => document.getElementById("main")?.focus({ preventScroll: true }));
  }
  reveal();
}

/** Scroll to the element the URL's hash names once it exists: most of a page waits for the engine. */
export function reveal(hash = location.hash, frames = 600) {
  const id = decodeURIComponent(hash.slice(1));
  if (!id) return;
  const target = document.getElementById(id);
  if (target) target.scrollIntoView({ block: "start" });
  else if (frames > 0) requestAnimationFrame(() => reveal(hash, frames - 1));
}

export function Link({ to, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a
      href={to}
      {...rest}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
        event.preventDefault();
        navigate(to);
      }}
    />
  );
}
