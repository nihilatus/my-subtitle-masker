import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../shared/text-detector-core.js');
const Shared = require('../shared/defaults.js');

function createGradientBuffer(width, height) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = Math.round(35 + (x / width) * 55);
      data[idx + 1] = Math.round(45 + (y / height) * 45);
      data[idx + 2] = Math.round(70 + ((x + y) / (width + height)) * 40);
      data[idx + 3] = 255;
    }
  }
  return { data, width, height };
}

function setPixel(img, x, y, r, g, b) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const idx = (y * img.width + x) * 4;
  img.data[idx] = r;
  img.data[idx + 1] = g;
  img.data[idx + 2] = b;
  img.data[idx + 3] = 255;
}

/**
 * Draws realistic synthetic subtitle glyphs (bright strokes + dark outline)
 * between [xStart, xEnd) at vertical band [yTop, yTop + glyphHeight).
 */
function drawSyntheticSubtitleLine(img, xStart, xEnd, yTop, glyphHeight = 14) {
  const step = 9; // glyph width (6px) + letter gap (3px)
  const glyphW = 6;
  const midY = Math.floor(glyphHeight / 2);

  for (let gx = xStart; gx + glyphW <= xEnd; gx += step) {
    // Dark outline behind glyph
    for (let dy = -1; dy <= glyphHeight; dy += 1) {
      for (let dx = -1; dx <= glyphW; dx += 1) {
        setPixel(img, gx + dx, yTop + dy, 12, 12, 12);
      }
    }
    // Bright H / E / CJK-like box strokes (both horizontal & vertical strokes)
    for (let dy = 0; dy < glyphHeight; dy += 1) {
      for (let dx = 0; dx < glyphW; dx += 1) {
        const isStroke =
          dx === 0 ||
          dx === 1 ||
          dx === glyphW - 1 ||
          dy === 0 ||
          dy === 1 ||
          dy === midY ||
          dy === glyphHeight - 1;
        if (isStroke) {
          setPixel(img, gx + dx, yTop + dy, 250, 240, 145);
        }
      }
    }
  }
}

test('defaults: normalizeSettings handles smartDetect and detectSensitivity bounds', () => {
  const def = Shared.normalizeSettings({});
  assert.equal(def.smartDetect, false);
  assert.equal(def.detectSensitivity, 55);

  const custom = Shared.normalizeSettings({ smartDetect: true, detectSensitivity: 999 });
  assert.equal(custom.smartDetect, true);
  assert.equal(custom.detectSensitivity, 90);

  const low = Shared.normalizeSettings({ detectSensitivity: 1 });
  assert.equal(low.detectSensitivity, 20);
});

test('detectTextBoxes: smooth gradient with no subtitle produces 0 boxes', () => {
  const img = createGradientBuffer(320, 64);
  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.stats.isAllBlack, false);
  assert.equal(res.boxes.length, 0);
});

test('detectTextBoxes: all-black frame flags isAllBlack for DRM fallback', () => {
  const data = new Uint8ClampedArray(320 * 64 * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const res = Core.detectTextBoxes({ data, width: 320, height: 64 });
  assert.equal(res.stats.isAllBlack, true);
  assert.equal(res.boxes.length, 0);
});

test('detectTextBoxes: single short centered subtitle yields 1 tight centered box', () => {
  const img = createGradientBuffer(320, 64);
  // Centered short subtitle: x = 112..208 (35%..65%), y = 24..38
  drawSyntheticSubtitleLine(img, 112, 208, 24, 14);

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 1);

  const b = res.boxes[0];
  const centerX = b.x + b.w / 2;
  assert.ok(Math.abs(centerX - 0.5) < 0.08, `Expected centered box, got centerX=${centerX}`);
  assert.ok(b.w >= 0.28 && b.w <= 0.45, `Expected tight width around 0.30..0.40, got w=${b.w}`);
  assert.ok(b.x >= 0.25 && b.x + b.w <= 0.75, `Box should not span full ROI: ${JSON.stringify(b)}`);
});

