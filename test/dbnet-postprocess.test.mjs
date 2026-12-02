import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require('../shared/text-detector-core.js');
const PostProcess = require('../shared/dbnet-postprocess.js');

function makeProbMap(paddedW, paddedH, rects = []) {
  const map = new Float32Array(paddedW * paddedH);
  for (const r of rects) {
    for (let y = r.y0; y < r.y1; y += 1) {
      if (y < 0 || y >= paddedH) continue;
      for (let x = r.x0; x < r.x1; x += 1) {
        if (x < 0 || x >= paddedW) continue;
        map[y * paddedW + x] = r.prob;
      }
    }
  }
  return map;
}

test('computePaddedDimensions keeps aspect ratio and aligns to multiples of 32', () => {
  const d = PostProcess.computePaddedDimensions(1459, 173);
  assert.equal(d.paddedW % 32, 0);
  assert.equal(d.paddedH % 32, 0);
  assert.ok(d.scaledW <= d.paddedW && d.scaledH <= d.paddedH);
  assert.ok(d.scaledW >= 160 && d.scaledW <= 480);
  assert.ok(d.scaledH >= 56 && d.scaledH <= 160);
});

test('extractBoxes ignores empty and low-probability noise maps', () => {
  const empty = makeProbMap(320, 96, []);
  assert.deepEqual(PostProcess.extractBoxes(empty, 320, 96, 300, 80, { sensitivity: 55 }), []);

  const faint = makeProbMap(320, 96, [{ x0: 100, y0: 30, x1: 180, y1: 42, prob: 0.25 }]);
  assert.deepEqual(PostProcess.extractBoxes(faint, 320, 96, 300, 80, { sensitivity: 55 }), []);
});

test('extractBoxes decodes single-line text, unclips properly, and ignores padded margin', () => {
  const map = makeProbMap(320, 96, [
    { x0: 80, y0: 34, x1: 220, y1: 46, prob: 0.88 },
    // Artifact placed solely inside right/bottom padding region must be ignored
    { x0: 305, y0: 82, x1: 318, y1: 94, prob: 0.95 },
  ]);
  const boxes = PostProcess.extractBoxes(map, 320, 96, 300, 80, { sensitivity: 55 });
  assert.equal(boxes.length, 1);
  assert.ok(boxes[0].x < 80 / 300, 'should unclip left edge');
  assert.ok(boxes[0].x + boxes[0].w > 220 / 300, 'should unclip right edge');
  assert.ok(boxes[0].y < 34 / 80, 'should unclip top edge');
  assert.ok(boxes[0].y + boxes[0].h > 46 / 80, 'should unclip bottom edge');
  assert.equal(boxes[0].confidence, 1);
});

test('extractBoxes keeps two separate subtitle lines distinct without overlapping', () => {
  const map = makeProbMap(320, 96, [
    { x0: 90, y0: 14, x1: 210, y1: 24, prob: 0.9 },
    { x0: 60, y0: 52, x1: 240, y1: 62, prob: 0.9 },
  ]);
  const boxes = PostProcess.extractBoxes(map, 320, 96, 300, 80, { sensitivity: 55 });
  assert.equal(boxes.length, 2);
  assert.ok(boxes[0].y + boxes[0].h <= boxes[1].y + 1e-6, 'two lines should not overlap');
});

test('extractBoxes merges same-line words separated by a small space', () => {
  const map = makeProbMap(320, 96, [
    { x0: 70, y0: 34, x1: 135, y1: 46, prob: 0.85 },
    { x0: 148, y0: 34, x1: 220, y1: 46, prob: 0.85 },
  ]);
  const boxes = PostProcess.extractBoxes(map, 320, 96, 300, 80, { sensitivity: 55 });
  assert.equal(boxes.length, 1);
});
