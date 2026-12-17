import test from "node:test";
import assert from "node:assert/strict";
import { createSyncQueue, mergeSyncOptions } from "../src/syncQueue.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness() {
  const timers = [];
  const queue = createSyncQueue({ setTimer: (fn) => timers.push(fn) });
  const runs = [];
  const start = (opts) => {
    const d = deferred();
    runs.push({ opts, ...d });
    return d.promise;
  };
  const entry = (opts) => queue.run(opts, start, entry);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const fireTimers = async () => {
    await tick();
    while (timers.length) timers.shift()();
    await tick();
  };
  return { queue, runs, entry, fireTimers, tick };
}

test("#17: Verify during a background pull waits for and reports a real full sync", async () => {
  const { runs, entry, fireTimers, tick } = harness();
  const background = entry({ pullOnly: true });
  await tick();
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0].opts, { forceFull: false, pullOnly: true });

  let verified = null;
  const verify = entry({ forceFull: true }).then((r) => (verified = r));
  runs[0].resolve({ kind: "pull-only" });
  assert.deepEqual(await background, { kind: "pull-only" });
  await tick();
  assert.equal(verified, null, "Verify must not resolve with the pull-only result");

  await fireTimers();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1].opts, { forceFull: true, pullOnly: false });
  runs[1].resolve({ kind: "full" });
  await verify;
  assert.deepEqual(verified, { kind: "full" });
});

test("#17: queued requests merge into one follow-up run", async () => {
  const { runs, entry, fireTimers, tick } = harness();
  entry({});
  await tick();
  const a = entry({ pullOnly: true });
  const b = entry({ forceFull: true });
  const c = entry({ pullOnly: true });
  assert.equal(a, b);
  assert.equal(b, c);
  runs[0].resolve("first");
  await fireTimers();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1].opts, { forceFull: true, pullOnly: false });
  runs[1].resolve("second");
  assert.equal(await a, "second");
});

test("#17: no in-flight sync runs immediately; failures propagate to the queued caller", async () => {
  const { runs, entry, fireTimers, tick } = harness();
  const first = entry({ forceFull: true });
  await tick();
  assert.deepEqual(runs[0].opts, { forceFull: true, pullOnly: false });
  const queued = entry({});
  runs[0].resolve("ok");
  await first;
  await fireTimers();
  runs[1].reject(new Error("boom"));
  await assert.rejects(queued, /boom/);
  // the queue is free again afterwards
  entry({});
  await tick();
  assert.equal(runs.length, 3);
});

test("mergeSyncOptions", () => {
  assert.deepEqual(mergeSyncOptions({ pullOnly: true }, { pullOnly: true }), { forceFull: false, pullOnly: true });
  assert.deepEqual(mergeSyncOptions({ pullOnly: true }, {}), { forceFull: false, pullOnly: false });
});
