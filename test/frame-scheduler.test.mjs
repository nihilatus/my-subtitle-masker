import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { AdaptiveFrameScheduler } = require('../shared/frame-scheduler.js');

test('AdaptiveFrameScheduler: 23.976fps @ 60Hz (3:2 pulldown with jitter) never skips a single frame', () => {
  const sched = new AdaptiveFrameScheduler();
  // Alternating ~33.3ms and ~50ms intervals with realistic +/-4ms compositor jitter (including 28.5ms!)
  const deltas = [28.5, 53.2, 29.8, 51.0, 29.1, 52.4, 31.2, 49.5, 28.9, 53.0];
  let now = 1000;
  let mediaTime = 0;

  let sampled = 0;
  const totalFrames = 60;
  for (let i = 0; i < totalFrames; i += 1) {
    const ok = sched.shouldSample(now, mediaTime);
    if (ok) sampled += 1;
    now += deltas[i % deltas.length];
    mediaTime += 1 / 23.976;
  }

  assert.equal(sampled, totalFrames, 'All 23.976fps frames must be sampled with zero skips');
  assert.equal(sched.getStride(), 1);
});

test('AdaptiveFrameScheduler: deduplicates repeated callbacks with identical mediaTime', () => {
  const sched = new AdaptiveFrameScheduler();
  assert.equal(sched.shouldSample(1000, 12.5), true);
  assert.equal(sched.shouldSample(1016, 12.5), false);
  assert.equal(sched.shouldSample(1033, 12.50001), false);
  assert.equal(sched.shouldSample(1041, 12.5417), true);
});

test('AdaptiveFrameScheduler: 60fps video smoothly switches to steady integer stride=2 (30fps)', () => {
  const sched = new AdaptiveFrameScheduler();
  let now = 0;
  let mediaTime = 0;

  // Warm up 20 frames at 60fps (16.67ms)
  for (let i = 0; i < 20; i += 1) {
    sched.shouldSample(now, mediaTime);
    now += 16.67;
    mediaTime += 1 / 60;
  }
  assert.equal(sched.getStride(), 2);

  // Over the next 40 frames, verify exact alternating pattern (no beating!)
  const pattern = [];
  for (let i = 0; i < 40; i += 1) {
    pattern.push(sched.shouldSample(now, mediaTime));
    now += 16.67;
    mediaTime += 1 / 60;
  }
  const sampledCount = pattern.filter(Boolean).length;
  assert.equal(sampledCount, 20, '60fps steady state should sample exactly 50% (30fps)');
  for (let i = 1; i < pattern.length; i += 1) {
    assert.notEqual(pattern[i], pattern[i - 1], 'Stride=2 must alternate cleanly without beating');
  }
});

test('AdaptiveFrameScheduler: 24fps at 2x speed (48fps) switches to stride=2 and back to 1 at 1x without oscillation', () => {
  const sched = new AdaptiveFrameScheduler();
  let now = 0;
  let mediaTime = 0;

  // 1x speed (24fps -> 41.7ms)
  for (let i = 0; i < 15; i += 1) {
    assert.equal(sched.shouldSample(now, mediaTime), true);
    now += 41.7;
    mediaTime += 1 / 24;
  }
  assert.equal(sched.getStride(), 1);

  // Switch to 2x speed (48fps -> 20.8ms)
  for (let i = 0; i < 25; i += 1) {
    sched.shouldSample(now, mediaTime);
    now += 20.8;
    mediaTime += 1 / 24;
  }
  assert.equal(sched.getStride(), 2);

  // Switch back to 1x speed (41.7ms) -> returns cleanly to stride=1
  for (let i = 0; i < 20; i += 1) {
    sched.shouldSample(now, mediaTime);
    now += 41.7;
    mediaTime += 1 / 24;
  }
  assert.equal(sched.getStride(), 1);
});

test('AdaptiveFrameScheduler: ignores long pause gaps without corrupting EMA', () => {
  const sched = new AdaptiveFrameScheduler();
  let now = 0;
  let mediaTime = 0;
  for (let i = 0; i < 20; i += 1) {
    sched.shouldSample(now, mediaTime);
    now += 16.67;
    mediaTime += 1 / 60;
  }
  assert.equal(sched.getStride(), 2);

  // 5-second pause
  now += 5000;
  mediaTime += 1 / 60;
  sched.shouldSample(now, mediaTime);
  // Still stride=2 because the 5000ms gap was ignored
  assert.equal(sched.getStride(), 2);
});

test('AdaptiveFrameScheduler: forceStride1 samples every 60fps frame during idle/attack and cleanly resumes stride=2', () => {
  const sched = new AdaptiveFrameScheduler();
  let now = 0;
  let mediaTime = 0;

  // Warm up into steady 60fps (stride=2)
  for (let i = 0; i < 20; i += 1) {
    sched.shouldSample(now, mediaTime);
    now += 16.67;
    mediaTime += 1 / 60;
  }
  assert.equal(sched.getStride(), 2);

  // While forceStride1 is true (waiting for a new subtitle), every single 60fps frame must be sampled
  for (let i = 0; i < 10; i += 1) {
    assert.equal(
      sched.shouldSample(now, mediaTime, { forceStride1: true }),
      true,
      `Expected every frame sampled when forceStride1=true (i=${i})`
    );
    now += 16.67;
    mediaTime += 1 / 60;
  }

  // Once subtitle is steady and forceStride1 turns off, stride=2 resumes smoothly without beating
  const resumed = [];
  for (let i = 0; i < 20; i += 1) {
    resumed.push(sched.shouldSample(now, mediaTime, { forceStride1: false }));
    now += 16.67;
    mediaTime += 1 / 60;
  }
  assert.equal(resumed.filter(Boolean).length, 10);
});