test('detectTextBoxes: two-line uneven subtitle yields 2 separate tight boxes', () => {
  const img = createGradientBuffer(320, 72);
  // Top line: short centered (x=112..208, y=8..22)
  drawSyntheticSubtitleLine(img, 112, 208, 8, 14);
  // Bottom line: wide (x=40..280, y=44..58)
  drawSyntheticSubtitleLine(img, 40, 280, 44, 14);

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 2, `Expected 2 lines, got ${JSON.stringify(res.boxes)}`);

  const [topLine, botLine] = res.boxes;
  assert.ok(topLine.y < botLine.y, 'Top line should be above bottom line');
  assert.ok(
    topLine.y + topLine.h <= botLine.y + 1e-6,
    `Two lines should not overlap vertically: top=${JSON.stringify(topLine)}, bot=${JSON.stringify(botLine)}`
  );
  assert.ok(
    topLine.w < botLine.w - 0.2,
    `Expected top line (${topLine.w}) to be noticeably narrower than bottom line (${botLine.w})`
  );
});

test('detectTextBoxes: ignores a pure horizontal 1D seam/border line', () => {
  const img = createGradientBuffer(320, 64);
  // Draw a sharp 2px pure horizontal line across the frame
  for (let x = 20; x < 300; x += 1) {
    setPixel(img, x, 30, 250, 250, 250);
    setPixel(img, x, 31, 250, 250, 250);
  }
  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 0);
});

test('detectTextBoxes: ignores anime-style vertical/diagonal hair contours and isolates centered subtitle', () => {
  const img = createGradientBuffer(320, 64);
  // Bright lavender-like anime hair zones on left (x=0..90) and right (x=230..320)
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 90; x += 1) setPixel(img, x, y, 200, 195, 225);
    for (let x = 230; x < 320; x += 1) setPixel(img, x, y, 200, 195, 225);
  }
  // Draw multiple sharp black anime hair contour lines (including close parallel strands)
  const hairStarts = [15, 42, 68, 74, 245, 275, 298];
  for (const x0 of hairStarts) {
    for (let y = 0; y < 64; y += 1) {
      const x = x0 + Math.round((y - 32) * 0.15);
      setPixel(img, x, y, 15, 15, 20);
      setPixel(img, x + 1, y, 15, 15, 20);
    }
  }
  // Draw centered subtitle between x=112..208, y=28..42
  drawSyntheticSubtitleLine(img, 112, 208, 28, 14);

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 1, `Expected only 1 subtitle box, got ${JSON.stringify(res.boxes)}`);
  const b = res.boxes[0];
  assert.ok(b.x >= 0.28 && b.x + b.w <= 0.72, `Hair contours leaked into box: ${JSON.stringify(b)}`);
  assert.ok(b.y >= 0.25 && b.y + b.h <= 0.85, `Vertical extent leaked to full height: ${JSON.stringify(b)}`);
});

test('detectTextBoxes: short 3-char top line closely touching wide bottom line yields 2 separate boxes', () => {
  const img = createGradientBuffer(320, 64);
  // Short centered top line (~3 chars, x=132..176, y=10..24)
  drawSyntheticSubtitleLine(img, 132, 176, 10, 14);
  // Wide bottom line right below (x=24..296, y=30..44) with a tiny 1-glyph vertical bridge pixel
  drawSyntheticSubtitleLine(img, 24, 296, 30, 14);
  // Deliberately draw a 1-column descender/touch between top and bottom lines
  for (let y = 24; y <= 30; y += 1) {
    setPixel(img, 152, y, 250, 245, 240);
    setPixel(img, 153, y, 15, 15, 15);
  }

  for (const sens of [20, 55]) {
    const res = Core.detectTextBoxes(img, { sensitivity: sens });
    assert.equal(
      res.boxes.length,
      2,
      `Expected 2 separate lines at sens=${sens}, got ${JSON.stringify(res.boxes)}`
    );
    const [topLine, botLine] = res.boxes;
    assert.ok(topLine.w < 0.3, `Top line should stay short (got w=${topLine.w})`);
    assert.ok(botLine.w > 0.75, `Bottom line should stay wide (got w=${botLine.w})`);
  }
});

