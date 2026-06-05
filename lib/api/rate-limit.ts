/**
 * ─── Constants ────────────────────────────────────────────────────────────────
 */

/**
 * Minimum interval between dispatched API requests.
 * 1.5 req/sec → 667ms — leaves 25% headroom under the 2 req/sec API limit.
 * Override with SPACETRADERS_RATE_LIMIT_RPS env var (e.g. "2" for 500ms).
 */
function getMinIntervalMs(): number {
  const rps = parseFloat(process.env.SPACETRADERS_RATE_LIMIT_RPS ?? "1.5");
  return Math.ceil(1000 / (isFinite(rps) && rps > 0 ? rps : 1.5));
}

/** Maximum retry attempts after a 429 before giving up and surfacing the error */
const MAX_RETRIES = 3;

/** Minimum retry wait regardless of what the API reports (avoids tight loops) */
const MIN_WAIT_MS = 100;

/** Buffer added on top of retryAfter to absorb clock skew */
const BUFFER_MS = 50;

const DEV = process.env.NODE_ENV === "development";

/**
 * ─── Helpers ──────────────────────────────────────────────────────────────────
 */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse the retryAfter delay from a 429 response body.
 * Returns milliseconds to wait.
 *
 * SpaceTraders 429 body:
 *   { "error": { "data": { "retryAfter": 0.206 } } }
 * retryAfter is in seconds (float).
 */
async function parseRetryDelayMs(response: Response): Promise<number> {
  try {
    const body = await response.json();
    const retryAfterSeconds = body?.error?.data?.retryAfter;
    if (typeof retryAfterSeconds === "number" && retryAfterSeconds >= 0) {
      return Math.max(Math.ceil(retryAfterSeconds * 1000) + BUFFER_MS, MIN_WAIT_MS);
    }
  } catch {
    // Non-JSON body or unexpected shape — fall through to default
  }
  return 1000; // safe default: 1 second
}

/**
 * ─── Global request queue ─────────────────────────────────────────────────────
 *
 * A promise-chain queue that serializes all outgoing API requests, ensuring
 * at most 1.5 req/sec (configurable). This prevents the thundering-herd
 * problem that occurs on cold cache when many concurrent server components
 * all try to fetch simultaneously and burn through the burst allowance.
 *
 * How it works:
 *   - Each call to withQueue() appends its work to the tail of a shared
 *     promise chain.
 *   - After each piece of work completes, the chain waits MIN_INTERVAL_MS
 *     before releasing the next item.
 *   - Retries happen *inside* the queue slot — a 429 holds the slot, waits
 *     retryAfter inline, and retries without re-entering the queue. This
 *     means retries don't cause re-ordering or additional back-pressure.
 *
 * The chain is stored on globalThis so it survives Next.js HMR module
 * reloads — without this, each hot reload would reset the chain and lose
 * knowledge of in-flight requests.
 *
 * Node.js is single-threaded, so reading/writing the chain reference is
 * safe without a mutex.
 */
const globalForQueue = globalThis as unknown as {
  _apiRequestChain: Promise<void> | undefined;
};

function withQueue<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const minIntervalMs = getMinIntervalMs();

  // Capture the current chain tail before we extend it.
  const prev = globalForQueue._apiRequestChain ?? Promise.resolve();

  // resolve/reject are captured here so the caller's promise can be settled
  // from inside the chain continuation below.
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const result = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  // Extend the chain: wait for the previous item to finish + its gap, then
  // run our work, then wait MIN_INTERVAL_MS before releasing the next item.
  globalForQueue._apiRequestChain = prev.then(async () => {
    if (DEV) {
      console.info(`[rate-limit] dispatching ${label}`);
    }
    try {
      resolve(await fn());
    } catch (err) {
      reject(err);
    }
    // Hold the chain for MIN_INTERVAL_MS after this request completes so the
    // next queued request doesn't fire immediately.
    await sleep(minIntervalMs);
  });

  return result;
}

/**
 * ─── Public API ───────────────────────────────────────────────────────────────
 *
 * retryingFetch — custom fetch for openapi-fetch's `fetch` option.
 *
 * Each call is serialized through the global queue (proactive rate limiting),
 * and retries on 429 inline within its queue slot (reactive fallback).
 *
 * The combination means:
 *   - Under normal conditions: requests are spaced at ≤1.5/sec, 429s don't
 *     happen.
 *   - If a 429 slips through (e.g. another process sharing the IP): the
 *     request waits retryAfter in-place and retries up to MAX_RETRIES times
 *     before surfacing the error.
 */
export async function retryingFetch(input: Request): Promise<Response> {
  // Label for logging: method + pathname only (no query params / auth headers)
  const label = `${input.method} ${new URL(input.url).pathname}`;

  return withQueue(label, async () => {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const isLastAttempt = attempt === MAX_RETRIES;
      // Clone preserves input's body stream for subsequent retries.
      // On the last attempt we use input directly (no more retries needed).
      const req = isLastAttempt ? input : input.clone();

      const response = await fetch(req);

      if (response.status !== 429 || isLastAttempt) {
        if (DEV && attempt > 0) {
          console.info(
            `[rate-limit] ${label} succeeded after ${attempt} retr${attempt === 1 ? "y" : "ies"}`
          );
        }
        return response;
      }

      const waitMs = await parseRetryDelayMs(response);
      if (DEV) {
        console.warn(
          `[rate-limit] 429 on ${label} (attempt ${attempt + 1}/${MAX_RETRIES + 1}) — waiting ${waitMs}ms`
        );
      }
      await sleep(waitMs);
    }

    // Unreachable — the loop always returns, but TypeScript requires this.
    return fetch(input);
  });
}
