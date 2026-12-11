// The page's handle on the engine worker. Every call returns a promise that settles: with the
// answer, with the engine's error, or with an EngineError when the engine fails, is cancelled,
// restarts or closes. Relate bounds every statement with a timeout; to stop one sooner, `cancel`
// ends the worker, since a busy worker reads no messages, and opens a fresh one. Quarters loaded
// before are fetched again when next asked for.

export class EngineError extends Error {
  constructor({ type, refusal, message, trapped }) {
    super(message);
    this.type = type;
    this.refusal = refusal;
    this.trapped = Boolean(trapped);
  }
}

const failure = (type, message) => new EngineError({ type, message });

export class EngineClient {
  #url;
  #settings = null;
  #worker = null;
  #ready = null;
  #state = "closed";
  #pending = new Map();
  #next = 0;

  constructor(workerUrl) {
    this.#url = workerUrl;
  }

  /** closed, opening, ready or failed. */
  get state() {
    return this.#state;
  }

  /**
   * Start the engine, or restart it: anything still waiting on the previous one is rejected.
   * `wasm` and `data` are URLs; `statementMs` bounds every statement, `fetchMs` every download and
   * `openMs` the whole start.
   */
  open({ wasm, data, statementMs = 10_000, fetchMs = 30_000, openMs = 90_000 }) {
    this.#settings = { wasm, data, statementMs, fetchMs, openMs };
    this.#stop(failure("Restarted", "the engine restarted"));
    const worker = new Worker(this.#url, { type: "module" });
    this.#worker = worker;
    this.#state = "opening";
    worker.onmessage = ({ data }) => this.#settle(data);
    worker.onerror = (event) => {
      event.preventDefault();
      this.#fail(worker, `the engine stopped: ${event.message || "its code did not load"}`);
    };
    worker.onmessageerror = () => this.#fail(worker, "the engine sent a reply that could not be read");
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(failure("EngineFailed", `the engine did not start within ${openMs / 1000} s`)), openMs);
    });
    const opening = this.#send(worker, "open", { wasm, data, statementMs, fetchMs });
    this.#ready = Promise.race([opening, late]).then(
      (opened) => {
        clearTimeout(timer);
        if (this.#worker === worker) this.#state = "ready";
        return opened;
      },
      (error) => {
        clearTimeout(timer);
        this.#fail(worker, error.message);
        throw error;
      },
    );
    return this.#ready;
  }

  async call(name, ...args) {
    if (!this.#ready) throw failure("Closed", "the engine is not open");
    await this.#ready;
    return this.#send(this.#worker, name, ...args);
  }

  /** Stop whatever is running: its call rejects as cancelled and the engine starts again. */
  cancel() {
    if (!this.#settings) return Promise.resolve();
    this.#stop(failure("Cancelled", "query cancelled"));
    return this.open(this.#settings);
  }

  close() {
    this.#stop(failure("Closed", "the engine was closed"));
    this.#ready = null;
    this.#state = "closed";
  }

  #send(worker, name, ...args) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      if (!worker || worker !== this.#worker) {
        reject(failure("Closed", "the engine is not open"));
        return;
      }
      this.#pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, call: name, args });
      } catch (error) {
        this.#pending.delete(id);
        reject(failure("InputError", `the request could not be sent: ${error.message}`));
      }
    });
  }

  #settle({ id, result, error }) {
    const waiting = this.#pending.get(id);
    if (!waiting) return;
    this.#pending.delete(id);
    if (!error) {
      waiting.resolve(result);
      return;
    }
    waiting.reject(new EngineError(error));
    // a WebAssembly trap leaves the engine unusable, so start a fresh one
    if (error.trapped && this.#settings) this.open(this.#settings).catch(() => {});
  }

  #fail(worker, message) {
    if (worker !== this.#worker) return;
    const error = failure("EngineFailed", message);
    this.#stop(error);
    this.#state = "failed";
    this.#ready = Promise.reject(error);
    this.#ready.catch(() => {});
  }

  #stop(error) {
    this.#worker?.terminate();
    this.#worker = null;
    for (const { reject } of this.#pending.values()) reject(error);
    this.#pending.clear();
  }
}
