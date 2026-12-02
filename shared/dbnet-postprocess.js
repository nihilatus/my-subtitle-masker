(function initDbnetPostProcess(root) {
  'use strict';

  const MAX_OUTPUT_BOXES = 8;

  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.min(Math.max(value, min), max);
  }

  function ensureScratch(scratch, totalCells) {
    const buf = scratch || {};
    if (!buf.visited || buf.visited.length < totalCells) {
      buf.visited = new Uint8Array(totalCells);
      buf.queue = new Int32Array(totalCells);
    }
    return buf;
  }

  /**
   * Computes DBNet input dimensions preserving ROI aspect ratio, padded up to multiples of 32.
   */
  function computePaddedDimensions(srcW, srcH, options = {}) {
    const maxW = options.maxWidth || 480;
    const minW = options.minWidth || 160;
    const maxH = options.maxHeight || 160;
    const minH = options.minHeight || 64;

    const safeW = Math.max(1, Number(srcW) || 320);
    const safeH = Math.max(1, Number(srcH) || 64);

    let scale = Math.min(1, maxW / safeW);
    let scaledW = Math.round(safeW * scale);
    let scaledH = Math.round(safeH * scale);

    if (scaledW < minW) {
      scale = minW / safeW;
      scaledW = minW;
      scaledH = Math.round(safeH * scale);
    }
    if (scaledH < minH) {
      const upScale = Math.min(maxW / safeW, minH / safeH);
      scaledW = Math.max(16, Math.round(safeW * upScale));
      scaledH = Math.max(16, Math.round(safeH * upScale));
    }
    if (scaledH > maxH) {
      const downScale = maxH / scaledH;
      scaledW = Math.max(16, Math.round(scaledW * downScale));
      scaledH = maxH;
    }

    const paddedW = Math.max(32, Math.ceil(scaledW / 32) * 32);
    const paddedH = Math.max(32, Math.ceil(scaledH / 32) * 32);

    return { scaledW, scaledH, paddedW, paddedH };
  }

  function mapSensitivityToThresholds(sensitivity) {
    const sens = clamp(sensitivity !== undefined ? Number(sensitivity) : 55, 20, 90);
    const t = (sens - 20) / 70; // 0 = strict, 1 = sensitive
    return {
      binThresh: 0.42 - t * 0.24, // 0.42 -> 0.30 (default) -> 0.18
      boxThresh: 0.62 - t * 0.24, // 0.62 -> 0.50 (default) -> 0.38
    };
  }

  function resolveOverlapsLocal(boxes) {
    const core = root.SubtitleMaskerTextDetectorCore;
    if (core && typeof core.resolveBoxOverlaps === 'function') {
      return core.resolveBoxOverlaps(boxes);
    }
    if (!boxes || boxes.length <= 1) return boxes || [];
    const sorted = boxes
      .map((b) => ({
        x: clamp(b.x, 0, 1),
        y: clamp(b.y, 0, 1),
        w: clamp(b.w, 0, 1),
        h: clamp(b.h, 0, 1),
        confidence: b.confidence !== undefined ? b.confidence : 1,
      }))
      .sort((a, b) => a.y - b.y || a.x - b.x);

    const merged = [];
    for (const box of sorted) {
      let didMerge = false;
      for (let i = 0; i < merged.length; i += 1) {
        const cur = merged[i];
        const yOverlap = Math.max(
          0,
          Math.min(cur.y + cur.h, box.y + box.h) - Math.max(cur.y, box.y)
        );
        const minH = Math.min(cur.h, box.h);
        const xOverlap =
          Math.min(cur.x + cur.w, box.x + box.w) - Math.max(cur.x, box.x);
        if (minH > 0 && yOverlap / minH >= 0.45 && xOverlap >= -0.01) {
          const nx = Math.min(cur.x, box.x);
          const ny = Math.min(cur.y, box.y);
          const nr = Math.max(cur.x + cur.w, box.x + box.w);
          const nb = Math.max(cur.y + cur.h, box.y + box.h);
          cur.x = nx;
          cur.y = ny;
          cur.w = nr - nx;
          cur.h = nb - ny;
          cur.confidence = Math.max(cur.confidence, box.confidence);
          didMerge = true;
          break;
        }
      }
      if (!didMerge) merged.push(box);
    }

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
   * Decodes a PP-OCRv4 / DBNet [1, 1, paddedH, paddedW] probability map into normalized boxes
   * relative to the unpadded ROI (scaledW x scaledH).
   *
   * @param {Float32Array | number[]} probMap
   * @param {number} paddedW
   * @param {number} paddedH
   * @param {number} scaledW
   * @param {number} scaledH
   * @param {object} [options]
   * @returns {Array<{ x: number, y: number, w: number, h: number, confidence: number }>}
   */
  function extractBoxes(probMap, paddedW, paddedH, scaledW, scaledH, options = {}) {
    if (!probMap || paddedW <= 0 || paddedH <= 0 || scaledW <= 0 || scaledH <= 0) {
      return [];
    }

    const validW = Math.min(paddedW, Math.round(scaledW));
    const validH = Math.min(paddedH, Math.round(scaledH));
    const thresholds = mapSensitivityToThresholds(options.sensitivity);
    const binThresh =
      options.binThresh !== undefined ? Number(options.binThresh) : thresholds.binThresh;
    const boxThresh =
      options.boxThresh !== undefined ? Number(options.boxThresh) : thresholds.boxThresh;
    const unclipRatio =
      options.unclipRatio !== undefined ? Number(options.unclipRatio) : 1.55;
    const minArea = options.minArea !== undefined ? Number(options.minArea) : 8;
    const minWidthPx = options.minWidthPx !== undefined ? Number(options.minWidthPx) : 4;
    const minHeightPx = options.minHeightPx !== undefined ? Number(options.minHeightPx) : 3;

    const totalCells = validW * validH;
    const buf = ensureScratch(options.scratch, totalCells);
    const visited = buf.visited;
    const queue = buf.queue;
    visited.fill(0, 0, totalCells);

    const rawBoxes = [];

    for (let y = 0; y < validH; y += 1) {
      const mapRow = y * paddedW;
      const visRow = y * validW;
      for (let x = 0; x < validW; x += 1) {
        const vIdx = visRow + x;
        if (visited[vIdx]) continue;
        if (probMap[mapRow + x] < binThresh) continue;

        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = vIdx;
        visited[vIdx] = 1;

        let minX = x;
        let maxX = x;
        let minY = y;
        let maxY = y;
        let count = 0;
        let fgScoreSum = 0;

        while (qHead < qTail) {
          const cur = queue[qHead++];
          const cy = (cur / validW) | 0;
          const cx = cur - cy * validW;
          const pVal = probMap[cy * paddedW + cx];
          count += 1;
          fgScoreSum += pVal;

          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          if (cx > 0) {
            const n = cur - 1;
            if (!visited[n] && probMap[cy * paddedW + (cx - 1)] >= binThresh) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cx + 1 < validW) {
            const n = cur + 1;
            if (!visited[n] && probMap[cy * paddedW + (cx + 1)] >= binThresh) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cy > 0) {
            const n = cur - validW;
            if (!visited[n] && probMap[(cy - 1) * paddedW + cx] >= binThresh) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
          if (cy + 1 < validH) {
            const n = cur + validW;
            if (!visited[n] && probMap[(cy + 1) * paddedW + cx] >= binThresh) {
              visited[n] = 1;
              queue[qTail++] = n;
            }
          }
        }

        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (count < minArea || bw < minWidthPx || bh < minHeightPx) continue;

        // Compute mean probability inside the foreground component AND inside its bounding rectangle
        const fgMean = fgScoreSum / count;
        if (fgMean < boxThresh) continue;

        let rectScoreSum = 0;
        for (let ry = minY; ry <= maxY; ry += 1) {
          const rOff = ry * paddedW;
          for (let rx = minX; rx <= maxX; rx += 1) {
            rectScoreSum += probMap[rOff + rx];
          }
        }
        const rectArea = bw * bh;
        const rectMean = rectScoreSum / rectArea;
        if (rectMean < boxThresh * 0.62) continue;

        // DBNet unclip expansion: compensate for training shrink_ratio (~0.4)
        const perimeter = 2 * (bw + bh);
        const expandDist = (rectArea * unclipRatio) / Math.max(1, perimeter);
        const expandX = expandDist * 1.15 + Math.max(2, validW * 0.008);
        const expandY = expandDist * 0.78 + Math.max(1.5, validH * 0.02);

        const x0 = clamp(minX - expandX, 0, validW);
        const y0 = clamp(minY - expandY, 0, validH);
        const x1 = clamp(maxX + 1 + expandX, 0, validW);
        const y1 = clamp(maxY + 1 + expandY, 0, validH);

        const nw = (x1 - x0) / validW;
        const nh = (y1 - y0) / validH;
        if (nw <= 0.01 || nh <= 0.02) continue;

        // Any component clearly above DBNet boxThresh gets instant frame-0 attack (confidence = 1);
        // only borderline low-probability boxes wait for 2-frame temporal confirmation.
        const trackerConfidence = fgMean >= boxThresh + 0.06 ? 1 : 0.72;

        rawBoxes.push({
          x: x0 / validW,
          y: y0 / validH,
          w: nw,
          h: nh,
          confidence: trackerConfidence,
          score: clamp(fgMean, 0, 1),
        });
      }
    }

    if (rawBoxes.length === 0) return [];

    // Merge words belonging to the same horizontal subtitle line (e.g. spaces / commas)
    rawBoxes.sort((a, b) => a.y - b.y || a.x - b.x);
    const sameLineGap = options.sameLineGap !== undefined ? Number(options.sameLineGap) : 0.042;
    const mergedLineBoxes = [];

    for (const box of rawBoxes) {
      let merged = false;
      for (let i = 0; i < mergedLineBoxes.length; i += 1) {
        const cur = mergedLineBoxes[i];
        const yOverlap = Math.max(
          0,
          Math.min(cur.y + cur.h, box.y + box.h) - Math.max(cur.y, box.y)
        );
        const minH = Math.min(cur.h, box.h);
        const xGap = Math.max(box.x - (cur.x + cur.w), cur.x - (box.x + box.w));

        if (minH > 0 && yOverlap / minH >= 0.55 && xGap <= sameLineGap) {
          const nx = Math.min(cur.x, box.x);
          const ny = Math.min(cur.y, box.y);
          const nr = Math.max(cur.x + cur.w, box.x + box.w);
          const nb = Math.max(cur.y + cur.h, box.y + box.h);
          cur.x = nx;
          cur.y = ny;
          cur.w = nr - nx;
          cur.h = nb - ny;
          cur.confidence = Math.max(cur.confidence, box.confidence);
          merged = true;
          break;
        }
      }
      if (!merged) {
        mergedLineBoxes.push(box);
      }
    }

    return resolveOverlapsLocal(mergedLineBoxes);
  }

  const api = {
    computePaddedDimensions,
    mapSensitivityToThresholds,
    extractBoxes,
  };

  root.SubtitleMaskerDbnetPostProcess = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
