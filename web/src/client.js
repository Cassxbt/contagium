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

  /**
   * Called with each step of a start, `{ step, ms, ... }`, from the engine now starting.
   * @type {((progress: any) => void) | null}
   */
  onprogress = null;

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
   * @returns {Promise<any>}
   */
  open({ wasm, data, statementMs = 10_000, fetchMs = 30_000, openMs = 90_000 }) {
    this.#settings = { wasm, data, statementMs, fetchMs, openMs };
    this.#stop(failure("Restarted", "the engine restarted"));
    const worker = new Worker(this.#url, { type: "module" });
    this.#worker = worker;
    this.#state = "opening";
    worker.onmessage = ({ data }) => {
      if (!data.progress) this.#settle(data);
      else if (worker === this.#worker) this.onprogress?.(data.progress);
    };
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

  // The request waits among the pending ones from the start, so a cancel, restart or close made
  // before the engine is ready rejects it, and it never reaches an engine it was not made for.
  call(name, ...args) {
    return this.#request(false, name, args);
  }

  /**
   * As `call`, resolving to `{ result, trace }`: each statement the engine ran for it, by name.
   * @returns {Promise<any>}
   */
  traced(name, ...args) {
    return this.#request(true, name, args);
  }

  #request(traced, name, args) {
    const worker = this.#worker;
    const ready = this.#ready;
    if (!ready) return Promise.reject(failure("Closed", "the engine is not open"));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, traced });
      ready.then(
        () => this.#post(worker, id, name, args),
        (error) => this.#reject(id, error),
      );
    });
  }

  /** Stop whatever is running: its call rejects as cancelled and the engine starts again. */
  cancel() {
    if (!this.#ready || !this.#settings) return Promise.resolve();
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
      this.#pending.set(id, { resolve, reject });
      this.#post(worker, id, name, args);
    });
  }

  #post(worker, id, name, args) {
    if (!this.#pending.has(id)) return;
    if (worker !== this.#worker) {
      this.#reject(id, failure("Closed", "the engine is not open"));
      return;
    }
    try {
      worker.postMessage({ id, call: name, args });
    } catch (error) {
      this.#reject(id, failure("InputError", `the request could not be sent: ${error.message}`));
    }
  }

  #reject(id, error) {
    this.#pending.get(id)?.reject(error);
    this.#pending.delete(id);
  }

  #settle({ id, result, error, trace }) {
    const waiting = this.#pending.get(id);
    if (!waiting) return;
    this.#pending.delete(id);
    if (!error) {
      waiting.resolve(waiting.traced ? { result, trace: trace ?? [] } : result);
      return;
    }
    waiting.reject(new EngineError(error));
    // A WebAssembly trap leaves the engine unusable, so start a fresh one; a trap while starting
    // fails the start instead, which would only trap again.
    if (error.trapped && this.#state === "ready") this.open(this.#settings).catch(() => {});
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
