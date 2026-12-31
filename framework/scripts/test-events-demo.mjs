// Run against an explicitly selected Launcher, independent of any user's game or desktop.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { checkEvent } from './check-bridge-contract.mjs';

assert.ok(process.argv[2], 'Supply the path to a built launcher');
const url = 'http://127.0.0.1:38133';
// Use the actual TypeScript consumer, including its stream decoder.
const bundle = await build({
  stdin: {
    contents: "export * from '../runtime/src/feed-events'; export * from '../runtime/src/event-stream';",
    resolveDir: import.meta.dirname,
  },
  platform: 'node',
  format: 'esm',
  write: false,
  bundle: true,
});
const { applyFeedEvent, readEventStream } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
);

const child = spawn(resolve(process.argv[2]), ['--desktop'], {
  env: { ...process.env, RA3_AGENT_DESKTOP_MODE: 'demo' },
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
});
const done = once(child, 'close');
const controller = new AbortController();
const deadline = setTimeout(() => controller.abort(), 60000);
try {
  // Never contact a different instance if our child could not acquire the port.
  const ready = await Promise.race([once(child.stdout, 'data'), done]);
  assert.ok(String(ready[0]).includes('listening at ' + url), 'Could not start an isolated demo');
  let feed,
    compared = 0,
    beats = 0,
    deltaBytes = 0,
    fullBytes = 0;
  const counts = {};
  let last, stoppingAt, checkedSecondClient = false;
  const phases = [];
  const result = await readEventStream(
    url + '/v1/events',
    controller,
    2500,
    async (event, data) => {
      checkEvent(event, data);
      counts[event] = (counts[event] ?? 0) + 1;
      feed = applyFeedEvent(feed, event, data);
      const { status, snapshot } = feed;
      if (phases.at(-1) !== status.gamePhase) phases.push(status.gamePhase);
      if (snapshot && snapshot.sequence !== last) {
        last = snapshot.sequence;
        assert.equal(feed.mapReady, true);
        const ref = await fetch(url + '/v1/snapshot', { signal: AbortSignal.timeout(1250) });
        assert.equal(ref.status, 200);
        const current = await ref.json();
        if (snapshot.sequence === current.sequence) {
          assert.deepEqual(snapshot, current);
          compared++;
        }
        if (data.delta) {
          deltaBytes += Buffer.byteLength(JSON.stringify(data));
          fullBytes += Buffer.byteLength(JSON.stringify({ status, snapshot, sound: feed.sound }));
        }
        if (compared >= 10 && !checkedSecondClient) {
          const other = new AbortController();
          await readEventStream(
            url + '/v1/events',
            other,
            1500,
            async (name, initial) => {
              assert.equal(name, 'init');
              const second = applyFeedEvent(undefined, name, initial);
              assert.equal(second.status.matchId, status.matchId);
              assert.ok(second.snapshot.sequence >= snapshot.sequence);
              checkedSecondClient = true;
              other.abort();
            },
            () => {},
          );
          assert.ok(checkedSecondClient);
        }
      }
      if (event === 'snapshot_stale') {
        assert.equal(snapshot.sequence, last);
        assert.equal(snapshot.freshness, 'stale');
      }
      if (event === 'match_end') {
        assert.equal(snapshot, null);
        assert.equal(feed.mapReady, false);
        // The live stream itself must not prevent the managed launcher from quitting.
        stoppingAt = performance.now();
        child.stdin.end();
      }
    },
    () => beats++,
  );
  assert.equal(result, 'closed');
  assert.equal(controller.signal.aborted, false);
  assert.ok(stoppingAt && performance.now() - stoppingAt < 3000);
  // A fast local connection can observe startup before the demo's first clock tick.
  assert.deepEqual(phases.slice(-4), ['menu', 'loading', 'in_match', 'menu']);
  assert.ok(checkedSecondClient);
  assert.ok(compared > 150 && beats > 5 && counts.snapshot_delta > 150);
  assert.equal(counts.snapshot_stale, 1);
  assert.equal(counts.match_end, 1);
  assert.ok(deltaBytes < fullBytes);
  console.log({ phases, counts, compared, beats, deltaBytes, fullBytes });
} finally {
  controller.abort();
  clearTimeout(deadline);
  child.stdin.end();
  const timer = new AbortController();
  await Promise.race([done, delay(3000, undefined, { signal: timer.signal }).then(() => child.kill())]);
  timer.abort();
  assert.equal((await done)[0], 0);
}
