(function initAiBackend(root) {
  'use strict';

  const Core = root.SubtitleMaskerTextDetectorCore;
  const STATIC_CACHE_TTL_MS = 600;
  const DIFF_PIXEL_THRESH = 14;
  const STATIC_CHANGE_RATIO = 0.015;
  const MAX_CONSECUTIVE_ERRORS = 3;

  function computeQuickLumaStats(imageData, prevSig) {
    const data = imageData.data;
    const width = imageData.width;
    const height = imageData.height;
    const strideX = Math.max(2, Math.floor(width / 64));
    const strideY = Math.max(2, Math.floor(height / 24));
    const cols = Math.ceil(width / strideX);
    const rows = Math.ceil(height / strideY);
    const sigLen = cols * rows;

    const sig = prevSig && prevSig.length === sigLen ? new Uint8Array(sigLen) : new Uint8Array(sigLen);
    const hasPrev = Boolean(prevSig && prevSig.length === sigLen);

    let maxLuma = 0;
    let changed = 0;
    let idx = 0;

    for (let y = 0; y < height; y += strideY) {
      const rowOff = y * width * 4;
      for (let x = 0; x < width; x += strideX) {
        const p = rowOff + x * 4;
        const luma = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8;
        if (luma > maxLuma) maxLuma = luma;
        if (hasPrev) {
          const d = luma - prevSig[idx];
          if (d >= DIFF_PIXEL_THRESH || d <= -DIFF_PIXEL_THRESH) {
            changed += 1;
          }
        }
        sig[idx] = luma;
        idx += 1;
      }
    }

    return {
      maxLuma,
      sig,
      changedRatio: hasPrev && sigLen > 0 ? changed / sigLen : 1,
    };
  }

  function encodeCanvasToDataUrl(canvas) {
    try {
      const webp = canvas.toDataURL('image/webp', 0.85);
      if (webp && webp.startsWith('data:image/webp')) {
        return webp;
      }
    } catch (_) {
      // Fallback to JPEG below
    }
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  /**
   * Async WebGPU/WASM AI text-detection backend communicating with the MV3 Offscreen Document.
   * Implements detect(imageData, options) -> Promise<{ boxes, stats, meta }>.
   */
  class AiWebGpuTextBackend {
    constructor(options = {}) {
      this.name = 'ai-webgpu';
      this.fallbackBackend = options.fallbackBackend || null;
      this.onMetaChange = typeof options.onMetaChange === 'function' ? options.onMetaChange : null;

      this.aiState = 'idle'; // 'idle' | 'loading' | 'ready' | 'fallback'
      this.provider = 'none'; // 'webgpu' | 'wasm' | 'none'
      this.latencyMs = 0;
      this.lastError = null;
      this.consecutiveErrors = 0;
      this.permanentlyFallback = false;

      // Static-ROI frame-diff cache to skip redundant GPU runs on still anime frames
      this.prevSig = null;
      this.lastBoxes = [];
      this.lastInferAt = 0;
      this.lastWidth = 0;
      this.lastHeight = 0;
      this.lastSensitivity = -1;
      this.warmupInFlight = false;
    }

    getMeta() {
      return {
        mode: 'ai',
        provider: this.provider,
        aiState: this.aiState,
        latencyMs: this.latencyMs,
        error: this.lastError,
      };
    }

    notifyMeta() {
      if (this.onMetaChange) {
        this.onMetaChange(this.getMeta());
      }
    }

    reset() {
      this.prevSig = null;
      this.lastBoxes = [];
      this.lastInferAt = 0;
      this.lastWidth = 0;
      this.lastHeight = 0;
      this.lastSensitivity = -1;
    }

    async warmup() {
      if (this.permanentlyFallback || this.aiState === 'ready' || this.warmupInFlight) {
        return;
      }
      this.warmupInFlight = true;
      this.aiState = 'loading';
      this.notifyMeta();

      try {
        const res = await chrome.runtime.sendMessage({ type: 'AI_WARMUP' });
        if (res && res.ok) {
          this.aiState = 'ready';
          this.provider = res.provider || 'webgpu';
          this.lastError = null;
          this.consecutiveErrors = 0;
        } else {
          this.lastError = (res && res.error) || 'AI warmup failed';
        }
      } catch (err) {
        this.lastError = err && err.message ? err.message : String(err);
      } finally {
        this.warmupInFlight = false;
        this.notifyMeta();
      }
    }

    runFallback(imageData, options) {
      if (this.fallbackBackend && typeof this.fallbackBackend.detect === 'function') {
        const res = this.fallbackBackend.detect(imageData, options);
        return {
          ...res,
          meta: this.getMeta(),
        };
      }
      if (Core && typeof Core.detectTextBoxes === 'function') {
        const res = Core.detectTextBoxes(imageData, {
          sensitivity: options.sensitivity,
        });
        return {
          ...res,
          meta: this.getMeta(),
        };
      }
      return {
        boxes: [],
        stats: { isAllBlack: false, activeCellRatio: 0, maxLuma: 255 },
        meta: this.getMeta(),
      };
    }

    detect(imageData, options = {}) {
      if (!imageData || !imageData.data) {
        return {
          boxes: [],
          stats: { isAllBlack: false, activeCellRatio: 0, maxLuma: 0 },
          meta: this.getMeta(),
        };
      }

      if (this.permanentlyFallback) {
        return this.runFallback(imageData, options);
      }

      const nowMs = performance.now();
      const sensitivity = options.sensitivity !== undefined ? Number(options.sensitivity) : 55;
      const quick = computeQuickLumaStats(imageData, this.prevSig);

      // Preserve DRM all-black frame detection without waking GPU
      if (quick.maxLuma <= 4) {
        this.prevSig = quick.sig;
        this.lastBoxes = [];
        return {
          boxes: [],
          stats: { isAllBlack: true, activeCellRatio: 0, maxLuma: quick.maxLuma },
          meta: this.getMeta(),
        };
      }

      // Frame-diff skip: if ROI pixels barely changed on a still anime frame, reuse cached AI boxes (0ms!)
      const sameDims =
        imageData.width === this.lastWidth && imageData.height === this.lastHeight;
      const sameSens = sensitivity === this.lastSensitivity;
      if (
        this.aiState === 'ready' &&
        sameDims &&
        sameSens &&
        quick.changedRatio < STATIC_CHANGE_RATIO &&
        nowMs - this.lastInferAt < STATIC_CACHE_TTL_MS
      ) {
        return {
          boxes: this.lastBoxes,
          stats: { isAllBlack: false, activeCellRatio: 0, maxLuma: quick.maxLuma },
          meta: this.getMeta(),
        };
      }

      this.prevSig = quick.sig;
      this.lastWidth = imageData.width;
      this.lastHeight = imageData.height;
      this.lastSensitivity = sensitivity;

      if (!options.canvas) {
        return this.runFallback(imageData, options);
      }

      const dataUrl = encodeCanvasToDataUrl(options.canvas);
      return this.detectAsync(dataUrl, sensitivity, quick.maxLuma, imageData, options);
    }

    async detectAsync(dataUrl, sensitivity, maxLuma, imageData, options) {
      if (this.aiState === 'idle') {
        this.aiState = 'loading';
        this.notifyMeta();
      }

      try {
        const res = await chrome.runtime.sendMessage({
          type: 'AI_DETECT_FRAME',
          dataUrl,
          sensitivity,
        });

        if (res && res.ok && Array.isArray(res.boxes)) {
          this.aiState = 'ready';
          this.provider = res.provider || this.provider || 'webgpu';
          this.latencyMs = typeof res.latencyMs === 'number' ? res.latencyMs : this.latencyMs;
          this.lastError = null;
          this.consecutiveErrors = 0;
          this.lastBoxes = res.boxes;
          this.lastInferAt = performance.now();
          this.notifyMeta();

          return {
            boxes: res.boxes,
            stats: { isAllBlack: false, activeCellRatio: 0, maxLuma },
            meta: this.getMeta(),
          };
        }

        throw new Error((res && res.error) || 'Invalid AI detection response');
      } catch (err) {
        this.consecutiveErrors += 1;
        this.lastError = err && err.message ? err.message : String(err);

        if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          this.permanentlyFallback = true;
          this.aiState = 'fallback';
          console.warn(
            '[SubtitleMasker] AI backend failed repeatedly, falling back to heuristic CV:',
            this.lastError
          );
          this.notifyMeta();
          return this.runFallback(imageData, options);
        }

        this.notifyMeta();
        return {
          boxes: this.lastBoxes,
          stats: { isAllBlack: false, activeCellRatio: 0, maxLuma },
          meta: this.getMeta(),
        };
      }
    }
  }

  root.SubtitleMaskerAiBackend = {
    AiWebGpuTextBackend,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