test('detectTextBoxes: rejects dense medium-contrast flower/foliage scenery with no subtitle', () => {
  const img = createGradientBuffer(320, 48);
  // Simulate anime foliage + colorful flowers (Y range ~35..135, busy small blobs)
  for (let y = 0; y < 48; y += 1) {
    for (let x = 0; x < 320; x += 1) {
      const leaf = ((x * 7 + y * 13) % 11) < 5;
      if (leaf) {
        setPixel(img, x, y, 28, 62, 34); // dark green leaf (Y~50)
      } else {
        setPixel(img, x, y, 52, 108, 56); // mid green leaf (Y~86)
      }
      // Clusters of orange/blue/pink flowers (Y~115..135)
      if ((x % 14 >= 3 && x % 14 <= 7) && (y % 12 >= 2 && y % 12 <= 6)) {
        setPixel(img, x, y, 190, 118, 42); // orange petal (Y~131)
      }
    }
  }
  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 0, `Expected 0 boxes on foliage scenery, got ${JSON.stringify(res.boxes)}`);
});

test('detectTextBoxes: rejects anime hand/strap + sailor uniform collar/anchor false positives', () => {
  const img = createGradientBuffer(320, 64);

  // Left region (x=96..152, y=18..62): diagonal white strap + dark brown violin + stacked anime fingers
  for (let y = 18; y < 62; y += 1) {
    for (let x = 96; x < 152; x += 1) {
      setPixel(img, x, y, 68, 42, 36); // dark brown wood
    }
    // White diagonal strap (8px wide) with dark anime ink borders
    const strapX = 102 + Math.round((y - 18) * 0.25);
    setPixel(img, strapX - 1, y, 22, 18, 18);
    for (let w = 0; w < 8; w += 1) {
      setPixel(img, strapX + w, y, 222, 218, 224);
    }
    setPixel(img, strapX + 8, y, 22, 18, 18);
  }
  // Stacked horizontal fingers (9px tall each) separated by dark ink outlines
  for (let fy = 28; fy <= 56; fy += 9) {
    for (let dy = 0; dy < 8; dy += 1) {
      for (let x = 114; x < 148; x += 1) {
        const isInk = dy === 0 || x === 114 || x === 147;
        if (isInk) setPixel(img, x, fy + dy, 28, 20, 18);
        else setPixel(img, x, fy + dy, 228, 192, 168);
      }
    }
  }

  // Right region (x=176..224, y=20..58): dark navy sailor collar + white stripes + blue tie with anchor emblem
  for (let y = 20; y < 58; y += 1) {
    for (let x = 176; x < 224; x += 1) {
      setPixel(img, x, y, 32, 44, 78); // navy sailor collar
    }
    // Diagonal white collar stripe
    const stripeX = 180 + Math.round((y - 20) * 0.2);
    for (let w = 0; w < 3; w += 1) setPixel(img, stripeX + w, y, 225, 228, 235);
    // Blue tie center (12px wide)
    for (let x = 194; x < 206; x += 1) setPixel(img, x, y, 68, 152, 215);
  }
  // Small white anchor icon on the blue tie (square ~8x10px)
  for (let y = 36; y < 46; y += 1) {
    setPixel(img, 199, y, 226, 232, 240);
    setPixel(img, 200, y, 226, 232, 240);
  }
  for (let x = 196; x <= 203; x += 1) {
    setPixel(img, x, 39, 226, 232, 240);
    setPixel(img, x, 45, 226, 232, 240);
  }

  for (const sens of [40, 55, 70]) {
    const res = Core.detectTextBoxes(img, { sensitivity: sens });
    assert.equal(
      res.boxes.length,
      0,
      `Expected 0 false positives on anime hand/collar at sens=${sens}, got ${JSON.stringify(res.boxes)}`
    );
  }

  // Now burn a real centered subtitle onto the same anime scene -> detects ONLY the subtitle cleanly
  drawSyntheticSubtitleLine(img, 108, 212, 26, 14);
  const withSub = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(withSub.boxes.length, 1, `Expected 1 subtitle box, got ${JSON.stringify(withSub.boxes)}`);
  assert.ok(withSub.boxes[0].h <= 0.45, `Subtitle box should stay tight vertically: ${JSON.stringify(withSub.boxes[0])}`);
});

