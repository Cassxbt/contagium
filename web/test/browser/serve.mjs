// A static server for the browser tests. Requests under /stall/ never answer; a folder serves its
// index.html.

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, normalize, resolve, sep } from "node:path";

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".wasm": "application/wasm", ".css": "text/css",
  ".svg": "image/svg+xml", ".woff2": "font/woff2",
};

export function serve(root) {
  const base = resolve(root);
  const server = createServer(async (request, response) => {
    if (request.url.startsWith("/stall/")) return;
    const pathname = decodeURIComponent(new URL(request.url, "http://x").pathname);
    const path = resolve(base, `.${normalize(pathname.endsWith("/") ? `${pathname}index.html` : pathname)}`);
    if (path !== base && !path.startsWith(base + sep)) return response.writeHead(403).end();
    try {
      const body = await readFile(path);
      response.writeHead(200, {
        "Content-Type": TYPES[extname(path)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((ready) => server.listen(0, "127.0.0.1", () => ready(server)));
}
