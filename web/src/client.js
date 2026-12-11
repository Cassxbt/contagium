// The page's handle on the engine worker: each call returns a promise. Relate bounds every
// statement with a timeout; to stop one sooner, `cancel` ends the worker, since a busy worker reads
// no messages, and opens a fresh one. Quarters loaded before are fetched again when next asked for.

export class EngineError extends Error {
  constructor({ type, refusal, message, trapped }) {
    super(message);
    this.type = type;
    this.refusal = refusal;
    this.trapped = Boolean(trapped);
  }
}

export class EngineClient {
  #url;
  #settings;
  #worker;
  #opened;
  #pending = new Map();
  #next = 0;

  constructor(workerUrl) {
    this.#url = workerUrl;
  }

  /** Start the engine: `wasm` and `data` are URLs, `statementMs` bounds every statement. */
  open({ wasm, data, statementMs = 10_000 }) {
    this.#settings = { wasm, data, statementMs };
    this.#worker = new Worker(this.#url, { type: "module" });
    this.#worker.onmessage = ({ data: { id, result, error } }) => {
      const waiting = this.#pending.get(id);
      if (!waiting) return;
      this.#pending.delete(id);
      if (error) waiting.reject(new EngineError(error));
      else waiting.resolve(result);
    };
    this.#opened = this.#send("open", this.#settings);
    return this.#opened;
  }

  async call(name, ...args) {
    await this.#opened;
    return this.#send(name, ...args);
  }

  /** Stop whatever is running: its call rejects as cancelled and the engine starts again. */
  cancel() {
    this.#worker.terminate();
    for (const { reject } of this.#pending.values()) {
      reject(new EngineError({ type: "Cancelled", message: "query cancelled" }));
    }
    this.#pending.clear();
    return this.open(this.#settings);
  }

  terminate() {
    this.#worker.terminate();
  }

  #send(name, ...args) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage({ id, call: name, args });
    });
  }
}
