// The page's one engine: the tested worker and client from src/, bundled by Vite with the WASM.

import wasm from "@relate/relate-wasm/relate_bg.wasm?url";

import { EngineClient } from "../src/client.js";
import worker from "../src/worker.js?worker&url";
import pkg from "../package.json";

export const RELATE_VERSION = pkg.dependencies["@relate/relate-wasm"];

export const engine = new EngineClient(worker);

export const settings = {
  wasm,
  data: new URL("data/", new URL(import.meta.env.BASE_URL, location.origin)).href,
  statementMs: 10_000,
};

export interface Progress {
  step: "wasm" | "graph" | "claims";
  ms: number;
  quarter?: string;
}

export interface EngineFailure {
  type: string;
  refusal?: string;
  message: string;
}

export const asFailure = (error: unknown): EngineFailure => {
  const { type = "Error", refusal, message = String(error) } = (error ?? {}) as Partial<EngineFailure>;
  return { type, refusal, message };
};
