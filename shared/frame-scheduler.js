(function initFrameScheduler(root) {
  'use strict';

  /**
   * Frame-locked adaptive integer-stride scheduler for requestVideoFrameCallback.
   *
   * Eliminates wall-clock aliasing/beating against 23.976/24fps 3:2 pulldown and 2x playback:
   * - Deduplicates identical frames via mediaTime.
   * - Keeps stride = 1 (every single decoded frame) for <= 35..45fps videos (23.976/24/25/30fps).
   * - Smoothly switches to integer stride = 2 (every 2nd frame) for high-rate videos (50/60fps,
   *   or 24fps at 2x speed) with hysteresis to prevent stride oscillation.
   */
  class AdaptiveFrameScheduler {
    constructor(options = {}) {
      this.highRateEnterMs = options.highRateEnterMs !== undefined ? options.highRateEnterMs : 22;
      this.highRateExitMs = options.highRateExitMs !== undefined ? options.highRateExitMs : 28;
      this.maxDeltaMs = options.maxDeltaMs !== undefined ? options.maxDeltaMs : 120;
      this.alpha = options.alpha !== undefined ? options.alpha : 0.22;
      this.mediaTimeEps = options.mediaTimeEps !== undefined ? options.mediaTimeEps : 1e-4;
      this.reset();
    }

    reset() {
      this.stride = 1;
      this.emaFrameMs = 41.7;
      this.lastCallbackMs = null;
      this.lastMediaTime = null;
      this.hasSampledOnce = false;
      this.framesSinceSample = 0;
    }

    getStride() {
      return this.stride;
    }

    /**
     * Decides whether the newly presented video frame should be sampled.
     *
     * @param {number} nowMs - Monotonic timestamp in milliseconds (e.g. performance.now())
     * @param {number | null | undefined} mediaTime - metadata.mediaTime in seconds (optional)
     * @param {{ forceStride1?: boolean }} [options] - Optional sampling hints
     * @returns {boolean}
     */
    shouldSample(nowMs, mediaTime, options) {
      const hasMediaTime = typeof mediaTime === 'number' && Number.isFinite(mediaTime);

      // Deduplicate identical video frames (e.g. duplicate rVFC callback around pause/seek)
      if (
        hasMediaTime &&
        this.lastMediaTime !== null &&
        Math.abs(mediaTime - this.lastMediaTime) < this.mediaTimeEps
      ) {
        return false;
      }

      if (hasMediaTime) {
        this.lastMediaTime = mediaTime;
      }

      if (this.lastCallbackMs !== null) {
        const delta = nowMs - this.lastCallbackMs;
        if (delta > 2 && delta <= this.maxDeltaMs) {
          this.emaFrameMs = this.emaFrameMs * (1 - this.alpha) + delta * this.alpha;
          if (this.stride === 1 && this.emaFrameMs < this.highRateEnterMs) {
            this.stride = 2;
          } else if (this.stride === 2 && this.emaFrameMs > this.highRateExitMs) {
            this.stride = 1;
          }
        }
      }
      this.lastCallbackMs = nowMs;

      if (!this.hasSampledOnce) {
        this.hasSampledOnce = true;
        this.framesSinceSample = 0;
        return true;
      }

      if (options && options.forceStride1) {
        this.framesSinceSample = 0;
        return true;
      }

      this.framesSinceSample += 1;
      if (this.framesSinceSample >= this.stride) {
        this.framesSinceSample = 0;
        return true;
      }
      return false;
    }
  }

  const api = { AdaptiveFrameScheduler };

  root.SubtitleMaskerFrameScheduler = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