test('SubtitleTemporalTracker: instant attack, hold through brief dropout, clean release', () => {
  const tracker = new Core.SubtitleTemporalTracker({ holdMs: 300 });
  const line = [{ x: 0.3, y: 0.5, w: 0.4, h: 0.3 }];

  // Instant appearance on first frame
  const t0 = tracker.update(line, 1000);
  assert.equal(t0.length, 1);
  assert.ok(Math.abs(t0[0].w - 0.4) < 1e-4);

  // Brief dropout at +150ms -> still held (anti-flicker)
  const t1 = tracker.update([], 1150);
  assert.equal(t1.length, 1);

  // Past holdMs at +350ms -> cleanly disappears
  const t2 = tracker.update([], 1350);
  assert.equal(t2.length, 0);

  // Expansion is immediate
  tracker.update([{ x: 0.35, y: 0.5, w: 0.3, h: 0.3 }], 2000);
  const expanded = tracker.update([{ x: 0.15, y: 0.5, w: 0.7, h: 0.3 }], 2070);
  assert.equal(expanded.length, 1);
  assert.ok(expanded[0].x <= 0.16 && expanded[0].w >= 0.69);
});

test('SubtitleTemporalTracker: suppresses 1-frame low-confidence glitch but confirms sustained 2-frame track', () => {
  const tracker = new Core.SubtitleTemporalTracker({ holdMs: 300 });
  const borderline = [{ x: 0.52, y: 0.6, w: 0.12, h: 0.25, confidence: 0.55 }];

  // Frame 1: tentative -> NOT shown yet (prevents 1-frame motion false positives)
  const f1 = tracker.update(borderline, 1000);
  assert.equal(f1.length, 0);

  // Vanishes on next frame -> never shown at all
  const f2 = tracker.update([], 1042);
  assert.equal(f2.length, 0);

  // When genuinely sustained across 2 consecutive frames -> promotes to confirmed and displays!
  assert.equal(tracker.update(borderline, 2000).length, 0);
  const confirmed = tracker.update(borderline, 2042);
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].confidence, undefined, 'Output boxes should remain clean {x,y,w,h}');
});

test('detectTextBoxes: captures outer thin punctuation/brackets on frame 0 via line-end extension', () => {
  const img = createGradientBuffer(320, 64);
  // Main subtitle body: x=104..216, y=24..38
  drawSyntheticSubtitleLine(img, 104, 216, 24, 14);

  // Outer left bracket (2px vertical bar + top/bottom tick) separated by 4px gap at x=97..99
  for (let dy = -1; dy <= 14; dy += 1) {
    for (let dx = -1; dx <= 3; dx += 1) setPixel(img, 97 + dx, 24 + dy, 12, 12, 12);
  }
  for (let dy = 0; dy < 14; dy += 1) setPixel(img, 97, 24 + dy, 250, 240, 145);
  for (let dx = 0; dx < 3; dx += 1) setPixel(img, 97 + dx, 24, 250, 240, 145);

  // Outer right exclamation mark (!) separated by 4px gap at x=221..222
  for (let dy = -1; dy <= 14; dy += 1) {
    for (let dx = -1; dx <= 2; dx += 1) setPixel(img, 221 + dx, 24 + dy, 12, 12, 12);
  }
  for (let dy = 0; dy < 10; dy += 1) setPixel(img, 221, 24 + dy, 250, 240, 145);
  setPixel(img, 221, 36, 250, 240, 145);
  setPixel(img, 221, 37, 250, 240, 145);

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 1);
  const b = res.boxes[0];
  assert.ok(
    b.x <= 97 / 320,
    `Left outer bracket at x=${(97 / 320).toFixed(3)} was clipped by box.x=${b.x.toFixed(3)}`
  );
  assert.ok(
    b.x + b.w >= 223 / 320,
    `Right outer exclamation at x=${(223 / 320).toFixed(3)} was clipped by boxRight=${(b.x + b.w).toFixed(3)}`
  );
});

