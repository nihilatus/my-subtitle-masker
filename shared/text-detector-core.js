(function initTextDetectorCore(root) {
  'use strict';

  const CELL_SIZE = 4;
  const MAX_OUTPUT_BOXES = 8;

  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.min(Math.max(value, min), max);
  }

  function ensureBuffers(scratch, pixelCount, cellCount) {
    const buf = scratch || {};
    if (!buf.luma || buf.luma.length < pixelCount) {
      buf.luma = new Uint8Array(pixelCount);
      buf.prevLuma = new Uint8Array(pixelCount);
      buf.hStrokePx = new Uint8Array(pixelCount);
      buf.vStrokePx = new Uint8Array(pixelCount);
      buf.prevWidth = 0;
      buf.prevHeight = 0;
    }
    if (!buf.lumaHist) {
      buf.lumaHist = new Uint32Array(256);
    }
    if (!buf.hBright || buf.hBright.length < cellCount) {
      buf.hBright = new Uint16Array(cellCount);
      buf.hDark = new Uint16Array(cellCount);
      buf.vBright = new Uint16Array(cellCount);
      buf.vDark = new Uint16Array(cellCount);
      buf.hRuns = new Uint16Array(cellCount);
      buf.active = new Uint8Array(cellCount);
      buf.bridged = new Uint8Array(cellCount);
      buf.visited = new Uint8Array(cellCount);
      buf.queue = new Int32Array(cellCount);
    }
    return buf;
  }

  /**
   * Computes robust luminance percentiles (p05, p95, p98) and dynamic range (p95 - p05)
   * inside a grid component using a 256-bin histogram (O(pixels), no sorting).
   * Real burned-in subtitles have high dynamic range and either a dark outline/text anchor
   * or crisp bright glyph cores, whereas foliage and clothing shading sit much narrower.
   */
  function computeComponentLumaStats(luma, width, height, comp, hist) {
    hist.fill(0);
    const x0 = Math.max(0, comp.minC * CELL_SIZE);
    const x1 = Math.min(width, (comp.maxC + 1) * CELL_SIZE);
    const y0 = Math.max(0, comp.minR * CELL_SIZE);
    const y1 = Math.min(height, (comp.maxR + 1) * CELL_SIZE);
    const total = (x1 - x0) * (y1 - y0);
    if (total <= 0) {
      return { span: 0, p05: 0, p95: 0, p98: 0 };
    }

    for (let y = y0; y < y1; y += 1) {
      const rowOff = y * width;
      for (let x = x0; x < x1; x += 1) {
        hist[luma[rowOff + x]] += 1;
      }
    }

    const lowTarget = Math.max(1, Math.floor(total * 0.05));
    const highTarget95 = Math.max(1, Math.floor(total * 0.05));
    const highTarget98 = Math.max(1, Math.floor(total * 0.02));

    let p05 = 0;
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += hist[v];
      if (acc >= lowTarget) {
        p05 = v;
        break;
      }
    }

    let p95 = 255;
    let p98 = 255;
    let found98 = false;
    acc = 0;
    for (let v = 255; v >= 0; v -= 1) {
      acc += hist[v];
      if (!found98 && acc >= highTarget98) {
        p98 = v;
        found98 = true;
      }
      if (acc >= highTarget95) {
        p95 = v;
        break;
      }
    }

    return { span: p95 - p05, p05, p95, p98 };
  }

  /**
   * Measures what fraction of bright pixels inside active cells belong to genuinely thin
   * strokes (steep luminance drop within 2..3px horizontally or vertically).
   * Real subtitle glyphs (with or without dark outlines, even on snow) score ~0.80..1.00,
   * whereas wide anime straps, sailor collars, and lit skin patches score ~0.15..0.55.
   */
  function computeThinBrightRatio(luma, width, height, comp, active, cols, brightThresh, dropThresh) {
    let brightCount = 0;
    let thinCount = 0;

    for (let r = comp.minR; r <= comp.maxR; r += 1) {
      const rOff = r * cols;
      const y0 = r * CELL_SIZE;
      const y1 = Math.min(height, y0 + CELL_SIZE);

      for (let c = comp.minC; c <= comp.maxC; c += 1) {
        if (!active[rOff + c]) continue;
        const x0 = c * CELL_SIZE;
        const x1 = Math.min(width, x0 + CELL_SIZE);

        for (let py = y0; py < y1; py += 1) {
          const pRow = py * width;
          const ym2 = (py >= 2 ? py - 2 : 0) * width;
          const yp2 = (py + 2 < height ? py + 2 : height - 1) * width;
          const ym3 = (py >= 3 ? py - 3 : 0) * width;
          const yp3 = (py + 3 < height ? py + 3 : height - 1) * width;

          for (let px = x0; px < x1; px += 1) {
            const v = luma[pRow + px];
            if (v < brightThresh) continue;
            brightCount += 1;

            const xm2 = px >= 2 ? px - 2 : 0;
            const xp2 = px + 2 < width ? px + 2 : width - 1;
            const xm3 = px >= 3 ? px - 3 : 0;
            const xp3 = px + 3 < width ? px + 3 : width - 1;

            let minN = luma[pRow + xm2];
            let s = luma[pRow + xp2];
            if (s < minN) minN = s;
            s = luma[pRow + xm3];
            if (s < minN) minN = s;
            s = luma[pRow + xp3];
            if (s < minN) minN = s;
            s = luma[ym2 + px];
            if (s < minN) minN = s;
            s = luma[yp2 + px];
            if (s < minN) minN = s;
            s = luma[ym3 + px];
            if (s < minN) minN = s;
            s = luma[yp3 + px];
            if (s < minN) minN = s;

            if (v - minN >= dropThresh) {
              thinCount += 1;
            }
          }
        }
      }
    }

    return brightCount > 0 ? thinCount / brightCount : 0;
  }

  /**
   * Resolves overlap between normalized boxes so backdrop-filter blur chips
   * never double-stack or show harsh overlapping seams.
   */
  function resolveBoxOverlaps(boxes) {
    if (!boxes || boxes.length === 0) return [];
    if (boxes.length === 1) {
      const b = boxes[0];
      const single = {
        x: clamp(b.x, 0, 1),
        y: clamp(b.y, 0, 1),
        w: clamp(b.w, 0, 1),
        h: clamp(b.h, 0, 1),
      };
      if (b.confidence !== undefined) {
        single.confidence = b.confidence;
      }
      return [single];
    }

    const sorted = boxes
      .map((b) => {
        const copy = {
          x: clamp(b.x, 0, 1),
          y: clamp(b.y, 0, 1),
          w: clamp(b.w, 0, 1),
          h: clamp(b.h, 0, 1),
        };
        if (b.confidence !== undefined) {
          copy.confidence = b.confidence;
        }
        return copy;
      })
      .sort((a, b) => a.y - b.y || a.x - b.x);

    // 1. Merge boxes that share substantial vertical overlap AND touch/overlap horizontally
    const merged = [];
    for (const box of sorted) {
      let didMerge = false;
      for (let i = 0; i < merged.length; i += 1) {
        const cur = merged[i];
        const yTop = Math.max(cur.y, box.y);
        const yBot = Math.min(cur.y + cur.h, box.y + box.h);
        const yOverlap = Math.max(0, yBot - yTop);
        const minH = Math.min(cur.h, box.h);

        const xLeft = Math.max(cur.x, box.x);
        const xRight = Math.min(cur.x + cur.w, box.x + box.w);
        const xOverlap = xRight - xLeft;

        if (minH > 0 && yOverlap / minH >= 0.45 && xOverlap >= -0.01) {
          const nextX = Math.min(cur.x, box.x);
          const nextY = Math.min(cur.y, box.y);
          const nextR = Math.max(cur.x + cur.w, box.x + box.w);
          const nextB = Math.max(cur.y + cur.h, box.y + box.h);
          cur.x = nextX;
          cur.y = nextY;
          cur.w = nextR - nextX;
          cur.h = nextB - nextY;
          if (cur.confidence !== undefined || box.confidence !== undefined) {
            cur.confidence = Math.max(
              cur.confidence !== undefined ? cur.confidence : 1,
              box.confidence !== undefined ? box.confidence : 1
            );
          }
          didMerge = true;
          break;
        }
      }
      if (!didMerge) {
        merged.push(box);
      }
    }

    // 2. For adjacent lines whose vertical paddings slightly overlap, split cleanly at midpoint
    for (let i = 0; i < merged.length; i += 1) {
      for (let j = i + 1; j < merged.length; j += 1) {
        const topBox = merged[i].y <= merged[j].y ? merged[i] : merged[j];
        const botBox = topBox === merged[i] ? merged[j] : merged[i];

        const xOverlap =
          Math.min(topBox.x + topBox.w, botBox.x + botBox.w) - Math.max(topBox.x, botBox.x);
        if (xOverlap <= 0) continue;

        const topBottom = topBox.y + topBox.h;
        if (topBottom > botBox.y) {
          const midY = (topBottom + botBox.y) / 2;
          const nextTopH = midY - topBox.y;
          const nextBotH = botBox.y + botBox.h - midY;
          if (nextTopH >= 0.04 && nextBotH >= 0.04) {
            topBox.h = nextTopH;
            botBox.y = midY;
            botBox.h = nextBotH;
          }
        }
      }
    }

    if (merged.length > MAX_OUTPUT_BOXES) {
      merged.sort((a, b) => b.w * b.h - a.w * a.h);
      merged.length = MAX_OUTPUT_BOXES;
      merged.sort((a, b) => a.y - b.y || a.x - b.x);
    }

    return merged;
  }

  /**
   * Splits a tall component into separate text lines if there is a clear horizontal valley
   * between lines (at either the 4px cell level or 1px pixel-row level, plus uneven-width fallback).
   * Compares each valley against min(upperPeak, lowerPeak) so short lines are NEVER dropped.
   */
  function splitMultiLineComponent(comp, grid, cols, hStrokePx, vStrokePx, width, height) {
    const spanRows = comp.maxR - comp.minR + 1;
    if (spanRows < 5) return [comp];

    const rowCounts = new Uint16Array(spanRows);
    for (let r = comp.minR; r <= comp.maxR; r += 1) {
      let count = 0;
      const rOff = r * cols;
      for (let c = comp.minC; c <= comp.maxC; c += 1) {
        if (grid[rOff + c]) count += 1;
      }
      rowCounts[r - comp.minR] = count;
    }

    // Identify true valley rows separating two bands (using local upper & lower peaks)
    const isValley = new Uint8Array(spanRows);
    for (let i = 1; i < spanRows - 1; i += 1) {
      let upperPeak = 0;
      for (let u = 0; u < i; u += 1) {
        if (rowCounts[u] > upperPeak) upperPeak = rowCounts[u];
      }
      let lowerPeak = 0;
      for (let d = i + 1; d < spanRows; d += 1) {
        if (rowCounts[d] > lowerPeak) lowerPeak = rowCounts[d];
      }
      const localMinPeak = Math.min(upperPeak, lowerPeak);
      if (localMinPeak < 3) continue;

      const cur = rowCounts[i];
      const deepDip = cur <= Math.max(2, Math.floor(localMinPeak * 0.35));
      const strictLocalMin =
        cur < rowCounts[i - 1] &&
        cur < rowCounts[i + 1] &&
        cur <= Math.floor(localMinPeak * 0.45);
      if (deepDip || strictLocalMin) {
        isValley[i] = 1;
      }
    }

    // Collect non-valley row segments
    const subRanges = [];
    let start = -1;
    for (let i = 0; i < spanRows; i += 1) {
      if (!isValley[i] && rowCounts[i] > 0) {
        if (start === -1) start = i;
      } else if (start !== -1) {
        subRanges.push([comp.minR + start, comp.minR + i - 1]);
        start = -1;
      }
    }
    if (start !== -1) {
      subRanges.push([comp.minR + start, comp.maxR]);
    }

    if (subRanges.length <= 1 && hStrokePx && vStrokePx && width > 0 && height > 0) {
      // Pixel-row valley fallback: catches tightly spaced 2-line subtitles whose inter-line gap
      // is 2..4px (smaller than CELL_SIZE=4, so cell-level rowCounts show no gap row).
      const pxX0 = comp.minC * CELL_SIZE;
      const pxX1 = Math.min(width, (comp.maxC + 1) * CELL_SIZE);
      const pxY0 = comp.minR * CELL_SIZE;
      const pxY1 = Math.min(height, (comp.maxR + 1) * CELL_SIZE);
      const pxH = pxY1 - pxY0;

      if (pxH >= 18) {
        const pxScores = new Uint16Array(pxH);
        const pxHCounts = new Uint16Array(pxH);
        for (let i = 0; i < pxH; i += 1) {
          const pRow = (pxY0 + i) * width;
          let sc = 0;
          let hc = 0;
          for (let px = pxX0; px < pxX1; px += 1) {
            if (hStrokePx[pRow + px]) {
              sc += 2;
              hc += 1;
            } else if (vStrokePx[pRow + px]) {
              sc += 1;
            }
          }
          pxScores[i] = sc;
          pxHCounts[i] = hc;
        }

        let bestValleyIdx = -1;
        let bestValleyDepth = 1;
        for (let i = 5; i <= pxH - 6; i += 1) {
          let uPeak = 0;
          let uHPeak = 0;
          for (let u = 0; u < i; u += 1) {
            if (pxScores[u] > uPeak) uPeak = pxScores[u];
            if (pxHCounts[u] > uHPeak) uHPeak = pxHCounts[u];
          }
          let lPeak = 0;
          let lHPeak = 0;
          for (let d = i + 1; d < pxH; d += 1) {
            if (pxScores[d] > lPeak) lPeak = pxScores[d];
            if (pxHCounts[d] > lHPeak) lHPeak = pxHCounts[d];
          }
          const minPeak = Math.min(uPeak, lPeak);
          const minHPeak = Math.min(uHPeak, lHPeak);
          // Both upper and lower bands must look like real horizontal text lines (not anime fingers)
          if (minPeak < 8 || minHPeak < 3) continue;
          const depth = pxScores[i] / minPeak;
          if (depth <= 0.22 && depth < bestValleyDepth) {
            bestValleyDepth = depth;
            bestValleyIdx = i;
          }
        }

        if (bestValleyIdx !== -1) {
          const valleyPy = pxY0 + bestValleyIdx;
          const splitR = clamp(
            Math.round((valleyPy + 0.5) / CELL_SIZE),
            comp.minR + 2,
            comp.maxR - 1
          );
          subRanges.length = 0;
          subRanges.push([comp.minR, splitR - 1]);
          subRanges.push([splitR, comp.maxR]);
        }
      }
    }

    if (subRanges.length <= 1) {
      // Fallback: if two uneven-width lines touch with zero gap row (e.g. short "-對了" right
      // above a full-width bottom line), detect a sharp horizontal-width step boundary.
      if (spanRows >= 6) {
        let bestSplit = -1;
        let bestRatio = 0;
        for (let split = 2; split <= spanRows - 2; split += 1) {
          let uSum = 0;
          for (let u = 0; u < split; u += 1) uSum += rowCounts[u];
          let lSum = 0;
          for (let d = split; d < spanRows; d += 1) lSum += rowCounts[d];
          const uAvg = uSum / split;
          const lAvg = lSum / (spanRows - split);
          const minAvg = Math.min(uAvg, lAvg);
          const maxAvg = Math.max(uAvg, lAvg);
          if (minAvg < 3) continue;
          const ratio = maxAvg / minAvg;
          // Ensure the jump happens sharply right across (split - 1) -> split
          const edgeRatio =
            Math.max(rowCounts[split - 1], rowCounts[split]) /
            Math.max(1, Math.min(rowCounts[split - 1], rowCounts[split]));
          if (ratio >= 2.2 && edgeRatio >= 1.9 && ratio > bestRatio) {
            bestRatio = ratio;
            bestSplit = split;
          }
        }
        if (bestSplit !== -1) {
          subRanges.length = 0;
          subRanges.push([comp.minR, comp.minR + bestSplit - 1]);
          subRanges.push([comp.minR + bestSplit, comp.maxR]);
        } else {
          return [comp];
        }
      } else {
        return [comp];
      }
    }

    const splitComps = [];
    for (const [r0, r1] of subRanges) {
      let minC = comp.maxC;
      let maxC = comp.minC;
      let minR = r1;
      let maxR = r0;
      let count = 0;
      for (let r = r0; r <= r1; r += 1) {
        const rOff = r * cols;
        for (let c = comp.minC; c <= comp.maxC; c += 1) {
          if (grid[rOff + c]) {
            if (c < minC) minC = c;
            if (c > maxC) maxC = c;
            if (r < minR) minR = r;
            if (r > maxR) maxR = r;
            count += 1;
          }
        }
      }
      if (count >= 4 && minC <= maxC) {
        splitComps.push({ minC, maxC, minR, maxR, count });
      }
    }

    return splitComps.length > 0 ? splitComps : [comp];
  }

  /**
   * Detects subtitle text bounding boxes inside a cropped ROI image buffer.
   *
   * Uses paired short-stroke run-length density (horizontal + vertical) to cleanly
   * distinguish dense text strokes from isolated anime line-art contours, object edges,
   * and smooth video backgrounds.
   *
   * @param {{ data: Uint8ClampedArray | Uint8Array, width: number, height: number }} imageData
   * @param {object} [options]
   * @param {number} [options.sensitivity=55] - 20 (strict) to 90 (sensitive)
   * @param {number} [options.padX=0.018] - Normalized horizontal padding per side
   * @param {number} [options.padY=0.05] - Normalized vertical padding per side
   * @param {object} [options.scratch] - Optional reusable typed-array scratchpad
   * @returns {{ boxes: Array<{x:number,y:number,w:number,h:number}>, stats: { isAllBlack: boolean, activeCellRatio: number, maxLuma: number } }}
   */
  function detectTextBoxes(imageData, options = {}) {
    if (
      !imageData ||
      !imageData.data ||
      imageData.width < CELL_SIZE * 2 ||
      imageData.height < CELL_SIZE * 2
    ) {
      return {
        boxes: [],
        stats: { isAllBlack: false, activeCellRatio: 0, maxLuma: 0 },
      };
    }

    const width = imageData.width | 0;
    const height = imageData.height | 0;
    const data = imageData.data;
    const pixelCount = width * height;

    const cols = Math.floor(width / CELL_SIZE);
    const rows = Math.floor(height / CELL_SIZE);
    const cellCount = cols * rows;

    const sensitivity = clamp(
      options.sensitivity !== undefined ? Number(options.sensitivity) : 55,
      20,
      90
    );
    const t = (sensitivity - 20) / 70; // 0 = strictest, 1 = most sensitive

    // Gradient threshold calibrated above anime foliage/clothing (~45-62) and well below subtitles (~140+)
    const gradThresh = Math.round(100 - t * 56); // 100 (sens=20) -> 72 (default 55) -> 44 (sens=90)
    // Component-level luminance span (p95 - p05) rejects bushes/flowers (~75-94) while keeping subtitles (~150+)
    const minCompSpan = Math.round(130 - t * 58); // 130 -> 101 (default) -> 72
    // Thin glyph stroke bounds on downscaled ROI (~1..7px; prevents wide 8-11px finger/collar gaps from firing)
    const maxHStrokeW = Math.max(5, Math.min(7, Math.round(width * 0.022)));
    const maxVStrokeH = Math.max(5, Math.min(7, Math.round(height * 0.14)));

    // Local neighborhood density & dual-axis polarity pairing thresholds
    const minCellHits = t >= 0.7 ? 2 : 3;
    const minPairHits = Math.round(12 - t * 6); // default ~9 paired bright & dark hits in 20x12px
    const minAxisPair = t >= 0.35 ? 2 : 3; // 3 (strict) -> 2 (default 55..90): rejects 1D stripes (0) while keeping dense CJK (會/見)
    const minDirHits = Math.round(9 - t * 5); // default ~6 requires BOTH H and V stroke activity
    const minActiveColsInWin = t >= 0.8 ? 2 : 3;
    // Component-level geometry, rhythm, & thin-stroke thresholds
    const minCompCells = Math.round(10 - t * 4); // 10 (sens=20) -> 8 (default 55) -> 6 (sens=90)
    const minPerCellDensity = 10.5 - t * 3.5; // 10.5 -> 8.75 (default) -> 7.0
    const minRhrPerCol = 0.44 - t * 0.12; // Horizontal stroke rhythm along text line (0.44 -> 0.38 -> 0.32)
    const maxSingleLineRows = Math.min(10, Math.max(7, Math.round((height * 0.72) / CELL_SIZE)));
    const minThinBrightRatio = 0.7 - t * 0.14; // 0.70 -> 0.63 -> 0.56

    const padX = options.padX !== undefined ? options.padX : 0.032;
    const padY =
      options.padY !== undefined
        ? options.padY
        : Math.min(0.048, Math.max(3 / height, 0.036));

    const buf = ensureBuffers(options.scratch, pixelCount, cellCount);
    const luma = buf.luma;
    const prevLuma = buf.prevLuma;
    const hStrokePx = buf.hStrokePx;
    const vStrokePx = buf.vStrokePx;
    const lumaHist = buf.lumaHist;
    const hBright = buf.hBright;
    const hDark = buf.hDark;
    const vBright = buf.vBright;
    const vDark = buf.vDark;
    const hRuns = buf.hRuns;
    const active = buf.active;
    const bridged = buf.bridged;
    const visited = buf.visited;
    const queue = buf.queue;

    const hasPrevFrame = buf.prevWidth === width && buf.prevHeight === height;
    const savePrevLuma = () => {
      prevLuma.set(luma.subarray(0, pixelCount));
      buf.prevWidth = width;
      buf.prevHeight = height;
    };

    // 1. Convert RGBA to luma, check for DRM all-black frame, & measure frame-to-frame delta
    let maxLuma = 0;
    let globalChangedPx = 0;
    for (let i = 0, p = 0; i < pixelCount; i += 1, p += 4) {
      const y = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
      luma[i] = y;
      if (y > maxLuma) maxLuma = y;
      if (hasPrevFrame) {
        const diff = y - prevLuma[i];
        if (diff >= 14 || diff <= -14) globalChangedPx += 1;
      }
    }
    const isSceneCut = !hasPrevFrame || globalChangedPx / pixelCount > 0.55;

    if (maxLuma <= 4) {
      savePrevLuma();
      return {
        boxes: [],
        stats: { isAllBlack: true, activeCellRatio: 0, maxLuma },
      };
    }

    hBright.fill(0, 0, cellCount);
    hDark.fill(0, 0, cellCount);
    vBright.fill(0, 0, cellCount);
    vDark.fill(0, 0, cellCount);
    hRuns.fill(0, 0, cellCount);
    hStrokePx.fill(0, 0, pixelCount);
    vStrokePx.fill(0, 0, pixelCount);

    const maxGridX = cols * CELL_SIZE;
    const maxGridY = rows * CELL_SIZE;

    // 2. Horizontal short-stroke run scan (capped per-stroke weight + distinct stroke run count)
    for (let y = 0; y < maxGridY; y += 1) {
      const rowOff = y * width;
      const cellRowOff = (y >> 2) * cols;
      let lastPos = -1;
      let lastSign = 0;

      for (let x = 1; x < maxGridX - 1; x += 1) {
        const dx = luma[rowOff + x + 1] - luma[rowOff + x - 1];
        let sign = 0;
        if (dx >= gradThresh) sign = 1;
        else if (dx <= -gradThresh) sign = -1;
        else continue;

        if (sign === lastSign) {
          // Continue tracking the end of an antialiased edge ramp
          lastPos = x;
        } else {
          if (lastSign !== 0) {
            const runLen = x - lastPos;
            if (runLen >= 1 && runLen <= maxHStrokeW) {
              const target = lastSign === 1 ? hBright : hDark;
              const midX = (lastPos + x) >> 1;
              const cStart = lastPos >> 2;
              const cEnd = x >> 2;
              const cMid = midX >> 2;
              target[cellRowOff + cStart] += 1;
              target[cellRowOff + cEnd] += 1;
              if (runLen >= 2) {
                target[cellRowOff + cMid] += 1;
              }
              hRuns[cellRowOff + cMid] += 1;
              hStrokePx[rowOff + midX] = 1;
            }
          }
          lastPos = x;
          lastSign = sign;
        }
      }
    }

    // 3. Vertical short-stroke run scan (capped per-stroke weight; catches 一/二/三/E/Z)
    for (let x = 0; x < maxGridX; x += 1) {
      const col = x >> 2;
      let lastPos = -1;
      let lastSign = 0;

      for (let y = 1; y < maxGridY - 1; y += 1) {
        const dy = luma[(y + 1) * width + x] - luma[(y - 1) * width + x];
        let sign = 0;
        if (dy >= gradThresh) sign = 1;
        else if (dy <= -gradThresh) sign = -1;
        else continue;

        if (sign === lastSign) {
          lastPos = y;
        } else {
          if (lastSign !== 0) {
            const runLen = y - lastPos;
            if (runLen >= 1 && runLen <= maxVStrokeH) {
              const target = lastSign === 1 ? vBright : vDark;
              const midY = (lastPos + y) >> 1;
              const rStart = lastPos >> 2;
              const rEnd = y >> 2;
              const rMid = midY >> 2;
              target[rStart * cols + col] += 1;
              target[rEnd * cols + col] += 1;
              if (runLen >= 2) {
                target[rMid * cols + col] += 1;
              }
              vStrokePx[midY * width + x] = 1;
            }
          }
          lastPos = y;
          lastSign = sign;
        }
      }
    }

    // 4. Local neighborhood paired-stroke validation (eliminates single anime hair/collar/contour lines)
    let activeCount = 0;
    for (let r = 0; r < rows; r += 1) {
      const r0 = r > 0 ? r - 1 : 0;
      const r1 = r + 1 < rows ? r + 1 : rows - 1;
      const rOff = r * cols;

      for (let c = 0; c < cols; c += 1) {
        const idx = rOff + c;
        const selfBright = hBright[idx] + vBright[idx];
        const selfDark = hDark[idx] + vDark[idx];
        const selfTotal = selfBright + selfDark;

        if (selfTotal < minCellHits) {
          active[idx] = 0;
          continue;
        }

        const c0 = c > 1 ? c - 2 : 0;
        const c1 = c + 2 < cols ? c + 2 : cols - 1;

        let winHBright = 0;
        let winHDark = 0;
        let winVBright = 0;
        let winVDark = 0;
        let hitCols = 0;

        for (let nc = c0; nc <= c1; nc += 1) {
          let colHasStroke = false;
          for (let nr = r0; nr <= r1; nr += 1) {
            const nIdx = nr * cols + nc;
            const hb = hBright[nIdx];
            const hd = hDark[nIdx];
            const vb = vBright[nIdx];
            const vd = vDark[nIdx];
            winHBright += hb;
            winHDark += hd;
            winVBright += vb;
            winVDark += vd;
            if (hb + hd + vb + vd >= minCellHits) {
              colHasStroke = true;
            }
          }
          if (colHasStroke) hitCols += 1;
        }

        // Real 2D text has BOTH horizontal and vertical short strokes AND paired bright+dark polarities on EACH axis
        const winH = winHBright + winHDark;
        const winV = winVBright + winVDark;
        const hPaired = Math.min(winHBright, winHDark);
        const vPaired = Math.min(winVBright, winVDark);
        const totalPaired = Math.min(winHBright + winVBright, winHDark + winVDark);

        const isTextCell =
          hitCols >= minActiveColsInWin &&
          totalPaired >= minPairHits &&
          hPaired >= minAxisPair &&
          vPaired >= minAxisPair &&
          winH >= minDirHits &&
          winV >= minDirHits;

        active[idx] = isTextCell ? 1 : 0;
        if (isTextCell) activeCount += 1;
      }
    }

    if (activeCount < 4) {
      savePrevLuma();
      return {
        boxes: [],
        stats: { isAllBlack: false, activeCellRatio: activeCount / cellCount, maxLuma },
      };
    }

    // 5. Remove isolated 1-cell speckles, grow horizontal glyph edges from strong seeds, & close 1-cell gaps
    const edgeGrowHits = Math.max(2, minCellHits - 1);
    bridged.fill(0, 0, cellCount);
    for (let r = 0; r < rows; r += 1) {
      const rOff = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const idx = rOff + c;
        if (!active[idx]) continue;
        // Require at least 1 horizontal or vertical neighbor
        const hasNeighbor =
          (c > 0 && active[idx - 1]) ||
          (c + 1 < cols && active[idx + 1]) ||
          (r > 0 && active[idx - cols]) ||
          (r + 1 < rows && active[idx + cols]);
        if (hasNeighbor) bridged[idx] = 1;
      }

      // Dual-threshold horizontal edge growing (Canny-style):
      // Grow up to 2 cells (8px) outward from validated strong seeds into immediately contiguous
      // stroke cells so outer characters/punctuation lock on frame 0 alongside the center.
      for (let c = 0; c < cols; c += 1) {
        if (!active[rOff + c] || !bridged[rOff + c]) continue;
        for (let step = 1; step <= 2; step += 1) {
          const nc = c + step;
          if (nc >= cols) break;
          const nIdx = rOff + nc;
          if (hBright[nIdx] + hDark[nIdx] + vBright[nIdx] + vDark[nIdx] >= edgeGrowHits) {
            bridged[nIdx] = 1;
          } else {
            break;
          }
        }
        for (let step = 1; step <= 2; step += 1) {
          const nc = c - step;
          if (nc < 0) break;
          const nIdx = rOff + nc;
          if (hBright[nIdx] + hDark[nIdx] + vBright[nIdx] + vDark[nIdx] >= edgeGrowHits) {
            bridged[nIdx] = 1;
          } else {
            break;
          }
        }
      }

      // Close 1-cell horizontal gaps inside a word (wider word spaces are merged cleanly in Step 7)
      for (let c = 1; c < cols - 1; c += 1) {
        if (!bridged[rOff + c] && bridged[rOff + c - 1] && bridged[rOff + c + 1]) {
          bridged[rOff + c] = 1;
        }
      }
    }

    // 6. 2D Connected Components (4-connected BFS) — keeps unrelated heights & lines separate
    visited.fill(0, 0, cellCount);
    const rawComponents = [];

    for (let r = 0; r < rows; r += 1) {
      const rOff = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const startIdx = rOff + c;
        if (!bridged[startIdx] || visited[startIdx]) continue;

        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = startIdx;
        visited[startIdx] = 1;

        let minC = c;
        let maxC = c;
        let minR = r;
        let maxR = r;
        let count = 0;

        while (qHead < qTail) {
          const cur = queue[qHead++];
          const cr = (cur / cols) | 0;
          const cc = cur - cr * cols;
          count += 1;

          if (cc < minC) minC = cc;
          if (cc > maxC) maxC = cc;
          if (cr < minR) minR = cr;
          if (cr > maxR) maxR = cr;

          if (cc > 0) {
            const n = cur - 1;
            if (bridged[n] && !visited[n]) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cc + 1 < cols) {
            const n = cur + 1;
            if (bridged[n] && !visited[n]) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cr > 0) {
            const n = cur - cols;
            if (bridged[n] && !visited[n]) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cr + 1 < rows) {
            const n = cur + cols;
            if (bridged[n] && !visited[n]) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
        }

        // Split if two lines barely touched vertically (cell-level OR 1px pixel-row valley)
        const pieces = splitMultiLineComponent(
          { minC, maxC, minR, maxR, count },
          bridged,
          cols,
          hStrokePx,
          vStrokePx,
          width,
          height
        );
        for (const piece of pieces) {
          rawComponents.push(piece);
        }
      }
    }

    // 7. Filter non-text anime/scenery shapes & merge same-line words separated by spaces
    const validComps = [];
    for (const comp of rawComponents) {
      let spanCols = comp.maxC - comp.minC + 1;
      let spanRows = comp.maxR - comp.minR + 1;
      if (spanCols < 4 || comp.count < minCompCells) continue;

      // Iteratively trim leaked top/bottom background protrusions (1..3 rows of collar/hand/chin)
      // Only applied when spanCols >= 8 so small square emblems cannot be trimmed into passing aspect.
      if (spanCols >= 8 && spanRows >= 4) {
        let peakRowCols = 0;
        let peakRowRhr = 0;
        const rowHits = new Uint16Array(spanRows);
        const rowRhrs = new Uint16Array(spanRows);
        for (let r = comp.minR; r <= comp.maxR; r += 1) {
          let cCount = 0;
          let rhrSum = 0;
          const rOff = r * cols;
          for (let c = comp.minC; c <= comp.maxC; c += 1) {
            if (bridged[rOff + c]) cCount += 1;
            rhrSum += hRuns[rOff + c];
          }
          const ri = r - comp.minR;
          rowHits[ri] = cCount;
          rowRhrs[ri] = rhrSum;
          if (cCount > peakRowCols) peakRowCols = cCount;
          if (rhrSum > peakRowRhr) peakRowRhr = rhrSum;
        }

        const widthTrimThresh = Math.max(4, Math.floor(peakRowCols * 0.35));
        const rhrComboThresh = Math.floor(peakRowRhr * 0.28);
        const rhrStrictThresh = Math.floor(peakRowRhr * 0.16);
        let lo = 0;
        let hi = spanRows - 1;

        while (hi - lo + 1 >= 3) {
          const weakTop =
            (rowHits[lo] <= widthTrimThresh && rowRhrs[lo] <= rhrComboThresh) ||
            rowRhrs[lo] <= rhrStrictThresh;
          if (weakTop) lo += 1;
          else break;
        }
        while (hi - lo + 1 >= 3) {
          const weakBot =
            (rowHits[hi] <= widthTrimThresh && rowRhrs[hi] <= rhrComboThresh) ||
            rowRhrs[hi] <= rhrStrictThresh;
          if (weakBot) hi -= 1;
          else break;
        }

        if (lo > 0 || hi < spanRows - 1) {
          comp.minR += lo;
          comp.maxR -= spanRows - 1 - hi;
          spanRows = comp.maxR - comp.minR + 1;

          // Recompute tight horizontal bounds & count after stripping background protrusions
          let nextMinC = comp.maxC;
          let nextMaxC = comp.minC;
          let nextCount = 0;
          for (let r = comp.minR; r <= comp.maxR; r += 1) {
            const rOff = r * cols;
            for (let c = comp.minC; c <= comp.maxC; c += 1) {
              if (bridged[rOff + c]) {
                if (c < nextMinC) nextMinC = c;
                if (c > nextMaxC) nextMaxC = c;
                nextCount += 1;
              }
            }
          }
          if (nextCount < minCompCells || nextMinC > nextMaxC) continue;
          comp.minC = nextMinC;
          comp.maxC = nextMaxC;
          comp.count = nextCount;
          spanCols = nextMaxC - nextMinC + 1;
        }
      }

      // Gate A (fast bounds): reject extreme vertical pillars & small off-center square emblems early.
      // Strict single-line aspect/height check runs after Gate D so 2-char centered subtitles (e.g. "好的")
      // temporarily touching an anime hand outline above/below are not dropped before stroke purity is checked.
      const aspect = spanCols / spanRows;
      const compCenterX = ((comp.minC + comp.maxC + 1) * 0.5) / cols;
      const compOffCenter = Math.abs(compCenterX - 0.5);
      const minGateAAspect = compOffCenter <= 0.16 ? 0.72 : 0.82;
      if (spanRows > maxSingleLineRows + 3 || aspect < minGateAAspect) continue;
      if (spanCols <= 6 && compOffCenter > 0.08 && aspect < 1.35) continue;

      // Reject sparse diagonal shapes (text lines have solid horizontal fill)
      const fillRatio = comp.count / (spanCols * spanRows);
      if (spanRows >= 4 && spanCols >= 4 && fillRatio < 0.28) continue;

      // Verify average stroke density & horizontal glyph transition rhythm across the component
      let compStrokeSum = 0;
      let compActiveCells = 0;
      let top1Rhr = 0;
      let top2Rhr = 0;

      for (let r = comp.minR; r <= comp.maxR; r += 1) {
        const rOff = r * cols;
        let rowRhr = 0;
        for (let c = comp.minC; c <= comp.maxC; c += 1) {
          const idx = rOff + c;
          rowRhr += hRuns[idx];
          if (active[idx]) {
            compActiveCells += 1;
            compStrokeSum += hBright[idx] + hDark[idx] + vBright[idx] + vDark[idx];
          }
        }
        if (rowRhr >= top1Rhr) {
          top2Rhr = top1Rhr;
          top1Rhr = rowRhr;
        } else if (rowRhr > top2Rhr) {
          top2Rhr = rowRhr;
        }
      }

      if (compActiveCells < minCompCells) continue;
      const perCellDensity = compStrokeSum / compActiveCells;
      if (perCellDensity < minPerCellDensity) continue;

      // Gate B: Horizontal glyph rhythm (repeated bright/dark stroke crossings along a text line)
      const corePxRows = spanRows >= 2 ? 2 * CELL_SIZE : CELL_SIZE;
      const coreRhrSum = spanRows >= 2 ? top1Rhr + top2Rhr : top1Rhr;
      const rhrPerCol = coreRhrSum / corePxRows / spanCols;
      if (rhrPerCol < minRhrPerCol) continue;

      // Gate C: Component luminance range & contrast anchor (with delta-aware fade-in early attack)
      const lumaStats = computeComponentLumaStats(luma, width, height, comp, lumaHist);
      if (lumaStats.span < minCompSpan) {
        const earlySpanMin = Math.round(minCompSpan * 0.82);
        if (isSceneCut || lumaStats.span < earlySpanMin) continue;

        // Allow slightly softer contrast ONLY when the region just changed locally (e.g. subtitle fade-in/transition)
        const cx0 = comp.minC * CELL_SIZE;
        const cx1 = Math.min(width, (comp.maxC + 1) * CELL_SIZE);
        const cy0 = comp.minR * CELL_SIZE;
        const cy1 = Math.min(height, (comp.maxR + 1) * CELL_SIZE);
        const compPxTotal = (cx1 - cx0) * (cy1 - cy0);
        let localChanged = 0;
        for (let py = cy0; py < cy1; py += 1) {
          const pRow = py * width;
          for (let px = cx0; px < cx1; px += 1) {
            const d = luma[pRow + px] - prevLuma[pRow + px];
            if (d >= 12 || d <= -12) localChanged += 1;
          }
        }
        if (compPxTotal <= 0 || localChanged / compPxTotal < 0.22) continue;
      }
      // Gate C2: Anime cel-shaded colored line-art (e.g. maroon/brown ink Y=65..85 on cream cloth Y=205..215)
      // lacks BOTH a true dark outline/text anchor (p05 <= ~62) AND a crisp bright glyph core (p98 >= ~223).
      const maxSoftDark = Math.round(56 + t * 12); // 56 (sens=20) -> 62 (default 55) -> 68 (sens=90)
      const minCrispBright = Math.round(230 - t * 14); // 230 (sens=20) -> 223 (default 55) -> 216 (sens=90)
      if (lumaStats.p05 > maxSoftDark && lumaStats.p98 < minCrispBright) continue;

      // Gate D: Thin bright-stroke ratio (distinguishes 1-5px text strokes from wide straps/collars/skin)
      const brightRef = Math.max(165, lumaStats.p98 - 32);
      const dropRef = Math.max(46, Math.round(74 - t * 26));
      const thinRatio = computeThinBrightRatio(
        luma,
        width,
        height,
        comp,
        active,
        cols,
        brightRef,
        dropRef
      );
      if (thinRatio < minThinBrightRatio) continue;

      // Gate A2: Strict single-line aspect/height gate with high-purity exemption for centered 2-char lines
      // (e.g., "好的" temporarily touching an anime hand outline above it on initial frames)
      if (spanRows > maxSingleLineRows || aspect < 1.25) {
        const isHighPurityCenteredShort =
          compOffCenter <= 0.16 &&
          aspect >= 0.72 &&
          perCellDensity >= minPerCellDensity + 2.5 &&
          rhrPerCol >= minRhrPerCol + 0.35 &&
          thinRatio >= 0.84 &&
          lumaStats.p98 >= 220 &&
          lumaStats.span >= 140;
        if (!isHighPurityCenteredShort) continue;
      }

      // Gate E: Stricter bar for small off-center candidates (e.g. uniform badges/icons near edges)
      const centerX = ((comp.minC + comp.maxC + 1) * 0.5) / cols;
      const offCenter = Math.abs(centerX - 0.5);
      if ((spanCols <= 8 && offCenter > 0.14) || (spanCols <= 6 && offCenter > 0.08)) {
        if (perCellDensity < minPerCellDensity + 2.0 || rhrPerCol < minRhrPerCol + 0.12) {
          continue;
        }
      }

      // Confidence score: centered lines (even short 2-3 char ones) get 1.0 (instant 0ms mask);
      // only genuinely off-center small borderline boxes wait for 2-frame confirmation.
      let confidence = 1;
      if (
        spanCols <= 7 &&
        offCenter > 0.12 &&
        (perCellDensity < minPerCellDensity + 2.0 ||
          rhrPerCol < minRhrPerCol + 0.14 ||
          thinRatio < minThinBrightRatio + 0.12)
      ) {
        confidence = 0.55;
      }

      comp.confidence = confidence;
      comp.p05 = lumaStats.p05;
      comp.p98 = lumaStats.p98;
      validComps.push(comp);
    }

    // Merge horizontally close components on the same line (word-space & full-width comma bridging)
    const wordGapCols = Math.max(3, Math.round(cols * 0.055)); // ~4-5 cells (~16-20px on 320px)
    validComps.sort((a, b) => a.minR - b.minR || a.minC - b.minC);

    const lineMerged = [];
    for (const comp of validComps) {
      let mergedIntoExisting = false;
      for (let i = 0; i < lineMerged.length; i += 1) {
        const cur = lineMerged[i];
        const yOverlap = Math.min(cur.maxR, comp.maxR) - Math.max(cur.minR, comp.minR) + 1;
        const minH = Math.min(cur.maxR - cur.minR + 1, comp.maxR - comp.minR + 1);
        const xGap = Math.max(comp.minC - cur.maxC - 1, cur.minC - comp.maxC - 1);

        if (minH > 0 && yOverlap / minH >= 0.5 && xGap <= wordGapCols) {
          cur.minC = Math.min(cur.minC, comp.minC);
          cur.maxC = Math.max(cur.maxC, comp.maxC);
          cur.minR = Math.min(cur.minR, comp.minR);
          cur.maxR = Math.max(cur.maxR, comp.maxR);
          cur.count += comp.count;
          cur.confidence = Math.max(cur.confidence || 1, comp.confidence || 1);
          cur.p05 = Math.min(cur.p05, comp.p05);
          cur.p98 = Math.max(cur.p98, comp.p98);
          mergedIntoExisting = true;
          break;
        }
      }
      if (!mergedIntoExisting) {
        lineMerged.push({ ...comp });
      }
    }

    // 7c. Surgical Post-Validation Line-End Extension:
    // Strictly within each validated line's vertical band [minR..maxR], walk up to 4 cells (16px)
    // outward on both ends (allowing at most 2 empty gap cells) to lock outer punctuation (「」！？。…)
    // and thin edge characters (一, 了, I, a) on Frame 0 without leaking into adjacent anime art.
    const maxEndGap = 2;
    const maxEndWalk = 4;
    for (const comp of lineMerged) {
      const minColContrast = Math.max(80, Math.round((comp.p98 - comp.p05) * 0.52));
      const minColBright = comp.p98 - 55;
      const cy0 = comp.minR * CELL_SIZE;
      const cy1 = Math.min(height, (comp.maxR + 1) * CELL_SIZE);

      const colMatchesLineEnd = (colIdx) => {
        let totStrokes = 0;
        for (let r = comp.minR; r <= comp.maxR; r += 1) {
          const ii = r * cols + colIdx;
          totStrokes += hBright[ii] + hDark[ii] + vBright[ii] + vDark[ii];
        }
        if (totStrokes < 2) return false;

        const cx0 = colIdx * CELL_SIZE;
        const cx1 = Math.min(width, cx0 + CELL_SIZE);
        let colMax = 0;
        let colMin = 255;
        for (let py = cy0; py < cy1; py += 1) {
          const pRow = py * width;
          for (let px = cx0; px < cx1; px += 1) {
            const v = luma[pRow + px];
            if (v > colMax) colMax = v;
            if (v < colMin) colMin = v;
          }
        }
        return colMax - colMin >= minColContrast && colMax >= minColBright;
      };

      for (let dir = -1; dir <= 1; dir += 2) {
        let gap = 0;
        let walked = 0;
        let lastGood = dir === -1 ? comp.minC : comp.maxC;
        let c = lastGood + dir;
        while (c >= 0 && c < cols && walked < maxEndWalk) {
          walked += 1;
          if (colMatchesLineEnd(c)) {
            lastGood = c;
            gap = 0;
          } else {
            gap += 1;
            if (gap > maxEndGap) break;
          }
          c += dir;
        }
        if (dir === -1) comp.minC = lastGood;
        else comp.maxC = lastGood;
      }
    }

    // 8. Multi-Band Pixel-Exact Vertical Bounds Refinement & normalized 0..1 ROI coordinates
    // Extracts EVERY strong text pixel-band inside each component (never dropping a tightly-spaced
    // 2nd subtitle line!) while still cleanly cutting off low-density anime fingers/collars above/below.
    const rawBoxes = [];
    for (const comp of lineMerged) {
      const pxX0 = comp.minC * CELL_SIZE;
      const pxX1 = Math.min(width, (comp.maxC + 1) * CELL_SIZE);
      const pxY0 = comp.minR * CELL_SIZE;
      const pxY1 = Math.min(height, (comp.maxR + 1) * CELL_SIZE);
      const pxH = pxY1 - pxY0;

      const bands = [];

      if (pxH > 4) {
        const rowScores = new Uint16Array(pxH);
        const rowHpx = new Uint16Array(pxH);
        let peakScore = 0;
        for (let i = 0; i < pxH; i += 1) {
          const pRow = (pxY0 + i) * width;
          let sc = 0;
          let hc = 0;
          for (let px = pxX0; px < pxX1; px += 1) {
            if (hStrokePx[pRow + px]) {
              sc += 2;
              hc += 1;
            } else if (vStrokePx[pRow + px]) {
              sc += 1;
            }
          }
          rowScores[i] = sc;
          rowHpx[i] = hc;
          if (sc > peakScore) peakScore = sc;
        }

        if (peakScore >= 4) {
          const rowThresh = Math.max(3, Math.floor(peakScore * 0.3));
          const rawBands = [];
          let bStart = -1;
          let bEnd = -1;
          let dipRun = 0;

          for (let i = 0; i < pxH; i += 1) {
            if (rowScores[i] >= rowThresh) {
              if (bStart === -1) bStart = i;
              bEnd = i;
              dipRun = 0;
            } else if (bStart !== -1) {
              dipRun += 1;
              if (dipRun >= 2) {
                rawBands.push({ start: bStart, end: bEnd });
                bStart = -1;
                bEnd = -1;
                dipRun = 0;
              }
            }
          }
          if (bStart !== -1) {
            rawBands.push({ start: bStart, end: bEnd });
          }

          let maxBandScore = 0;
          let maxBandHpx = 0;
          for (const b of rawBands) {
            let bPeak = 0;
            let bHpx = 0;
            for (let i = b.start; i <= b.end; i += 1) {
              if (rowScores[i] > bPeak) bPeak = rowScores[i];
              bHpx += rowHpx[i];
            }
            b.peak = bPeak;
            b.hpx = bHpx;
            if (bPeak > maxBandScore) maxBandScore = bPeak;
            if (bHpx > maxBandHpx) maxBandHpx = bHpx;
          }

          const minBandScore = Math.max(4, Math.floor(maxBandScore * 0.42));
          const minBandHpx = Math.max(4, Math.floor(maxBandHpx * 0.35));
          const bandMinBright = Math.max(185, (comp.p98 || 235) - 38);
          for (const b of rawBands) {
            const bHeight = b.end - b.start + 1;
            if (bHeight >= 5 && b.peak >= minBandScore && b.hpx >= minBandHpx) {
              // Verify band contains bright glyph pixels near component p98 (rejects dimmer anime hand/skin bands)
              let bandBrightPx = 0;
              for (let i = b.start; i <= b.end; i += 1) {
                const pRow = (pxY0 + i) * width;
                for (let px = pxX0; px < pxX1; px += 1) {
                  if (luma[pRow + px] >= bandMinBright) bandBrightPx += 1;
                }
              }
              if (bandBrightPx >= 4) {
                bands.push([pxY0 + b.start, pxY0 + b.end + 1]);
              }
            }
          }

          // Fallback to strongest band if all bands were shorter than 5px (tiny font)
          if (bands.length === 0 && rawBands.length > 0) {
            let best = rawBands[0];
            for (let i = 1; i < rawBands.length; i += 1) {
              if (rawBands[i].peak > best.peak) best = rawBands[i];
            }
            bands.push([pxY0 + best.start, pxY0 + best.end + 1]);
          }
        }
      }

      if (bands.length === 0) {
        bands.push([pxY0, pxY1]);
      }

      for (let bIdx = 0; bIdx < bands.length; bIdx += 1) {
        let tightY0 = bands[bIdx][0];
        let tightY1 = bands[bIdx][1];
        let bandX0 = pxX0;
        let bandX1 = pxX1;
        // If multiple lines were extracted from one component, tighten each line's own horizontal span
        if (bands.length > 1) {
          let minPx = pxX1;
          let maxPx = pxX0;
          for (let py = tightY0; py < tightY1; py += 1) {
            const pRow = py * width;
            for (let px = pxX0; px < pxX1; px += 1) {
              if (hStrokePx[pRow + px] || vStrokePx[pRow + px]) {
                if (px < minPx) minPx = px;
                if (px > maxPx) maxPx = px;
              }
            }
          }
          if (minPx < maxPx) {
            bandX0 = minPx;
            bandX1 = maxPx + 1;
          }
        }

        // Top/Bottom Horizontal Cap Recovery (up to ~10% ROI height, climbing past comp.minR if needed):
        // Recovers pure horizontal top/bottom glyph bars (e.g. 可, 是, 不, 正, E, Z) whose top bar has
        // bright outlined vertical transitions (vStrokePx) but low hStrokePx (excluded by Step 4).
        const maxCapWalk = Math.max(4, Math.min(8, Math.round(height * 0.1)));
        const capMinBright = Math.max(210, (comp.p98 || 245) - 20);
        const capTopLimit = Math.max(bIdx > 0 ? bands[bIdx - 1][1] : 0, tightY0 - maxCapWalk);
        const capBotLimit = Math.min(
          bIdx + 1 < bands.length ? bands[bIdx + 1][0] : height,
          tightY1 + maxCapWalk
        );

        const rowHasGlyphCap = (py) => {
          const pRow = py * width;
          const upRow = py > 0 ? pRow - width : pRow;
          const dnRow = py + 1 < height ? pRow + width : pRow;
          let brightV = 0;
          for (let px = bandX0; px < bandX1; px += 1) {
            if (vStrokePx[pRow + px]) {
              if (
                luma[pRow + px] >= capMinBright ||
                luma[upRow + px] >= capMinBright ||
                luma[dnRow + px] >= capMinBright
              ) {
                brightV += 1;
              }
            }
          }
          const minCapBrightV = Math.max(4, Math.round((bandX1 - bandX0) * 0.08));
          return brightV >= minCapBrightV;
        };

        let gap = 0;
        let bestTop = tightY0;
        for (let py = tightY0 - 1; py >= capTopLimit; py -= 1) {
          if (rowHasGlyphCap(py)) {
            bestTop = py;
            gap = 0;
          } else {
            gap += 1;
            if (gap > 2) break;
          }
        }
        tightY0 = bestTop;

        gap = 0;
        let bestBot = tightY1;
        for (let py = tightY1; py < capBotLimit; py += 1) {
          if (rowHasGlyphCap(py)) {
            bestBot = py + 1;
            gap = 0;
          } else {
            gap += 1;
            if (gap > 2) break;
          }
        }
        tightY1 = bestBot;

        const left = clamp(bandX0 / width - padX, 0, 1);
        const right = clamp(bandX1 / width + padX, 0, 1);
        const top = clamp(tightY0 / height - padY, 0, 1);
        const bottom = clamp(tightY1 / height + padY, 0, 1);

        const boxW = right - left;
        const boxH = bottom - top;
        if (boxW < 0.04 || boxH < 0.08) continue;

        rawBoxes.push({
          x: left,
          y: top,
          w: boxW,
          h: boxH,
          confidence: comp.confidence !== undefined ? comp.confidence : 1,
        });
      }
    }

    savePrevLuma();
    const boxes = resolveBoxOverlaps(rawBoxes);
    return {
      boxes,
      stats: {
        isAllBlack: false,
        activeCellRatio: activeCount / cellCount,
        maxLuma,
      },
    };
  }

  /**
   * Computes similarity score between two normalized boxes for temporal matching.
   */
  function boxMatchScore(a, b) {
    const xLeft = Math.max(a.x, b.x);
    const xRight = Math.min(a.x + a.w, b.x + b.w);
    const yTop = Math.max(a.y, b.y);
    const yBot = Math.min(a.y + a.h, b.y + b.h);

    const interW = Math.max(0, xRight - xLeft);
    const interH = Math.max(0, yBot - yTop);
    const interArea = interW * interH;
    if (interArea <= 0) return 0;

    const unionArea = a.w * a.h + b.w * b.h - interArea;
    const iou = unionArea > 0 ? interArea / unionArea : 0;

    const minH = Math.min(a.h, b.h);
    const verticalOverlap = minH > 0 ? interH / minH : 0;
    return iou + (verticalOverlap >= 0.5 ? 0.25 * verticalOverlap : 0);
  }

  /**
   * Temporal smoother & confidence-gated anti-flicker tracker for detected subtitle boxes.
   * - Instant attack for clear subtitles (confidence >= 0.8): appears on frame 0 with zero delay.
   * - 2-frame confirmation for borderline small/off-center candidates (confidence < 0.8): suppresses transient motion glitches.
   * - Smooth hold & asymmetric edge smoothing: expands fast, shrinks smoothly with deadzone.
   */
  class SubtitleTemporalTracker {
    constructor(options = {}) {
      this.holdMs = options.holdMs !== undefined ? options.holdMs : 320;
      this.singleFrameHoldMs =
        options.singleFrameHoldMs !== undefined
          ? options.singleFrameHoldMs
          : Math.min(this.holdMs, 190);
      this.tentativeWindowMs =
        options.tentativeWindowMs !== undefined ? options.tentativeWindowMs : 150;
      this.confirmThreshold =
        options.confirmThreshold !== undefined ? options.confirmThreshold : 0.8;
      this.deadzoneX = options.deadzoneX !== undefined ? options.deadzoneX : 0.018;
      this.deadzoneY = options.deadzoneY !== undefined ? options.deadzoneY : 0.014;
      this.shrinkAlpha = options.shrinkAlpha !== undefined ? options.shrinkAlpha : 0.35;
      this.shrinkAlphaY = options.shrinkAlphaY !== undefined ? options.shrinkAlphaY : 0.55;
      this.tracks = [];
      this.nextId = 1;
    }

    reset() {
      this.tracks = [];
    }

    update(detectedBoxes, nowMs = Date.now()) {
      const dets = Array.isArray(detectedBoxes) ? detectedBoxes : [];

      // Prune expired tracks before matching so stale tentative glitches cannot resurrect
      this.tracks = this.tracks.filter((tr) => {
        const age = nowMs - tr.lastSeenAt;
        if (!tr.confirmed) {
          return age <= this.tentativeWindowMs;
        }
        const maxHold = tr.hits >= 2 ? this.holdMs : this.singleFrameHoldMs;
        return age <= maxHold;
      });

      const matchedTrackIdx = new Set();
      const matchedDetIdx = new Set();

      const pairs = [];
      for (let ti = 0; ti < this.tracks.length; ti += 1) {
        for (let di = 0; di < dets.length; di += 1) {
          const score = boxMatchScore(this.tracks[ti], dets[di]);
          if (score >= 0.18) {
            pairs.push({ ti, di, score });
          }
        }
      }
      pairs.sort((a, b) => b.score - a.score);

      for (const pair of pairs) {
        if (matchedTrackIdx.has(pair.ti) || matchedDetIdx.has(pair.di)) continue;
        matchedTrackIdx.add(pair.ti);
        matchedDetIdx.add(pair.di);

        const tr = this.tracks[pair.ti];
        const det = dets[pair.di];
        const detConf = det.confidence !== undefined ? det.confidence : 1;

        const trRight = tr.x + tr.w;
        const trBottom = tr.y + tr.h;
        const detRight = det.x + det.w;
        const detBottom = det.y + det.h;

        const nextLeft =
          det.x < tr.x
            ? det.x
            : det.x - tr.x > this.deadzoneX
              ? tr.x + (det.x - tr.x) * this.shrinkAlpha
              : tr.x;

        const nextRight =
          detRight > trRight
            ? detRight
            : trRight - detRight > this.deadzoneX
              ? trRight + (detRight - trRight) * this.shrinkAlpha
              : trRight;

        const nextTop =
          det.y < tr.y
            ? det.y
            : det.y - tr.y > this.deadzoneY
              ? tr.y + (det.y - tr.y) * this.shrinkAlphaY
              : tr.y;

        const nextBottom =
          detBottom > trBottom
            ? detBottom
            : trBottom - detBottom > this.deadzoneY
              ? trBottom + (detBottom - trBottom) * this.shrinkAlphaY
              : trBottom;

        tr.x = clamp(nextLeft, 0, 1);
        tr.y = clamp(nextTop, 0, 1);
        tr.w = clamp(nextRight - tr.x, 0.04, 1 - tr.x);
        tr.h = clamp(nextBottom - tr.y, 0.08, 1 - tr.y);
        tr.hits += 1;
        if (detConf >= this.confirmThreshold || tr.hits >= 2) {
          tr.confirmed = true;
        }
        tr.lastSeenAt = nowMs;
      }

      for (let di = 0; di < dets.length; di += 1) {
        if (matchedDetIdx.has(di)) continue;
        const det = dets[di];
        const detConf = det.confidence !== undefined ? det.confidence : 1;
        this.tracks.push({
          id: this.nextId++,
          x: clamp(det.x, 0, 1),
          y: clamp(det.y, 0, 1),
          w: clamp(det.w, 0.04, 1),
          h: clamp(det.h, 0.08, 1),
          hits: 1,
          confirmed: detConf >= this.confirmThreshold,
          lastSeenAt: nowMs,
        });
      }

      this.tracks = this.tracks.filter((tr) => {
        const age = nowMs - tr.lastSeenAt;
        if (!tr.confirmed) {
          return age <= this.tentativeWindowMs;
        }
        const maxHold = tr.hits >= 2 ? this.holdMs : this.singleFrameHoldMs;
        return age <= maxHold;
      });

      const visible = [];
      for (let i = 0; i < this.tracks.length; i += 1) {
        const tr = this.tracks[i];
        if (tr.confirmed) {
          visible.push({ x: tr.x, y: tr.y, w: tr.w, h: tr.h });
        }
      }

      return resolveBoxOverlaps(visible);
    }
  }

  const api = {
    CELL_SIZE,
    MAX_OUTPUT_BOXES,
    detectTextBoxes,
    resolveBoxOverlaps,
    SubtitleTemporalTracker,
  };

  root.SubtitleMaskerTextDetectorCore = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
