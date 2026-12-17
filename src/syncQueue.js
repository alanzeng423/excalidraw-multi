/**
 * Serialises Cloud Sync runs. A request that arrives while a run is in flight
 * is queued (merged with other queued requests) and its promise resolves with
 * the result of the run that actually honoured it — so e.g. a full "Verify"
 * requested during a background pull waits for, and reports, a real full sync.
 */
export function mergeSyncOptions(a, b) {
  return {
    // Any queued full verification wins; push unless every request was pull-only.
    forceFull: Boolean(a.forceFull || b.forceFull),
    pullOnly: Boolean(a.pullOnly && b.pullOnly),
  };
}

export function createSyncQueue({
  retryDelayMs = 300,
  setTimer = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  let inFlight = null;
  let queued = null; // { opts, promise, resolve, reject }

  return {
    get busy() {
      return Boolean(inFlight);
    },
    /**
     * @param opts     { forceFull, pullOnly }
     * @param start    (opts) => Promise — performs one sync run
     * @param relaunch (opts) => Promise — re-enters the public entry point for a
     *                 queued request (so credential/offline checks run again)
     */
    run(opts, start, relaunch) {
      const normalized = mergeSyncOptions(opts, opts);
      if (inFlight) {
        if (!queued) {
          let resolve;
          let reject;
          const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
          });
          queued = { opts: normalized, promise, resolve, reject };
        } else {
          queued.opts = mergeSyncOptions(queued.opts, normalized);
        }
        return queued.promise;
      }
      const current = Promise.resolve()
        .then(() => start(normalized))
        .finally(() => {
          if (inFlight === current) inFlight = null;
          if (!queued) return;
          const next = queued;
          queued = null;
          setTimer(() => {
            Promise.resolve()
              .then(() => relaunch(next.opts))
              .then(next.resolve, next.reject);
          }, retryDelayMs);
        });
      inFlight = current;
      return current;
    },
  };
}