test('detectTextBoxes: inside-out vertical tightening prevents height bloat from adjacent background lines', () => {
  const img = createGradientBuffer(320, 64);
  // Subtitle centered at y=16..30 (14px tall)
  drawSyntheticSubtitleLine(img, 80, 240, 16, 14);

  // High-contrast anime horizontal background lines (fingers/collar) sitting 3px below subtitle at y=34..58
  for (let fy = 34; fy <= 54; fy += 8) {
    for (let x = 90; x < 170; x += 1) {
      setPixel(img, x, fy, 18, 16, 18);
      setPixel(img, x, fy + 1, 18, 16, 18);
      for (let dy = 2; dy < 7; dy += 1) {
        setPixel(img, x, fy + dy, 215, 182, 160);
      }
    }
  }

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 1, `Expected 1 tight subtitle box, got ${JSON.stringify(res.boxes)}`);
  const b = res.boxes[0];
  assert.ok(
    b.h <= 0.42,
    `Expected tight height (<= 0.42) without background finger bloat, got h=${b.h.toFixed(3)}`
  );
  assert.ok(
    b.y <= 16 / 64 && b.y + b.h >= 30 / 64,
    `Box should still cover full subtitle y=16..30px, got y=${b.y.toFixed(3)}..${(b.y + b.h).toFixed(3)}`
  );
});

test('detectTextBoxes: covers BOTH lines of tightly-spaced equal-width 2-line subtitle without dropping line 2', () => {
  const img = createGradientBuffer(320, 64);
  // Equal-width 2-line subtitle separated by only 3px vertical gap (smaller than CELL_SIZE=4)
  drawSyntheticSubtitleLine(img, 88, 232, 12, 14); // y=12..26
  drawSyntheticSubtitleLine(img, 88, 232, 29, 14); // y=29..43 (3px gap)

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.ok(
    res.boxes.length >= 1 && res.boxes.length <= 2,
    `Expected 1 or 2 boxes covering both lines, got ${JSON.stringify(res.boxes)}`
  );

  // Verify BOTH top line (y=12..26) AND bottom line (y=29..43) are fully covered
  const coversLine1 = res.boxes.some((b) => b.y <= 13 / 64 && b.y + b.h >= 25 / 64);
  const coversLine2 = res.boxes.some((b) => b.y <= 30 / 64 && b.y + b.h >= 42 / 64);
  assert.ok(coversLine1, `Top line not covered: ${JSON.stringify(res.boxes)}`);
  assert.ok(coversLine2, `Bottom line was dropped: ${JSON.stringify(res.boxes)}`);
});

test('detectTextBoxes: preserves pure horizontal top bar of glyphs like 可/是 when lower half has dense dots', () => {
  const img = createGradientBuffer(320, 64);
  // Lower dense body + ellipsis dots at y=28..42, x=112..208
  drawSyntheticSubtitleLine(img, 112, 208, 28, 14);
  // Wide pure-horizontal top bar (like 可/是 top stroke) at y=24..25 above the left half (x=112..164)
  for (let x = 111; x <= 165; x += 1) {
    setPixel(img, x, 23, 12, 12, 12);
    setPixel(img, x, 24, 250, 250, 250);
    setPixel(img, x, 25, 250, 250, 250);
    setPixel(img, x, 26, 12, 12, 12);
  }

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 1);
  assert.ok(
    res.boxes[0].y <= 24 / 64,
    `Top horizontal bar at y=${(24 / 64).toFixed(3)} was clipped by box.y=${res.boxes[0].y.toFixed(3)}`
  );
});

