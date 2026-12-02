import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Shared = require('../shared/defaults.js');

function assertAlmostEqual(actual, expected, eps = 1e-4) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`
  );
}

test('computeRenderedVideoRect: 16:9 video in 16:9 container (exact fit)', () => {
  const rect = Shared.computeRenderedVideoRect(
    { left: 100, top: 50, width: 1280, height: 720 },
    1920,
    1080,
    'contain'
  );
  assertAlmostEqual(rect.left, 100);
  assertAlmostEqual(rect.top, 50);
  assertAlmostEqual(rect.width, 1280);
  assertAlmostEqual(rect.height, 720);
});

test('computeRenderedVideoRect: 16:9 video in 21:9 fullscreen (pillarbox)', () => {
  const rect = Shared.computeRenderedVideoRect(
    { left: 0, top: 0, width: 2560, height: 1080 },
    1920,
    1080,
    'contain'
  );
  // 16:9 at height 1080 => width = 1920, left offset = (2560 - 1920) / 2 = 320
  assertAlmostEqual(rect.left, 320);
  assertAlmostEqual(rect.top, 0);
  assertAlmostEqual(rect.width, 1920);
  assertAlmostEqual(rect.height, 1080);
});

test('computeRenderedVideoRect: 16:9 video in 4:3 container (letterbox)', () => {
  const rect = Shared.computeRenderedVideoRect(
    { left: 0, top: 0, width: 800, height: 600 },
    1920,
    1080,
    'contain'
  );
  // 16:9 at width 800 => height = 450, top offset = (600 - 450) / 2 = 75
  assertAlmostEqual(rect.left, 0);
  assertAlmostEqual(rect.top, 75);
  assertAlmostEqual(rect.width, 800);
  assertAlmostEqual(rect.height, 450);
});

test('computeRenderedVideoRect: object-fit cover and fill', () => {
  const cover = Shared.computeRenderedVideoRect(
    { left: 0, top: 0, width: 800, height: 600 },
    1920,
    1080,
    'cover'
  );
  // height = 600 => width = 600 * (16/9) = 1066.6667, left = -133.3333
  assertAlmostEqual(cover.height, 600);
  assertAlmostEqual(cover.width, 600 * (16 / 9));
  assertAlmostEqual(cover.left, (800 - cover.width) / 2);

  const fill = Shared.computeRenderedVideoRect(
    { left: 10, top: 20, width: 800, height: 600 },
    1920,
    1080,
    'fill'
  );
  assert.deepEqual(fill, { left: 10, top: 20, width: 800, height: 600 });
});

test('ratioRect <-> pixels roundtrip preserves subtitle alignment in fullscreen', () => {
  const normalRendered = Shared.computeRenderedVideoRect(
    { left: 40, top: 80, width: 800, height: 450 },
    1920,
    1080,
    'contain'
  );
  const ratio = { x: 0.1, y: 0.8, w: 0.8, h: 0.15 };
  const normalPx = Shared.ratioRectToPixels(ratio, normalRendered);
  const backRatio = Shared.pixelsToRatioRect(normalPx, normalRendered);

  assertAlmostEqual(backRatio.x, ratio.x);
  assertAlmostEqual(backRatio.y, ratio.y);
  assertAlmostEqual(backRatio.w, ratio.w);
  assertAlmostEqual(backRatio.h, ratio.h);

  // Enter ultrawide fullscreen (2560x1080, pillarboxed 1920x1080)
  const fsRendered = Shared.computeRenderedVideoRect(
    { left: 0, top: 0, width: 2560, height: 1080 },
    1920,
    1080,
    'contain'
  );
  const fsPx = Shared.ratioRectToPixels(backRatio, fsRendered);

  // Should land inside the actual 1920x1080 picture (left starts at 320 + 0.1*1920 = 512)
  assertAlmostEqual(fsPx.left, 320 + 0.1 * 1920);
  assertAlmostEqual(fsPx.top, 0.8 * 1080);
  assertAlmostEqual(fsPx.width, 0.8 * 1920);
  assertAlmostEqual(fsPx.height, 0.15 * 1080);
});

test('clampRatioRect keeps mask inside [0, 1] with minimum dimensions', () => {
  const clamped = Shared.clampRatioRect({ x: -0.2, y: 0.99, w: 0.01, h: 0.005 });
  assertAlmostEqual(clamped.x, 0);
  assertAlmostEqual(clamped.w, Shared.MIN_MASK_WIDTH_RATIO);
  assertAlmostEqual(clamped.h, Shared.MIN_MASK_HEIGHT_RATIO);
  assertAlmostEqual(clamped.y, 1 - Shared.MIN_MASK_HEIGHT_RATIO);
});