test('detectTextBoxes: detects 2-char centered subtitle immediately even when touching anime hand lines above', () => {
  const img = createGradientBuffer(320, 64);
  // Short 2-char centered subtitle (width ~22px = 6 cols, height 18px) at x=149..171, y=26..44
  drawSyntheticSubtitleLine(img, 149, 171, 26, 18);
  // Anime hand contour touching directly above the 2-char subtitle (y=12..25), pushing raw aspect < 1.25
  for (let y = 12; y <= 25; y += 1) {
    for (let x = 148; x <= 172; x += 1) {
      const isLine = x === 152 || x === 164 || y === 18;
      if (isLine) setPixel(img, x, y, 24, 18, 18);
      else setPixel(img, x, y, 212, 178, 158);
    }
  }

  const res = Core.detectTextBoxes(img, { sensitivity: 55 });
  assert.equal(res.boxes.length, 1, `Expected 2-char subtitle to trigger immediately, got ${JSON.stringify(res.boxes)}`);
  assert.equal(res.boxes[0].confidence, 1, 'Centered 2-char subtitle must have instant confidence=1');
});

test('detectTextBoxes: rejects anime pastel pleated/frilly clothing with colored line-art (no black outline or bright text core)', () => {
  const img = createGradientBuffer(320, 64);
  // Simulate anime pleated cream blouse (Y~205) with warm maroon/brown ink pleats & buttons (Y~72..82)
  for (let y = 16; y < 48; y += 1) {
    for (let x = 110; x < 210; x += 1) {
      const isPleat = (x - 110) % 6 <= 1;
      const isRuffle = y === 18 || y === 19 || y === 42 || y === 43 || (y % 9 === 0 && x >= 145 && x <= 175);
      if (isPleat || isRuffle) {
        setPixel(img, x, y, 108, 60, 66); // warm anime maroon ink (Y~75)
      } else {
        setPixel(img, x, y, 218, 204, 202); // cream anime blouse (Y~208)
      }
    }
  }

  for (const sens of [40, 55]) {
    const res = Core.detectTextBoxes(img, { sensitivity: sens });
    assert.equal(
      res.boxes.length,
      0,
      `Expected 0 false positives on pastel pleated blouse at sens=${sens}, got ${JSON.stringify(res.boxes)}`
    );
  }
});

test('SubtitleTemporalTracker: converges vertical bloat back down quickly', () => {
  const tracker = new Core.SubtitleTemporalTracker({ holdMs: 300 });
  // Frame 1: momentarily tall box (h=0.50)
  tracker.update([{ x: 0.25, y: 0.2, w: 0.5, h: 0.5 }], 1000);
  // Frames 2-3: tight box (h=0.30)
  tracker.update([{ x: 0.25, y: 0.3, w: 0.5, h: 0.3 }], 1042);
  const f3 = tracker.update([{ x: 0.25, y: 0.3, w: 0.5, h: 0.3 }], 1084);
  assert.equal(f3.length, 1);
  assert.ok(f3[0].h < 0.35, `Expected rapid vertical shrink convergence, got h=${f3[0].h.toFixed(3)}`);
});

test('detectTextBoxes: runs comfortably fast on 320x64 ROI', () => {
  const img = createGradientBuffer(320, 64);
  drawSyntheticSubtitleLine(img, 60, 260, 22, 16);
  const scratch = {};

  // Warmup
  for (let i = 0; i < 5; i += 1) {
    Core.detectTextBoxes(img, { sensitivity: 55, scratch });
  }

  const start = performance.now();
  const runs = 30;
  for (let i = 0; i < runs; i += 1) {
    Core.detectTextBoxes(img, { sensitivity: 55, scratch });
  }
  const avgMs = (performance.now() - start) / runs;
  assert.ok(avgMs < 15, `Expected fast per-frame detection (<15ms), got ${avgMs.toFixed(2)}ms`);
});
